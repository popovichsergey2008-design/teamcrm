import { request } from './api';
import { stickersApi, stickersChanged } from './stickers-api';

/** #5661: одно напоминание — о стикере или от бота — узнаём по его адресу. Список стикеров — не одно: null. */
export interface ReminderRef { kind: 'sticker' | 'bot'; id: string }
export type ReminderDo = 'done' | 'snooze' | 'stop';

export function reminderOf(path: string | null | undefined): ReminderRef | null {
  const s = /^\/stickers\/(\d+)$/.exec(path ?? '');
  if (s) return { kind: 'sticker', id: s[1] };
  const b = /^\/chat\/qevobot\/thread\/reminder-(\d+)$/.exec(path ?? '');
  return b ? { kind: 'bot', id: b[1] } : null;
}

export interface BotReminder {
  id: string; text: string; dueAt: string; repeat: string | null; sent: number; createdAt: string; snoozedUntil: string | null; active: boolean;
}
export const REMINDERS_CHANGED = 'teamcrm:bot-schedules';
const changed = () => window.dispatchEvent(new Event(REMINDERS_CHANGED));

export const botReminders = {
  list: () => request<BotReminder[]>('GET', '/anthill/reminders'),
  get: (id: string) => request<BotReminder>('GET', `/anthill/reminders/${id}`),
  edit: (id: string, p: { text?: string; when?: string; repeat?: string | null }) => request<BotReminder>('PATCH', `/anthill/reminders/${id}`, p),
};

/** Ответ на напоминание; возвращает, что сказать человеку. */
export async function answerReminder(r: ReminderRef, how: ReminderDo, minutes = 60): Promise<string> {
  if (r.kind === 'sticker') {
    if (how === 'snooze') await stickersApi.snooze(r.id, minutes); else await stickersApi.mark([r.id], how === 'stop' ? 'delete' : 'done');
    stickersChanged();
  } else {
    if (how === 'stop') await request('DELETE', `/anthill/reminders/${r.id}`);
    else await request('POST', `/anthill/reminders/${r.id}/${how}`, how === 'snooze' ? { minutes } : {});
    changed();
  }
  return how === 'done' ? 'Готово' : how === 'stop' ? 'Больше не напомню' : minutes >= 60 ? 'Напомню через час' : `Напомню через ${minutes} минут`;
}
