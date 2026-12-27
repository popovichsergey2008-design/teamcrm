import { Injectable, Logger } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { anchored, nextRun, parseSchedule, Schedule, scheduleLabel } from '../anthill/schedule-ru';
import { PushService } from '../notifications/push.service';
import { TelegramMirror } from '../notifications/telegram-mirror.service';
import { answerText, botReminderText, dayLabel, ReminderAnswer, ReminderLike, reminderPath, sameReminder } from './bot-reminder-rules';

interface Row {
  id: string; text: string; due_at: Date; repeat: Schedule | null; status: string; sent_count: number;
  created_at: Date; snooze_until: Date | null; tg_chat_id: string | null; tg_message_id: string | null; timezone: string | null;
}
export interface BotReminderOut {
  id: string; text: string; dueAt: Date; repeat: string | null; sent: number; createdAt: Date; snoozedUntil: Date | null;
  /** false — уже отвечено или отменено: показываем, но следующего раза нет. */
  active: boolean;
}

const EVENT = 'anthill.reminder';
const COLS = `r.id::text, r.text, r.due_at, r.repeat, r.status, r.sent_count, r.created_at, r.snooze_until, r.tg_chat_id, r.tg_message_id::text,
  (SELECT u.timezone FROM users u WHERE u.id = r.user_id) AS timezone`;

/**
 * #5661: личные напоминания бота. Уходят во «Входящие», на компьютер, телефон и в Telegram;
 * отвечают на них там же — «Готово», «Отложить», «Изменить», «Больше не напоминать», — и ответ
 * на одном устройстве гасит напоминание на остальных. Только свои: tenant + user в каждом запросе.
 */
@Injectable()
export class BotReminders {
  private readonly log = new Logger('BotReminders');

  constructor(private readonly db: DbService, private readonly push: PushService, private readonly telegram: TelegramMirror) {}

  async list(tenantId: string, userId: string): Promise<BotReminderOut[]> {
    const rows = await this.db.many<Row>(
      `SELECT ${COLS} FROM ai_reminders r
        WHERE r.tenant_id = $1 AND r.user_id = $2 AND (r.status = 'active' OR (r.status = 'done' AND r.snooze_until IS NOT NULL))
        ORDER BY LEAST(r.due_at, COALESCE(r.snooze_until, r.due_at)) LIMIT 200`, [tenantId, userId]);
    return rows.map((r) => this.out(r));
  }

  /** Одно — по нажатию на уведомление; отменённое — «не найдено», а не чужой экран. */
  async get(tenantId: string, userId: string, id: string): Promise<BotReminderOut> {
    return this.out(await this.own(tenantId, userId, id));
  }

  /** Точно такое же действующее напоминание, если оно есть. */
  async twin(tenantId: string, userId: string, what: ReminderLike, exceptId?: string): Promise<string | null> {
    const rows = await this.db.many<Row>(
      `SELECT ${COLS} FROM ai_reminders r WHERE r.tenant_id = $1 AND r.user_id = $2 AND r.status = 'active' LIMIT 500`, [tenantId, userId]);
    const hit = rows.find((r) => r.id !== exceptId && sameReminder(what, { text: r.text, repeat: r.repeat, dueAt: new Date(r.due_at) }));
    if (!hit) return null;
    const when = hit.repeat ? scheduleLabel(hit.repeat) : this.moment(new Date(hit.due_at), hit.timezone);
    return `Такое напоминание уже есть: «${hit.text}», ${when}. Создано ${dayLabel(new Date(hit.created_at), hit.timezone)}. Второе не создаю.`;
  }

  /** Пришёл срок: сообщить везде. Прежнее сообщение об этом же напоминании больше не нужно. */
  async send(tenantId: string, userId: string, id: string): Promise<void> {
    const r = await this.own(tenantId, userId, id);
    await this.close(tenantId, userId, r, null);
    const { title, body } = botReminderText({ text: r.text, repeat: r.repeat, createdAt: new Date(r.created_at) }, r.timezone);
    const path = reminderPath(r.id);
    await this.push.personal({ tenantId, userId, eventKey: EVENT, title, body, path, toast: true, details: { reminderId: r.id, repeat: !!r.repeat } });
    const url = `${(process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '')}${path}`;
    const tg = await this.telegram.pushTracked(tenantId, userId, `${title}\n\n${body}`, [
      [{ text: '✓ Готово', callback_data: `b:rd:${r.id}` }, { text: 'Через час', callback_data: `b:rh:${r.id}` }],
      [{ text: 'Изменить', url }, ...(r.repeat ? [{ text: 'Больше не напоминать', callback_data: `b:rx:${r.id}` }] : [])],
    ]);
    if (tg) await this.db.query(`UPDATE ai_reminders SET tg_chat_id = $2, tg_message_id = $3::bigint WHERE id = $1`, [r.id, tg.chatId, tg.messageId]);
  }

  /** «Готово»: на этот раз сделано. Повторяющееся придёт в свой следующий срок. */
  async done(tenantId: string, userId: string, id: string) {
    const r = await this.own(tenantId, userId, id);
    await this.db.query(`UPDATE ai_reminders SET snooze_until = NULL WHERE id = $1`, [r.id]);
    await this.close(tenantId, userId, r, 'done');
    return { done: true };
  }

  async snooze(tenantId: string, userId: string, id: string, minutes: number) {
    const m = Math.min(7 * 24 * 60, Math.max(5, Math.round(minutes) || 60));
    const r = await this.own(tenantId, userId, id);
    await this.db.query(`UPDATE ai_reminders SET snooze_until = now() + make_interval(mins => $2::int) WHERE id = $1`, [r.id, m]);
    await this.close(tenantId, userId, r, 'snooze');
    return { snoozed: m };
  }

  /** «Больше не напоминать» и крестик в списке. */
  async stop(tenantId: string, userId: string, id: string) {
    const r = await this.own(tenantId, userId, id);
    await this.db.query(`UPDATE ai_reminders SET status = 'cancelled', snooze_until = NULL WHERE id = $1`, [r.id]);
    await this.close(tenantId, userId, r, 'stop');
    return { cancelled: true };
  }

  /** «Изменить»: текст, время следующего раза, повтор словами («каждый день в 9:00»; пусто — один раз). */
  async edit(tenantId: string, userId: string, id: string, p: { text?: string; when?: string; repeat?: string | null }): Promise<BotReminderOut> {
    const r = await this.own(tenantId, userId, id);
    const text = p.text === undefined ? r.text : p.text.trim().slice(0, 500);
    if (!text) throw AppException.validation('Напишите, о чём напомнить');
    const now = new Date();
    let repeat = r.repeat;
    if (p.repeat !== undefined) {
      const phrase = String(p.repeat ?? '').trim();
      repeat = phrase ? parseSchedule(phrase) : null;
      if (phrase && !repeat) throw AppException.validation('Не понял, как часто повторять. Напишите, например, «каждый понедельник в 10:00»');
      if (repeat) repeat = anchored(repeat, now, r.timezone, null);
    }
    let due = new Date(r.due_at);
    // первый раз ещё впереди и повтор не меняли — срок остаётся прежним
    if (repeat) { if (p.repeat !== undefined || due.getTime() <= now.getTime()) due = nextRun(repeat, now, r.timezone); }
    else if (p.when !== undefined) due = new Date(p.when);
    if (Number.isNaN(due.getTime())) throw AppException.validation('Укажите день и время');
    if (due.getTime() < now.getTime() + 30_000) throw AppException.validation('Это время уже прошло, выберите будущее');
    const twin = await this.twin(tenantId, userId, { text, repeat, dueAt: due }, r.id);
    if (twin) throw AppException.validation(twin);
    await this.db.query(
      `UPDATE ai_reminders SET text = $2, repeat = $3::jsonb, due_at = $4::timestamptz, status = 'active', snooze_until = NULL WHERE id = $1`,
      [r.id, text, repeat ? JSON.stringify(repeat) : null, due.toISOString()]);
    await this.close(tenantId, userId, r, 'edit');
    return this.get(tenantId, userId, r.id);
  }

  private async own(tenantId: string, userId: string, id: string): Promise<Row> {
    const r = /^\d{1,18}$/.test(id) ? await this.db.one<Row>(
      `SELECT ${COLS} FROM ai_reminders r WHERE r.tenant_id = $1 AND r.user_id = $2 AND r.id = $3 AND r.status <> 'cancelled'`, [tenantId, userId, id]) : null;
    if (!r) throw AppException.notFound('Это напоминание уже удалено');
    return r;
  }

  /** Погасить присланное на всех устройствах; `how` = null — его сменяет новое. Ошибка здесь не мешает самому ответу. */
  private async close(tenantId: string, userId: string, r: Row, how: ReminderAnswer | null): Promise<void> {
    try {
      await this.push.pathsSeen(tenantId, userId, [reminderPath(r.id)], [EVENT]);
      if (!r.tg_chat_id || !r.tg_message_id) return;
      await this.db.query(`UPDATE ai_reminders SET tg_chat_id = NULL, tg_message_id = NULL WHERE id = $1`, [r.id]);
      if (how) await this.telegram.editMessage(r.tg_chat_id, r.tg_message_id, `⏰ ${r.text}\n\n${answerText(how)}`);
      else await this.telegram.removeMessage(r.tg_chat_id, r.tg_message_id);
    } catch (e) { this.log.warn(`закрыть напоминание #${r.id}: ${(e as Error).message}`); }
  }

  private moment(d: Date, tz: string | null): string {
    return d.toLocaleString('ru-RU', { timeZone: tz || 'Europe/Moscow', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  }

  private out(r: Row): BotReminderOut {
    return {
      id: r.id, text: r.text, dueAt: r.due_at, repeat: r.repeat ? scheduleLabel(r.repeat) : null, sent: Number(r.sent_count),
      createdAt: r.created_at, snoozedUntil: r.snooze_until, active: r.status === 'active' || !!r.snooze_until,
    };
  }
}
