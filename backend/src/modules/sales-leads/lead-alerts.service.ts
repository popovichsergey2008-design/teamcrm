import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import { alertRetrySec } from './lead-alert-rules';

const TICK_MS = 10_000;

/**
 * #5460: сообщения Борису о лидах — очередь в базе. Заявку может принять любой процесс API,
 * отправляет главный, раз в 10 секунд. Не ушло — ещё три попытки; Telegram не подключён,
 * бот остановлен или попытки кончились — письмо на LEADS_ALERT_EMAIL (qevo.app@gmail.com).
 *
 * #5514: то же сообщение, отдельной строкой очереди, — ещё получателям LEADS_TG_EXTRA (ники через
 * запятую). Не ушло одному — второму это не мешает. Чат получателя узнаём, когда он нажал у бота
 * «Старт», и запоминаем: ник потом может перейти к другому человеку. До этого его копии пропускаем.
 *
 * Чат берём из привязки владельца доски (LEADS_OWNER_ID): «Открыть бота» в профиле → «Старт».
 */
@Injectable()
export class LeadAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('LeadAlerts');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly telegram: TelegramService, private readonly sender: TelegramSender) {}

  private get tenantId() { return process.env.LEADS_TENANT_ID || '2'; }
  private get ownerId() { return process.env.LEADS_OWNER_ID || '115'; }
  private get extra(): string[] {
    return (process.env.LEADS_TG_EXTRA ?? 'qevo666').split(',').map((x) => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
  }
  private get email() { return process.env.LEADS_ALERT_EMAIL || 'qevo.app@gmail.com'; }

  onModuleInit(): void {
    if (!runsBackground() || process.env.NODE_ENV === 'test' || process.env.APP_LOCALE === 'en') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  /** Поставить в очередь. Сбой очереди не должен ронять приём заявки — но в журнал попадёт. */
  async push(taskId: string | null, body: string): Promise<void> {
    await this.db.query(
      `INSERT INTO lead_alerts (tenant_id, task_id, body, recipient) SELECT $1, $2, $3, r FROM unnest($4::text[]) AS r`,
      [this.tenantId, taskId, body, [null, ...this.extra]])
      .catch((e) => this.log.error(`сообщение о лиде не поставлено в очередь (карточка ${taskId}): ${(e as Error).message}`));
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.bindExtra();
      // бронь на 2 минуты: упавший процесс не теряет сообщение, а параллельный не шлёт второе
      const rows = await this.db.many<{ id: string; body: string; attempts: number; recipient: string | null }>(
        `UPDATE lead_alerts SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
          WHERE id IN (SELECT id FROM lead_alerts WHERE status = 'pending' AND next_attempt_at <= now()
                        ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED)
          RETURNING id::text, body, attempts, recipient`);
      // получателям — независимо: зависшая отправка одному не задерживает второго
      const byTo = new Map<string | null, typeof rows>();
      for (const r of rows.sort((a, b) => Number(a.id) - Number(b.id))) byTo.set(r.recipient, [...(byTo.get(r.recipient) ?? []), r]);
      await Promise.all([...byTo.values()].map(async (list) => {
        for (const r of list) await this.send(r).catch((e) => this.log.warn(`лид, сообщение ${r.id}: ${(e as Error).message}`));
      }));
    } catch (e) {
      this.log.warn(`проход: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  /** Дополнительный получатель нажал «Старт» — запоминаем его чат и здороваемся. */
  private async bindExtra(): Promise<void> {
    if (!this.extra.length) return;
    const fresh = await this.db.many<{ chat_id: string }>(
      `INSERT INTO lead_alert_recipients (username, chat_id)
       SELECT DISTINCT ON (x.nick) x.nick, x.chat FROM (
         SELECT lower(b.username) AS nick, b.telegram_user_id AS chat, b.updated_at AS at FROM telegram_bot_users b WHERE lower(b.username) = ANY($1::text[])) x
        WHERE NOT EXISTS (SELECT 1 FROM lead_alert_recipients r WHERE r.username = x.nick)
        ORDER BY x.nick, x.at DESC
       ON CONFLICT DO NOTHING RETURNING chat_id::text`, [this.extra]);
    for (const f of fresh) await this.sender.deliver(f.chat_id, 'Готово: сюда будут приходить сообщения о новых лидах QEVO.');
  }

  private async chatOf(recipient: string | null): Promise<string | null> {
    if (!recipient) return this.telegram.chatIdOf(this.tenantId, this.ownerId);
    return (await this.db.one<{ chat_id: string }>(`SELECT chat_id::text FROM lead_alert_recipients WHERE username = $1`, [recipient]))?.chat_id ?? null;
  }

  private async send(r: { id: string; body: string; attempts: number; recipient: string | null }): Promise<void> {
    const chat = await this.chatOf(r.recipient);
    const res = chat ? await this.sender.deliver(chat, r.body) : 'unlinked';
    if (res === 'ok') {
      await this.db.query(`UPDATE lead_alerts SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`, [r.id]);
      return;
    }
    const why = res === 'unlinked' ? 'Telegram не подключён' : res === 'blocked' ? 'бот остановлен получателем' : 'Telegram не ответил';
    const wait = res === 'failed' ? alertRetrySec(r.attempts) : null;
    if (wait !== null) {
      await this.db.query(`UPDATE lead_alerts SET last_error = $2, next_attempt_at = now() + make_interval(secs => $3::int) WHERE id = $1`, [r.id, why, wait]);
      return;
    }
    // письмо-замена — только владельцу доски: вторая копия того же письма не нужна
    if (r.recipient) {
      await this.db.query(`UPDATE lead_alerts SET status = 'skipped', last_error = $2 WHERE id = $1`, [r.id, why]);
      return;
    }
    await this.db.query(
      `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key)
       VALUES ($1, NULL, $2, 'Новый лид QEVO', $3, NULL, 'leads.alert', $4) ON CONFLICT (dedup_key) DO NOTHING`,
      [this.tenantId, this.email, `${r.body}\n\nПисьмо — потому что в Telegram не ушло: ${why}.`, `lead-alert:${r.id}`]);
    await this.db.query(`UPDATE lead_alerts SET status = 'mailed', sent_at = now(), last_error = $2 WHERE id = $1`, [r.id, why]);
    this.log.warn(`лид, сообщение ${r.id}: ${why} — отправлено письмом`);
  }
}
