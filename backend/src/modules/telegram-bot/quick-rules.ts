/**
 * Стикер, событие и сообщение из Telegram (#5600): разбор фразы, вопросы по одному, итог.
 * Чистые функции — без базы и сети. Задача — отдельно (draft-rules).
 */
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import { clockIn, pickDue, stripDue } from '../nl/due';
import { cleanTitle, matchPeople, pickDuration } from '../nl/event-draft';
import { matchUserInText } from '../nl/nl.match';
import { parseWhen, stripCommand } from '../stickers/sticker-rules';
import type { Button, Keyboard } from './bot-texts';
import { PEOPLE_PAGE, Person } from './draft-rules';

export type QuickKind = 'sticker' | 'event' | 'message';
export type QuickStep = 'text' | 'who' | 'when' | 'time' | 'own' | 'pick' | 'sum' | 'edit' | 'done';

export interface QuickData {
  kind: QuickKind;
  /** Текст стикера, название события или само сообщение. */
  text: string;
  /** День и время по часам человека. */
  date: string | null;
  time: string | null;
  /** Про день и время уже ответили («Без даты», «Без времени») — больше не спрашиваем. */
  noDate?: boolean;
  noTime?: boolean;
  /** Просили напомнить: без времени напоминания не будет — спросим. */
  remind?: boolean;
  minutes?: number;
  people: Person[];
  /** Что создано — для «Отменить». */
  result?: { id: string; chatId?: string } | null;
  note?: string | null;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);
const PART = /(?:^|[^а-яё])(?:утром|дн[её]м|вечером)(?![а-яё])/i;

/** День и время из слов — по часам человека. unclear — сказано, но не понял или уже прошло. */
export function whenOf(text: string, now: Date, tz: string): { date: string | null; time: string | null; unclear: boolean } {
  const due = pickDue(text, now, tz);
  if (due.at) {
    const p = zonedParts(Date.parse(due.at), tz);
    // «утром» у стикера — 9:00, как на доске стикеров
    if (!PART.test(text) || clockIn(text)) return { date: `${p.y}-${pad(p.m)}-${pad(p.d)}`, time: `${pad(p.hh)}:${pad(p.mm)}`, unclear: false };
  }
  if (PART.test(text) && !clockIn(text)) {
    const p = zonedParts(now.getTime(), tz);
    const w = parseWhen(text, new Date(p.y, p.m - 1, p.d, p.hh, p.mm));
    if (w.date && w.time) return isPast(w.date, w.time, now, tz) ? { date: null, time: null, unclear: true } : { ...w, unclear: false };
  }
  return { date: due.date, time: null, unclear: due.unclear };
}

export function isPast(date: string, time: string, now: Date, tz: string): boolean {
  return Date.parse(instantOf(date, time, tz)) <= now.getTime();
}

export function instantOf(date: string, time: string, tz: string): string {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = time.split(':').map(Number);
  return new Date(zonedToUtc(y, m, d, hh, mm, tz)).toISOString();
}

const EMPTY = /^(?:мне|себе|это|пожалуйста|о том|что|чтобы|про|об этом)?[\s.,!:—-]*$/i;

/** «Поставь напоминание на завтра на 10 утра позвонить подрядчику» → текст, день, время. */
export function stickerFrom(text: string, now: Date, tz: string, remind: boolean): QuickData {
  const w = whenOf(text, now, tz);
  const body = stripCommand(text).trim();
  const cut = stripDue(body).replace(/^(?:о том,?\s+)?(?:чтобы|что нужно|что надо|что|нужно|надо)\s+(?=\S)/i, '').replace(/[\s.,;—-]+$/, '');
  // срок убираем из текста, только если он сохранён отдельно
  const said = w.date || w.time ? cut : body.replace(/[\s.]+$/, '');
  // «напомни завтра» — осталась одна команда или один срок: спросим, о чём
  const bare = EMPTY.test(said) || /^(?:ы+|z+)$/i.test(stripDue(`${body.replace(/[\s.!]+$/, '')} ыыы`)) || /^(?:напомни|напомнить|запомни|(?:поставь|создай|сделай)\s+(?:мне\s+)?(?:напоминание|стикер|заметку))[\s.!]*$/i.test(text.trim());
  return {
    kind: 'sticker', text: bare ? '' : cap(said), date: w.date, time: w.time, remind, people: [],
    note: w.unclear ? 'Это время уже прошло или я его не понял.' : null,
  };
}

/** «Созвон с Глебом завтра в 10 на час» → название, начало, длительность, кого позвать. */
export function eventFrom(text: string, now: Date, tz: string, people: Person[]): QuickData {
  const w = whenOf(text, now, tz);
  const title = stripDue(cleanTitle(text.replace(/[.!\s]+$/, ''))).replace(/^на\s+(?=\S)/i, '').replace(/[\s,—-]+на$/i, '').trim();
  const who = matchPeople(text, people).ids;
  return {
    kind: 'event', text: title.length >= 3 ? cap(title).slice(0, 255) : '', date: w.date, time: w.time, minutes: pickDuration(text) ?? 60,
    people: people.filter((p) => who.includes(p.id)), note: w.unclear ? 'Это время уже прошло или я его не понял.' : null,
  };
}

const SAY = /^(?:пожалуйста[\s,]+)?(?:напиши|отправь|передай|скажи|сообщи|напомни)(?:те)?[\s,]+(?:сообщение[\s,]+)?/i;

/** «Напиши Глебу, что созвон в 15» → кому и что. Команды нет — отправляем весь текст как есть. */
export function messageFrom(text: string, people: Person[]): QuickData {
  const raw = text.trim();
  const cmd = SAY.exec(raw);
  const rest = cmd ? raw.slice(cmd[0].length) : raw;
  // адресат — только названный сразу после команды: «Глеб просил счёт» — это про Глеба, а не ему
  const head = cmd ? /^(\S+?)(?:\s+(\S+?))?([\s,:.—-]+|$)/.exec(rest) : null;
  let who: string | null = null;
  let body = rest;
  if (head) {
    const one = matchUserInText(head[1], people);
    const two = head[2] ? matchUserInText(`${head[1]} ${head[2]}`, people) : null;
    const surname = head[2] ? matchUserInText(head[2], people) : null;
    who = one ?? two;
    if (who) body = rest.slice(surname === who || (!one && two) ? head[0].length : head[1].length).replace(/^[\s,:.—-]+/, '').replace(/^(?:что|чтобы)\s+/i, (m) => (/чтобы/i.test(m) ? m : ''));
  }
  return { kind: 'message', text: who ? cap(body.trim()) : raw, date: null, time: null, people: people.filter((p) => p.id === who) };
}

/** О чём ещё спросить; всё известно — итог. */
export function quickNext(d: QuickData): QuickStep {
  if (d.kind === 'message') return !d.people.length ? 'who' : !d.text ? 'text' : 'sum';
  if (!d.text) return 'text';
  if (d.kind === 'event') return !d.date ? 'when' : !d.time ? 'time' : 'sum';
  if (!d.remind) return 'sum';
  return !d.date && !d.noDate ? 'when' : d.date && !d.time && !d.noTime ? 'time' : 'sum';
}

/** «завтра, 25 декабря, 10:00». */
export function whenText(d: Pick<QuickData, 'date' | 'time'>, today: string): string {
  if (!d.date) return 'без даты';
  const diff = Math.round((Date.parse(`${d.date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  const day = new Date(`${d.date}T12:00:00Z`).toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' });
  return [diff === 0 ? 'сегодня' : diff === 1 ? 'завтра' : null, day, d.time].filter(Boolean).join(', ');
}

const NAME: Record<QuickKind, { what: string; line: string; ask: string }> = {
  sticker: { what: 'Стикер', line: 'Что', ask: 'Что написать на стикере? Ответьте текстом.' },
  event: { what: 'Событие', line: 'Что', ask: 'Как назвать событие? Ответьте текстом.' },
  message: { what: 'Сообщение', line: 'Текст', ask: 'Что написать? Ответьте текстом.' },
};
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Строки итога: то, что будет создано. */
export function quickFacts(d: QuickData, today: string): string[] {
  const text = d.text ? `${NAME[d.kind].line}: «${clip(d.text, 1500)}»` : null;
  if (d.kind === 'message') return [`Кому: ${d.people[0]?.name ?? '—'}`, text].filter(Boolean) as string[];
  const when = d.date ? `Когда: ${whenText(d, today)}` : null;
  if (d.kind === 'event') {
    return [text, when, d.time ? `Длительность: ${d.minutes ?? 60} мин` : null, `Кого позвать: ${d.people.map((p) => p.name).join(', ') || 'только вы'}`].filter(Boolean) as string[];
  }
  return [text, when ?? 'Когда: без даты', `Напоминание: ${d.date && d.time ? `придёт сюда в ${d.time}` : 'не придёт — нужны день и время'}`].filter(Boolean) as string[];
}

const b = (id: string, text: string, op: string): Button => ({ text, callback_data: `b:qd:${id}.${op}` });
const pairs = (list: Button[]): Button[][] => list.reduce<Button[][]>((a, x, i) => { if (i % 2) a[a.length - 1].push(x); else a.push([x]); return a; }, []);

export interface QuickCtx { id: string; base: string; today: string; now: string; people?: Person[]; page?: number; editing?: boolean }

export function quickView(step: QuickStep, d: QuickData, c: QuickCtx): { text: string; markup: Keyboard } {
  const n = NAME[d.kind];
  const back = c.editing ? [[b(c.id, '← Назад', 'k')]] : [[b(c.id, 'Отмена', 'x')]];
  const known = [n.what, d.text ? `${n.line}: «${clip(d.text, 300)}»` : null, d.date ? `Когда: ${whenText(d, c.today)}` : null,
    d.kind === 'message' && d.people.length ? `Кому: ${d.people[0].name}` : null, d.note].filter(Boolean).join('\n');
  switch (step) {
    case 'text': return { text: `${known}\n\n${n.ask}`, markup: { inline_keyboard: back } };
    case 'who': {
      const all = c.people ?? [];
      const page = c.page ?? 0;
      const list = all.slice(page * PEOPLE_PAGE, (page + 1) * PEOPLE_PAGE);
      const more = [
        ...(page > 0 ? [b(c.id, '← Раньше', `wp.${page - 1}`)] : []),
        ...(all.length > (page + 1) * PEOPLE_PAGE ? [b(c.id, 'Ещё →', `wp.${page + 1}`)] : []),
      ];
      return {
        text: `${known}\n\n${all.length ? (d.kind === 'event' ? 'Кого позвать?' : 'Кому написать?') : 'В пространстве пока никого, кроме вас. Пригласите коллег в разделе «Команда».'}`,
        markup: { inline_keyboard: [
          ...pairs(list.map((p) => b(c.id, clip(p.name, 40), `w.${p.id}`))), ...(more.length ? [more] : []),
          ...(d.kind === 'event' ? [[b(c.id, 'Только я', 'w.0')]] : []), ...back,
        ] },
      };
    }
    case 'when':
      return {
        text: `${known}\n\n${d.kind === 'event' ? 'Когда?' : 'Когда напомнить?'}`,
        markup: { inline_keyboard: [
          [b(c.id, 'Сегодня', 'd.0'), b(c.id, 'Завтра', 'd.1')], [b(c.id, 'Своя дата и время', 'dx')],
          ...(d.kind === 'sticker' ? [[b(c.id, 'Без даты', 'd.n')]] : []), ...back,
        ] },
      };
    case 'time': {
      // на сегодня прошедшие часы не предлагаем
      const hours = ['09:00', '12:00', '15:00', '18:00', '20:00', '22:00'].filter((t) => d.date !== c.today || t > c.now).slice(0, 4);
      return {
        text: `${known}\n\nВо сколько?`,
        markup: { inline_keyboard: [
          ...pairs(hours.map((t) => b(c.id, t, `t.${t.replace(':', '')}`))),
            // #5719: своё время — отдельной кнопкой; написать его в чат можно и без неё
            [b(c.id, 'Своё время', 'to')],
          ...(d.kind === 'sticker' ? [[b(c.id, 'Без времени', 't.n')]] : []), ...back,
        ] },
      };
    }
    case 'own': return { text: `${known}\n\nНапишите время, например 14:30. Можно голосом.`, markup: { inline_keyboard: back } };
    case 'pick': return { text: `${known}\n\nНапишите день и время ответом, например: «25.12 15:00» или «в пятницу в 10».`, markup: { inline_keyboard: back } };
    case 'edit':
      return {
        text: `${[n.what, ...quickFacts(d, c.today)].join('\n')}\n\nЧто изменить?`,
        markup: { inline_keyboard: [
          // #5719 п. 5: сразу текст, день или время — без окна посередине
          [b(c.id, d.kind === 'event' ? 'Название' : 'Текст', 'et'), ...(d.kind === 'message' ? [b(c.id, 'Кому', 'ew')] : [b(c.id, 'День', 'ed'), b(c.id, 'Время', 'ez')])],
          ...(d.kind === 'event' ? [[b(c.id, 'Кого позвать', 'ew')]] : []), [b(c.id, '← Назад', 'k')],
        ] },
      };
    case 'done': {
      const url = d.kind === 'sticker' ? `${c.base}/stickers` : d.kind === 'event' ? `${c.base}/calendar` : `${c.base}/chat/${d.result?.chatId ?? ''}`;
      const head = d.kind === 'sticker' ? '✅ Стикер создан' : d.kind === 'event' ? '✅ Событие в календаре' : '✅ Сообщение отправлено';
      return {
        text: [head, ...quickFacts(d, c.today)].join('\n'),
        markup: { inline_keyboard: [[{ text: d.kind === 'sticker' ? 'Открыть стикеры' : d.kind === 'event' ? 'Открыть календарь' : 'Открыть чат', url }, b(c.id, 'Отменить', 'u')]] },
      };
    }
    default:
      return {
        text: [`${n.what} — проверьте:`, '', ...quickFacts(d, c.today), ...(d.note ? [d.note] : [])].join('\n'),
        markup: { inline_keyboard: [[b(c.id, d.kind === 'message' ? 'Отправить' : 'Создать', 'c'), b(c.id, 'Изменить', 'e')], [b(c.id, 'Отмена', 'x')]] },
      };
  }
}
