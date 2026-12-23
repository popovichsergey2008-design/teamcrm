/**
 * Раскладка календаря: какие дни показываем и куда на сетке ложится событие.
 *
 * Вынесено отдельно от экрана, потому что это ровно то место, где календари ошибаются
 * молча: событие, переходящее через полночь, «весь день», неделя на стыке месяцев,
 * два события в одно время. Ошибку здесь человек видит как «встреча исчезла» — и не
 * может понять, потерял её календарь или он сам.
 *
 * Неделя начинается с понедельника: у нас рабочая неделя, а не американская.
 */
import { IS_EN } from './locale';
import { zonedParts, zonedToMs } from './app-tz';

export interface GridEvent {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  allDay?: boolean;
}

/** Кусок события в пределах ОДНОГО дня: доли суток сверху и по высоте. */
export interface DaySegment<T extends GridEvent = GridEvent> {
  event: T;
  dayIndex: number;
  /** 0…1 от начала суток */
  top: number;
  /** 0…1, минимум — чтобы пятиминутная встреча не превратилась в невидимую полоску */
  height: number;
  /** событие началось раньше этого дня */
  continuesFrom: boolean;
  /** событие продолжается после этого дня */
  continuesTo: boolean;
  /** колонка при наложении и сколько всего колонок */
  column: number;
  columns: number;
  /** Настоящая длительность (0…1) — без минимальной высоты плитки. */
  realHeight?: number;
}

const DAY_MS = 86_400_000;
const MIN_HEIGHT = 0.02; // ~30 минут суток

/*
  #5419: дни и часы сетки — в поясе профиля, а не устройства. Полночь дня — настоящий момент
  полуночи в поясе профиля; при совпадении поясов всё как раньше.
*/
export function startOfDay(d: Date): Date {
  const p = zonedParts(d);
  return new Date(zonedToMs(p.y, p.m, p.d));
}

export function addDays(d: Date, n: number): Date {
  const p = zonedParts(d);
  return new Date(zonedToMs(p.y, p.m, p.d + n, p.h, p.min));
}

/** Первый день недели, в которую попадает дата: понедельник, в английской версии — воскресенье (#5517 п. 8). */
export function startOfWeek(d: Date): Date {
  const x = startOfDay(d);
  return addDays(x, -(IS_EN ? zonedParts(x).dow % 7 : zonedParts(x).dow - 1));
}

/** Число месяца, месяц (0–11), год и день недели (0 = вс) — в поясе профиля. */
export function dayNum(d: Date): number { return zonedParts(d).d; }
export function monthOf(d: Date): number { return zonedParts(d).m - 1; }
export function yearOf(d: Date): number { return zonedParts(d).y; }
export function weekdayOf(d: Date): number { return zonedParts(d).dow % 7; }
/** Момент «день d, hh:mm» в поясе профиля. */
export function atTime(day: Date, h: number, m = 0): Date {
  const p = zonedParts(day);
  return new Date(zonedToMs(p.y, p.m, p.d, h, m));
}

/** Дни, которые показывает вид. Месяц всегда отдаёт целые недели — сетка обязана быть прямоугольной. */
export function daysOf(view: 'day' | 'week' | 'month' | 'list', anchor: Date): Date[] {
  if (view === 'day') return [startOfDay(anchor)];
  if (view === 'week') return Array.from({ length: 7 }, (_, i) => addDays(startOfWeek(anchor), i));
  if (view === 'month') {
    const p = zonedParts(anchor);
    const first = new Date(zonedToMs(p.y, p.m, 1));
    const last = new Date(zonedToMs(p.y, p.m + 1, 0));
    const from = startOfWeek(first);
    const to = addDays(startOfWeek(last), 6);
    const out: Date[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
    return out;
  }
  // список: две недели вперёд от сегодняшнего дня
  return Array.from({ length: 14 }, (_, i) => addDays(startOfDay(anchor), i));
}

/**
 * Событие → куски по дням.
 *
 * Событие, начавшееся вчера в 23:00 и закончившееся сегодня в 01:00, обязано быть видно
 * в обоих днях, а не исчезнуть из вчерашнего или растянуться на сутки.
 */
export function splitByDay<T extends GridEvent>(event: T, days: Date[]): DaySegment<T>[] {
  const start = new Date(event.startsAt);
  const end = new Date(event.endsAt);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return [];

  const out: DaySegment<T>[] = [];
  for (const [dayIndex, day] of days.entries()) {
    const dayStart = startOfDay(day);
    const dayEnd = addDays(dayStart, 1);
    if (end <= dayStart || start >= dayEnd) continue;

    const from = Math.max(start.getTime(), dayStart.getTime());
    const to = Math.min(end.getTime(), dayEnd.getTime());
    const top = (from - dayStart.getTime()) / DAY_MS;
    const height = Math.max((to - from) / DAY_MS, MIN_HEIGHT);
    out.push({
      event,
      dayIndex,
      top,
      // событие не должно вылезать за нижний край суток
      height: Math.min(height, 1 - top),
      realHeight: Math.min((to - from) / DAY_MS, 1 - top),
      continuesFrom: start < dayStart,
      continuesTo: end > dayEnd,
      column: 0,
      columns: 1,
    });
  }
  return out;
}

/**
 * Наложения внутри одного дня → колонки.
 *
 * Два события на одно время должны стоять рядом, а не друг на друге: закрытое сверху
 * событие для человека не существует. Алгоритм простой и предсказуемый: события по
 * времени начала, каждое занимает первую свободную колонку; группа считается закрытой,
 * когда началось событие позже конца всех предыдущих.
 */
export function layoutDay<T extends GridEvent>(segments: DaySegment<T>[]): DaySegment<T>[] {
  const sorted = [...segments].sort((a, b) => a.top - b.top || b.height - a.height);
  /*
    20.11.2026: короткие встречи, которые по времени НЕ пересекаются (09:20–09:22, 09:31–09:36),
    наезжали друг на друга только из-за минимальной высоты плитки — и делили колонку на узкие
    столбики, где не читалось ни слова. Такую встречу ставим сразу под предыдущей, на всю ширину:
    время на плитке написано, а цепочка сдвигов — не больше трёх минимальных высот (~1,5 ч).
  */
  let realEnd = 0;
  let shownEnd = 0;
  for (const seg of sorted) {
    const real = seg.realHeight ?? seg.height;
    const start = seg.top;
    if (start >= realEnd - 1e-9 && start < shownEnd - 1e-9 && shownEnd - start <= 3 * MIN_HEIGHT + 1e-9) {
      seg.top = Math.min(shownEnd, 1 - seg.height);
    }
    realEnd = Math.max(realEnd, start + real);
    shownEnd = Math.max(shownEnd, seg.top + seg.height);
  }
  let group: DaySegment<T>[] = [];
  let groupEnd = 0;

  const closeGroup = () => {
    const columns = group.reduce((max, s) => Math.max(max, s.column + 1), 1);
    for (const s of group) s.columns = columns;
    group = [];
    groupEnd = 0;
  };

  for (const seg of sorted) {
    if (group.length && seg.top >= groupEnd - 1e-9) closeGroup();
    const busy = new Set(group.filter((s) => s.top + s.height > seg.top + 1e-9).map((s) => s.column));
    let col = 0;
    while (busy.has(col)) col++;
    seg.column = col;
    group.push(seg);
    groupEnd = Math.max(groupEnd, seg.top + seg.height);
  }
  closeGroup();
  return sorted;
}

/** Выходной по настройке организации: день недели или явная праздничная дата. */
export function isDayOff(day: Date, work: { weekendDays: number[]; holidays: string[] }): boolean {
  const p = zonedParts(day);
  if (work.weekendDays?.includes(p.dow % 7)) return true;
  const iso = `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
  return (work.holidays ?? []).includes(iso);
}

/** «09:00» → доля суток. Нужна, чтобы подсветить рабочие часы на сетке. */
export function timeToFraction(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m)) return 0;
  return Math.min(Math.max((h * 60 + m) / 1440, 0), 1);
}

/** Заголовок периода — то, что человек читает вместо дат: «25 — 31 августа». */
export function rangeTitle(view: 'day' | 'week' | 'month' | 'list', days: Date[]): string {
  if (!days.length) return '';
  const first = days[0];
  const last = days[days.length - 1];
  const month = (d: Date) => d.toLocaleDateString('ru-RU', { month: 'long' });
  if (view === 'day') return first.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', year: 'numeric' });
  if (view === 'month') {
    // в месячной сетке крайние дни принадлежат соседям — подписываем по середине
    const mid = days[Math.floor(days.length / 2)];
    return `${month(mid)} ${yearOf(mid)}`;
  }
  // У диапазона месяц — в родительном падеже («5 — 11 октября»): одно { month: 'long' }
  // даёт именительный («октябрь»), а вместе с числом — родительный.
  const dayMonth = (d: Date) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long' });
  const sameMonth = monthOf(first) === monthOf(last);
  // #5340: по-английски «Dec 14–20», «Dec 28 – Jan 3»
  if (IS_EN) {
    const md = (d: Date) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
    return sameMonth ? `${md(first)}–${dayNum(last)}` : `${md(first)} – ${md(last)}`;
  }
  return sameMonth
    ? `${dayNum(first)} — ${dayMonth(last)}`
    : `${dayMonth(first)} — ${dayMonth(last)}`;
}


/**
 * Как выглядит срок задачи в календаре.
 *
 * До сих пор все сроки были одинаково серыми: и «сдать отчёт в пятницу», и
 * просроченное третьего дня. Смотреть на такой календарь бессмысленно — он не
 * отвечает на единственный вопрос, ради которого в него заглядывают: «что горит».
 *
 * Порядок проверок и есть смысл: СНАЧАЛА сделанное (оно уже никого не касается),
 * потом просроченное (оно важнее любого приоритета), и только потом сам приоритет.
 * Перепутать порядок — значит красить сделанную вчера срочную задачу красным.
 */
export type DueMark = 'done' | 'review' | 'overdue' | 'urgent' | 'high' | 'normal';

export function dueMark(
  task: { deadline_at: string; priority?: string | null; closed_at?: string | null; status?: string; stage?: string | null },
  now: Date = new Date(),
): DueMark {
  if (task.closed_at) return 'done';
  // #5509: сданная задача ждёт решения постановщика — «на проверке», а не «просрочено»
  if (['testing', 'review', 'approval'].includes(task.stage ?? '')) return 'review';
  if (new Date(task.deadline_at).getTime() < now.getTime()) return 'overdue';
  if (task.priority === 'urgent') return 'urgent';
  if (task.priority === 'high') return 'high';
  return 'normal';
}

/** Подпись метки — она же подсказка при наведении и текст для тех, кто не различает цвета. */
export const DUE_LABEL: Record<DueMark, string> = {
  done: 'сделано',
  review: 'на проверке',
  overdue: 'просрочено',
  urgent: 'срочно',
  high: 'важно',
  normal: 'срок',
};
