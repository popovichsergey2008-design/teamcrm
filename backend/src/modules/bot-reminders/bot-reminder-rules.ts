/** #5661: напоминание бота понятно само по себе — откуда оно, когда создано и как повторяется. Чистые функции. */
import { Schedule, scheduleLabel } from '../anthill/schedule-ru';

/** Нажатие открывает именно это напоминание: вкладка бота «По расписанию», строка подсвечена. */
export const reminderPath = (id: string): string => `/chat/qevobot/thread/reminder-${id}`;

const norm = (t: string) => t.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** Повтор одним ключом: «каждый день в 9:00» дважды — одно и то же; точка отсчёта `from` важна лишь для «раз в две недели». */
const repeatKey = (r: Schedule | null): string => (r
  ? [r.kind, r.time, r.kind === 'weekly' || r.kind === 'biweekly' ? r.weekday ?? 1 : '', r.kind === 'monthly' ? r.day ?? 1 : '', r.kind === 'biweekly' ? r.from ?? '' : ''].join('|')
  : '');

export interface ReminderLike { text: string; repeat: Schedule | null; dueAt: Date }

/** Точно такое же: тот же текст и тот же повтор, у разового — та же минута. */
export function sameReminder(a: ReminderLike, b: ReminderLike): boolean {
  if (norm(a.text) !== norm(b.text) || repeatKey(a.repeat) !== repeatKey(b.repeat)) return false;
  return !!a.repeat || Math.floor(a.dueAt.getTime() / 60_000) === Math.floor(b.dueAt.getTime() / 60_000);
}

export const dayLabel = (d: Date, tz: string | null): string => {
  const f = (timeZone: string) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone });
  try { return f(tz || 'Europe/Moscow'); } catch { return f('Europe/Moscow'); }
};

export function botReminderText(r: { text: string; repeat: Schedule | null; createdAt: Date }, tz: string | null): { title: string; body: string } {
  const how = r.repeat ? scheduleLabel(r.repeat) : 'один раз';
  return {
    title: `⏰ ${r.text.replace(/\s+/g, ' ').trim()}`.slice(0, 200),
    body: `Напоминание QEVO-бота. Создано ${dayLabel(r.createdAt, tz)}, приходит ${how}`,
  };
}

export type ReminderAnswer = 'done' | 'snooze' | 'stop' | 'edit';
export const answerText = (how: ReminderAnswer): string => (how === 'done' ? '✅ Готово' : how === 'snooze' ? 'Напомню позже'
  : how === 'stop' ? 'Больше не напомню' : 'Напоминание изменено');
