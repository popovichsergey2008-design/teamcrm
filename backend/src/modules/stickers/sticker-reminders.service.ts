import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { PushService } from '../notifications/push.service';
import { TelegramMirror } from '../notifications/telegram-mirror.service';
import { answeredText, ReminderKind, reminderText, StickerAnswer, stickerPath } from './sticker-reminder-rules';

const EVENT: Record<ReminderKind, string> = { time: 'sticker.reminder', morning: 'sticker.digest', noon: 'sticker.digest' };

/**
 * #5537: напоминание о стикерах уходит везде, где человек его включил, — внутрь QEVO, на
 * компьютер, телефон и в Telegram, — а ответ на одном устройстве гасит его на остальных.
 */
@Injectable()
export class StickerReminders {
  private readonly log = new Logger('StickerReminders');

  constructor(private readonly db: DbService, private readonly push: PushService, private readonly telegram: TelegramMirror) {}

  async send(p: { tenantId: string; userId: string; kind: ReminderKind; items: { id: string; text: string }[]; time?: string | null; left?: number }): Promise<void> {
    const { title, body } = reminderText(p.kind, p.items, p.time, p.left);
    const path = stickerPath(p.items.map((s) => s.id));
    // прежнее напоминание о тех же стикерах (утреннее к полудню, отложенное) больше не нужно
    await this.close(p.tenantId, p.userId, p.items.map((s) => s.id), null, p.kind === 'time' ? 'one' : 'any');
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO sticker_reminders (tenant_id, user_id, kind, sticker_ids, title, path) VALUES ($1, $2, $3, $4::bigint[], $5, $6) RETURNING id::text`,
      [p.tenantId, p.userId, p.kind, p.items.map((s) => s.id), title, path]);
    await this.push.personal({ tenantId: p.tenantId, userId: p.userId, eventKey: EVENT[p.kind], title, body, path, toast: true });
    const base = (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '');
    const open = { text: 'Открыть в QEVO', url: `${base}${path}` };
    const id = p.items[0].id;
    const keyboard = p.items.length === 1
      ? [[{ text: '✓ Готово', callback_data: `b:sd:${id}` }, { text: 'Через час', callback_data: `b:sh:${id}` }], [open]]
      : [[open]];
    const tg = await this.telegram.pushTracked(p.tenantId, p.userId, `${title}\n\n${body}`, keyboard);
    if (tg && row) await this.db.query(`UPDATE sticker_reminders SET tg_chat_id = $2, tg_message_id = $3 WHERE id = $1`, [row.id, tg.chatId, tg.messageId]);
  }

  /**
   * Человек ответил: «Готово», удалил, перенёс, отложил. Напоминание об одном стикере
   * закрывается сразу, список — когда в нём не осталось открытых стикеров этого дня
   * (`replaced` — его сменило новое: сообщение в Telegram убираем, а не правим). Ошибка здесь не мешает самому действию.
   */
  async close(tenantId: string, userId: string, ids: string[], how: StickerAnswer | null, replaced: 'one' | 'any' | null = null): Promise<void> {
    if (!ids.length) return;
    try {
      const rows = await this.db.many<{ path: string; kind: ReminderKind; title: string; tg_chat_id: string | null; tg_message_id: string | null }>(
        `UPDATE sticker_reminders r SET closed_at = now()
          WHERE r.tenant_id = $1 AND r.user_id = $2 AND r.closed_at IS NULL AND r.sticker_ids && $3::bigint[]
            AND ($4::boolean OR cardinality(r.sticker_ids) = 1 OR NOT EXISTS (
              SELECT 1 FROM stickers s WHERE s.id = ANY(r.sticker_ids) AND s.done_at IS NULL AND s.deleted_at IS NULL
                 AND s.due_date <= (r.created_at + interval '14 hours')::date))
        RETURNING r.path, r.kind, r.title, r.tg_chat_id, r.tg_message_id::text`,
        [tenantId, userId, ids, replaced === 'any']);
      if (!rows.length) return;
      await this.push.pathsSeen(tenantId, userId, rows.map((r) => r.path), ['sticker.reminder', 'sticker.digest']);
      for (const r of rows) {
        if (!r.tg_chat_id || !r.tg_message_id) continue;
        if (replaced) await this.telegram.removeMessage(r.tg_chat_id, r.tg_message_id);
        else await this.telegram.editMessage(r.tg_chat_id, r.tg_message_id, answeredText(r.title, how));
      }
    } catch (e) { this.log.warn(`закрыть напоминание: ${(e as Error).message}`); }
  }
}
