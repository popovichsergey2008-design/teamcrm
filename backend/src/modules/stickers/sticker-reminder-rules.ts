/** #5537, #5661: что написать в напоминании о стикерах, за сколько напомнить и куда ведёт нажатие. Чистые функции. */
import { plural } from '../../common/text/ru-grammar';

export type ReminderKind = 'time' | 'morning' | 'noon';
export type StickerAnswer = 'done' | 'delete' | 'move' | 'snooze';

/** Нажатие открывает именно эти стикеры: `/stickers/12` или `/stickers/12,15`. */
export const stickerPath = (ids: string[]): string => `/stickers/${ids.slice(0, 30).join(',')}`;

/** За сколько минут можно напомнить; 0 — в срок. */
export const REMIND_LEADS = [30, 15, 5, 0];
/** Выбор человека: только известные значения, без повторов, по убыванию. Пусто — не напоминать. */
export const cleanLeads = (v: number[]): number[] => REMIND_LEADS.filter((x) => v.includes(x));

const LIST = 8;

export function reminderText(kind: ReminderKind, items: { text: string }[], time?: string | null, left = 0): { title: string; body: string } {
  const one = items.length === 1 ? items[0].text.replace(/\s+/g, ' ').trim() : null;
  if (kind === 'time' && left > 0) return { title: `Через ${left} ${plural(left, 'минуту', 'минуты', 'минут')}: ${one ?? ''}, ${time ?? ''}`.slice(0, 200), body: `Стикер на ${time ?? 'сегодня'}` };
  if (kind === 'time') return { title: `📌 ${one ?? ''}`.slice(0, 200), body: `Стикер на ${time ?? 'сегодня'}` };
  if (one) return { title: `📌 ${one}`.slice(0, 200), body: kind === 'morning' ? 'Стикер на сегодня' : 'Стикер на сегодня ещё не закрыт' };
  const list = items.slice(0, LIST).map((s) => `• ${s.text.replace(/\s+/g, ' ').trim().slice(0, 90)}`);
  if (items.length > LIST) list.push(`и ещё ${items.length - LIST}`);
  return {
    title: kind === 'morning' ? `📌 Сегодня на стикерах: ${items.length}` : `📌 Ещё не закрыто на стикерах: ${items.length}`,
    body: list.join('\n'),
  };
}

/** Чем закончилось напоминание — строкой в том же сообщении Telegram. */
export function answeredText(title: string, how: StickerAnswer | null): string {
  const tail = how === 'done' ? '✅ Готово' : how === 'delete' ? 'Стикер удалён' : how === 'move' ? 'Стикер перенесён' : how === 'snooze' ? 'Напомню позже' : 'Закрыто';
  return `${title}\n\n${tail}`;
}
