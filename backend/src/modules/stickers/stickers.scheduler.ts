import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import { StickerReminders } from './sticker-reminders.service';
import { StickersService } from './stickers.service';

const TICK_MS = 60_000;
/** Утренний список стикеров без времени — в начале рабочего дня. */
const MORNING_HOUR = 9;
/** #5537: и ещё раз — те, что к полудню не закрыты. */
const NOON_HOUR = 12;

/**
 * Стикер сам напоминает (#4997, пункт 6).
 * 6.1 — у стикера есть время: за 30, 15, 5 минут и в срок (#5661; что лишнее, человек отключает);
 *       не отреагировал — стикер остаётся в «Сегодня» с красной точкой.
 * 6.2 — стикеры без времени: в 9:00 и в 12:00 (#5537) по часам человека одним уведомлением на все.
 */
@Injectable()
export class StickersScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Stickers');
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  private purgedOn = '';

  constructor(
    private readonly db: DbService,
    private readonly reminders: StickerReminders,
    private readonly stickers: StickersService,
  ) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    // ровно в срок (#5537): проход — в начале каждой минуты по часам, а не раз в минуту от запуска
    const next = () => { this.timer = setTimeout(() => { next(); void this.tick(); }, TICK_MS - (Date.now() % TICK_MS) + 200); };
    next();
  }

  onModuleDestroy(): void { if (this.timer) clearTimeout(this.timer); }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.timed().catch((e) => this.log.warn(`напоминания стикеров: ${(e as Error).message}`));
      for (const kind of ['morning', 'noon'] as const) {
        await this.digest(kind).catch((e) => this.log.warn(`список стикеров (${kind}): ${(e as Error).message}`));
      }
      const day = new Date().toISOString().slice(0, 10);
      if (this.purgedOn !== day) { this.purgedOn = day; await this.stickers.purge().catch(() => 0); }
    } finally { this.busy = false; }
  }

  /**
   * Напоминания стикеров со временем (#5661): за 30, 15, 5 минут и в срок — что выбрал человек;
   * плюс отложенные. Берём ближайший к сроку из наступивших моментов — после простоя придёт одно
   * сообщение, а не три. Момент, прошедший до того, как стикер поставили, не считается.
   * Отложил до срока — в сам срок всё равно напомним.
   */
  private async timed(): Promise<void> {
    const due = await this.db.many<{ id: string; tenant_id: string; user_id: string; text: string; due_time: string | null; left_min: number }>(
      `WITH cand AS (
         SELECT s.id, s.snooze_until <= now() AS woke, w.at, l.lead
           FROM stickers s
           JOIN users u ON u.id = s.user_id AND u.is_active
           CROSS JOIN LATERAL (SELECT (s.due_date + s.due_time) AT TIME ZONE COALESCE(NULLIF(u.timezone, ''), 'Europe/Moscow') AS at) w
           LEFT JOIN LATERAL (
             SELECT min(x) AS lead FROM unnest(s.remind_before) x
              WHERE s.reminded_at IS NULL AND x < COALESCE(s.last_lead, 100000)
                AND w.at - make_interval(mins => x) <= now() AND w.at > now() - interval '6 hours'
                AND (x = 0 OR (w.at > now() AND s.snooze_until IS NULL AND w.at - make_interval(mins => x) >= date_trunc('minute', s.dated_at)))
           ) l ON TRUE
          WHERE s.deleted_at IS NULL AND s.done_at IS NULL
            AND (s.snooze_until <= now()
                 OR (s.due_time IS NOT NULL AND s.reminded_at IS NULL AND s.due_date BETWEEN current_date - 2 AND current_date + 2))
       )
       UPDATE stickers s
          SET last_lead = COALESCE(c.lead, s.last_lead),
              reminded_at = CASE WHEN c.at > now() THEN s.reminded_at ELSE now() END,
              snooze_until = CASE WHEN c.woke THEN NULL ELSE s.snooze_until END
         FROM cand c
        WHERE s.id = c.id AND (c.lead IS NOT NULL OR c.woke)
       RETURNING s.id::text, s.tenant_id::text, s.user_id::text, s.text, to_char(s.due_time, 'HH24:MI') AS due_time,
                 GREATEST(0, ceil(extract(epoch FROM c.at - now()) / 60))::int AS left_min`);
    // не по очереди: медленный ответ Telegram одному не задерживает напоминание другому
    await Promise.all(due.map((s) => this.reminders.send({
      tenantId: s.tenant_id, userId: s.user_id, kind: 'time', items: [s], time: s.due_time,
      // отложил до завтрашнего срока — «через 900 минут» никому не нужно
      left: s.left_min && s.left_min <= 60 ? s.left_min : 0,
    }).catch((e) => this.log.warn(`стикер #${s.id}: ${(e as Error).message}`))));
  }

  /**
   * Стикеры на сегодня без времени: в 9:00 и ещё раз в 12:00 по часам человека, все — одним
   * уведомлением. В полдень — только те, что ещё открыты. Поставлен на сегодня после 9:00 —
   * попадёт в полуденное. Сервер стоял — догоняем до 12:00 и до 15:00.
   */
  private async digest(kind: 'morning' | 'noon'): Promise<void> {
    const [mark, from, to] = kind === 'morning' ? ['digest_on', MORNING_HOUR, NOON_HOUR] as const : ['noon_on', NOON_HOUR, NOON_HOUR + 3] as const;
    const rows = await this.db.many<{ tenant_id: string; user_id: string; items: { id: string; text: string }[] }>(
      `WITH people AS (
         SELECT DISTINCT s.tenant_id, s.user_id, COALESCE(NULLIF(u.timezone, ''), 'Europe/Moscow') AS tz
           FROM stickers s JOIN users u ON u.id = s.user_id AND u.is_active
          WHERE s.deleted_at IS NULL AND s.done_at IS NULL AND s.due_time IS NULL AND s.due_date IS NOT NULL
            AND s.due_date BETWEEN current_date - 1 AND current_date + 1
       ), due AS (
         SELECT p.*, (now() AT TIME ZONE p.tz)::date AS day FROM people p
          WHERE EXTRACT(HOUR FROM now() AT TIME ZONE p.tz) >= $1::int AND EXTRACT(HOUR FROM now() AT TIME ZONE p.tz) < $2::int
       ), marked AS (
         INSERT INTO sticker_prefs (user_id, tenant_id, ${mark}) SELECT DISTINCT ON (user_id) user_id, tenant_id, day FROM due
         ON CONFLICT (user_id) DO UPDATE SET ${mark} = EXCLUDED.${mark}, updated_at = now()
           WHERE sticker_prefs.${mark} IS NULL OR sticker_prefs.${mark} < EXCLUDED.${mark}
         RETURNING user_id
       )
       SELECT d.tenant_id::text, d.user_id::text, i.items
         FROM due d JOIN marked m ON m.user_id = d.user_id
         JOIN LATERAL (
           SELECT json_agg(json_build_object('id', s.id::text, 'text', s.text) ORDER BY s.position, s.id) AS items
             FROM stickers s
            WHERE s.tenant_id = d.tenant_id AND s.user_id = d.user_id AND s.deleted_at IS NULL AND s.done_at IS NULL AND s.snooze_until IS NULL
              AND s.due_time IS NULL AND s.due_date = d.day
              AND s.dated_at < ((d.day + make_interval(hours => $1::int)) AT TIME ZONE d.tz)
         ) i ON i.items IS NOT NULL`, [from, to]);
    await Promise.all(rows.map((r) => this.reminders.send({ tenantId: r.tenant_id, userId: r.user_id, kind, items: r.items })
      .catch((e) => this.log.warn(`список на ${from}:00, ${r.user_id}: ${(e as Error).message}`))));
  }
}
