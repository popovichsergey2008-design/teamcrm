import { Injectable } from '@nestjs/common';
import { maskSecrets } from '../../common/secrets';
import { DbService } from '../../database/db.service';
import { inQuietHours, pushAllowed } from './inbox-rules';

export interface InboxRow {
  id: string;
  tenant_id: string;
  user_id: string;
  event_key: string;
  title: string;
  body: string;
  path: string | null;
  created_at: Date;
  read_at: Date | null;
  details?: Record<string, unknown> | null;
}

/** Ящик уведомлений: строка на событие одному человеку, номер строки — курсор клиента. */
/**
 * #4925, п. 1: текст уведомления сохраняется при отправке, и записи, сделанные до нового
 * правила распознавания паролей, хранят пароль открытым. Маскируем при каждой выдаче —
 * так закрываются и старые записи, без переписывания базы.
 */
function safeRows<T extends { title?: string | null; body?: string | null }>(rows: T[]): T[] {
  return rows.map((r) => ({ ...r, title: maskSecrets(r.title), body: maskSecrets(r.body) }));
}

@Injectable()
export class InboxRepository {
  constructor(private readonly db: DbService) {}

  /** Положить событие; повтор по тому же письму — та же строка (возвращает существующую). */
  async record(i: {
    tenantId: string; userId: string; mailId: string | null; eventKey: string;
    title: string; body: string; path: string | null;
    /** #4665: задача и подробности — строка центра уведомлений рисует по ним пункты. */
    taskId?: string | null; details?: Record<string, unknown> | null;
  }): Promise<InboxRow | null> {
    const inserted = await this.db.one<InboxRow>(
      `INSERT INTO notification_inbox (tenant_id, user_id, mail_id, event_key, title, body, path, task_id, details)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::bigint,$9::jsonb)
       ON CONFLICT (mail_id) WHERE mail_id IS NOT NULL DO NOTHING
       RETURNING *`,
      [i.tenantId, i.userId, i.mailId, i.eventKey, i.title.slice(0, 255), i.body.slice(0, 500), i.path,
        i.taskId ?? null, i.details ? JSON.stringify(i.details) : null],
    );
    if (inserted) return inserted;
    return i.mailId ? this.db.one<InboxRow>(`SELECT * FROM notification_inbox WHERE mail_id=$1`, [i.mailId]) : null;
  }

  /**
   * Письмо о задаче нашло свою строку центра (#4655): та же запись, теперь с письмом.
   * Строки нет — событие этому человеку центр не адресовал (например, о его же
   * действии), и ящику с push'ем здесь делать нечего.
   */
  attachMail(userId: string, dedupKey: string, mailId: string) {
    return this.db.one<InboxRow>(
      `UPDATE notification_inbox SET mail_id = COALESCE(mail_id, $3)
        WHERE user_id=$1 AND dedup_key=$2
        RETURNING *`,
      [userId, dedupKey, mailId],
    );
  }

  /** Всё после курсора, по порядку: клиент догоняет то, что push не донёс. */
  after(userId: string, afterId: string | null, limit: number) {
    return this.db.many<InboxRow>(
      `SELECT * FROM notification_inbox
        WHERE user_id=$1 AND ($2::bigint IS NULL OR id > $2)
        ORDER BY id ASC LIMIT $3`,
      [userId, afterId, limit],
    ).then(safeRows);
  }

  /** Последние N — для первого открытия, когда курсора ещё нет. */
  latest(userId: string, limit: number) {
    return this.db.many<InboxRow>(
      `SELECT * FROM notification_inbox WHERE user_id=$1 ORDER BY id DESC LIMIT $2`,
      [userId, limit],
    ).then(safeRows);
  }

  /**
   * Уведомления о задаче больше не новость (#1531): человек открыл карточку (`userId`)
   * или задачу закрыли/удалили — тогда у всех (`userId = null`). Путь записи — ссылка
   * из письма, `/projects/{p}/task/{id}`. Возвращает, у кого что-то погасло.
   */
  async markTaskRead(tenantId: string, taskId: string, userId: string | null): Promise<string[]> {
    const rows = await this.db.many<{ user_id: string }>(
      `UPDATE notification_inbox SET read_at=now()
        WHERE tenant_id=$1 AND ($2::bigint IS NULL OR user_id=$2::bigint) AND read_at IS NULL
          AND path ~ ('/task/' || $3::text || '([/?#]|$)')
          -- «задачу завершили» и есть новость о закрытии: гасить её вместе с остальными
          -- значило бы, что о закрытой задаче центр никогда не скажет (#4655)
          AND ($2::bigint IS NOT NULL OR event_key <> 'task.closed')
       RETURNING user_id::text`,
      [tenantId, userId, String(taskId)],
    );
    return [...new Set(rows.map((r) => r.user_id))];
  }

  /** Непрочитанное — что ещё имеет право висеть в шторке телефона. */
  unreadItems(userId: string, limit: number) {
    return this.db.many<Pick<InboxRow, 'path' | 'title' | 'body'>>(
      `SELECT path, title, body FROM notification_inbox
        WHERE user_id=$1 AND read_at IS NULL ORDER BY id DESC LIMIT $2`,
      [userId, limit],
    ).then(safeRows);
  }

  async unreadCount(userId: string): Promise<number> {
    const row = await this.db.one<{ n: string }>(
      `SELECT count(*)::text AS n FROM notification_inbox WHERE user_id=$1 AND read_at IS NULL`, [userId],
    );
    return Number(row?.n ?? 0);
  }

  /**
   * Прочитал переписку — гаснут и её уведомления в ящике (#1538).
   *
   * Ящик знал о прочтении только по щелчку по самому уведомлению: человек читал
   * сообщение в чате или в ветке, а значок на иконке приложения и запись в ящике
   * висели, пока он не открывал уведомления. Путь у записи — тот же, что строит
   * PushService.chatMessage: лента чата или конкретная ветка.
   */
  async markPathRead(userId: string, path: string): Promise<number> {
    const r = await this.db.query(
      `UPDATE notification_inbox SET read_at=now()
        WHERE user_id=$1 AND path=$2 AND read_at IS NULL AND event_key IN ('chat.message', 'chat.mention')`,
      [userId, path],
    );
    return r.rowCount ?? 0;
  }

  /** Напоминания, ведущие по этим адресам, — прочитаны; номера погашенных. */
  async markPathsRead(userId: string, paths: string[], eventKeys: string[]): Promise<string[]> {
    const rows = await this.db.many<{ id: string }>(
      `UPDATE notification_inbox SET read_at=now()
        WHERE user_id=$1 AND path = ANY($2::text[]) AND event_key = ANY($3::text[]) AND read_at IS NULL RETURNING id::text`,
      [userId, paths, eventKeys]);
    return rows.map((r) => r.id);
  }

  markRead(userId: string, upToId: string) {
    return this.db.query(
      `UPDATE notification_inbox SET read_at=now() WHERE user_id=$1 AND id<=$2 AND read_at IS NULL`,
      [userId, upToId],
    );
  }

  /** Устройства человека с push-токеном — кого будить. */
  /**
   * Куда слать push (ТЗ-9, волна 4; исправлено по жалобе «не приходит вообще»).
   *
   * `active` — человек смотрит именно в это устройство прямо сейчас: приложение
   * открыто и сказало об этом не позже минуты назад. Такому телефону push не нужен —
   * сообщение и так на экране. Всем остальным нужен, даже если у человека открыт
   * компьютер: раньше открытая на компьютере вкладка глушила телефон на весь день.
   */
  pushTargets(userId: string) {
    return this.db.many<{ id: string; push_token: string; platform: string; active: boolean }>(
      `SELECT id::text, push_token, platform,
              (foreground AND foreground_at > now() - interval '60 seconds') AS active
         FROM mobile_devices
        WHERE user_id=$1 AND revoked_at IS NULL AND push_token IS NOT NULL`,
      [userId],
    );
  }

  /**
   * Тихо ли сейчас у человека (ТЗ-16, п. 56): идёт глубокая работа — сессия фокуса
   * или «глубокий фокус», поставленный руками. Сообщения и уведомления о задачах при
   * этом доставляются (ящик, лента, счётчики), но без push и Telegram. Звонки, стук
   * «срочно» и безопасность сюда не смотрят — они проходят всегда.
   */
  /** #4902, п. 1: режим уведомлений, тихие часы и Telegram — настройки человека. */
  async notifyPrefs(tenantId: string, userId: string) {
    const r = await this.db.one<{ mode: string; quiet_from: string | null; quiet_to: string | null; telegram_all: boolean; tz: string | null; now_hm: string }>(
      `SELECT notify_mode AS mode, quiet_from, quiet_to, telegram_all, timezone AS tz,
              to_char(now() AT TIME ZONE COALESCE(timezone, 'Europe/Moscow'), 'HH24:MI') AS now_hm
         FROM users WHERE tenant_id = $1 AND id = $2`, [tenantId, userId]).catch(() => null);
    return {
      mode: (r?.mode === 'all' ? 'all' : 'important') as 'all' | 'important',
      quietFrom: r?.quiet_from ?? null, quietTo: r?.quiet_to ?? null,
      telegramAll: !!r?.telegram_all, timezone: r?.tz ?? null, nowHm: r?.now_hm ?? '12:00',
    };
  }

  async isQuiet(tenantId: string, userId: string): Promise<boolean> {
    const row = await this.db.one<{ quiet: boolean }>(
      `SELECT (EXISTS (SELECT 1 FROM focus_sessions s
                        WHERE s.tenant_id = $1 AND s.user_id = $2
                          AND s.status = 'running' AND s.planned_end_at > now())
            OR EXISTS (SELECT 1 FROM user_focus f
                        WHERE f.tenant_id = $1 AND f.user_id = $2 AND f.kind = 'deep'
                          AND (f.until IS NULL OR f.until > now()))
            -- #4892, п. 9: идёт фокус-блок из календаря — уведомления в тишине, как в фокус-сессии
            OR EXISTS (SELECT 1 FROM calendar_blocks b
                        WHERE b.tenant_id = $1 AND b.user_id = $2 AND b.kind = 'focus'
                          AND b.starts_at <= now() AND b.ends_at > now())
            -- «Завершить день» с тихим режимом: молчим до утра (ТЗ-16, п. 86)
            OR EXISTS (SELECT 1 FROM users u
                        WHERE u.tenant_id = $1 AND u.id = $2 AND u.quiet_after_close
                          AND u.workday_closed_until > now())) AS quiet`,
      [tenantId, userId],
    );
    if (row?.quiet) return true;
    // #4902, п. 1: тихие часы по поясу человека (в команде Москва и Киев)
    const p = await this.notifyPrefs(tenantId, userId);
    return inQuietHours(p.nowHm, p.quietFrom, p.quietTo);
  }

  /** #4807 §6.5, п. 6: режимы «Входящих» по типам — тип → push / inbox / off. */
  async inboxModes(tenantId: string, userId: string): Promise<Map<string, string>> {
    const rows = await this.db.many<{ event_key: string; mode: string | null }>(
      `SELECT event_key, mode FROM notification_prefs WHERE tenant_id=$1 AND user_id=$2 AND event_key LIKE 'inbox.%'`,
      [tenantId, userId],
    );
    return new Map(rows.filter((r) => r.mode).map((r) => [r.event_key.slice(6), r.mode as string]));
  }

  /** Не слать push и Telegram: глубокая работа или тип в режиме «Только входящие» / «Не показывать». */
  async silent(tenantId: string, userId: string, eventKey: string): Promise<boolean> {
    if (await this.isQuiet(tenantId, userId)) return true;
    return !pushAllowed(eventKey, await this.inboxModes(tenantId, userId));
  }

  /** Оболочка сообщает, открыта она сейчас или свёрнута. */
  setForeground(deviceId: string, foreground: boolean) {
    return this.db.query(
      `UPDATE mobile_devices SET foreground=$2, foreground_at=now(), last_seen_at=now() WHERE id=$1`,
      [deviceId, foreground],
    );
  }

  /** Токен протух (устройство снесло приложение) — забываем, чтобы не долбить FCM. */
  dropPushToken(deviceId: string) {
    return this.db.query(`UPDATE mobile_devices SET push_token=NULL WHERE id=$1`, [deviceId]);
  }

  async pushPrivacyOf(tenantId: string): Promise<'hide' | 'sender_only' | 'full'> {
    const row = await this.db.one<{ push_privacy: string }>(`SELECT push_privacy FROM tenants WHERE id=$1`, [tenantId]);
    const v = row?.push_privacy;
    return v === 'hide' || v === 'full' ? v : 'sender_only';
  }

  markPushSent(mailId: string) {
    return this.db.query(`UPDATE mail_outbox SET push_sent_at=now() WHERE id=$1`, [mailId]);
  }
}