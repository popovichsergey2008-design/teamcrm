/**
 * Утренний план «Фокуса дня» (#4891, п. 1, 1а): ёмкость дня и таймлайн. Чистая функция:
 * рабочий день − встречи = доступно; запланировано и резерв; задачи — в свободных окнах
 * между встречами; цифры сходятся арифметически, встречи вычитаются один раз.
 */
import { freeSlots, Interval, zonedToUtc } from '../calendar/find-time';
import { DECISION_MINUTES } from '../decision-queue/decision-queue.rules';

const MIN = 60_000;

export interface PlanItemIn {
  id: string; taskId: string | null; title: string; kind: 'task' | 'review' | 'approval';
  estimateMin: number | null; rank: number; done: boolean;
  /** Блок этой задачи в календаре на сегодня — тогда ставим её туда, где он стоит. */
  block?: Interval | null;
}

export interface DayPlanInput {
  now: number;
  date: string; // YYYY-MM-DD в поясе человека
  timeZone: string;
  workStart: string; workEnd: string;
  lunchStart?: string | null; lunchEnd?: string | null;
  meetings: { title: string; start: number; end: number }[];
  /** Прочие блоки календаря (фокус, время на задачи вне плана) — тоже занятость. */
  otherBlocks: Interval[];
  items: PlanItemIn[];
  /** Проверки и решения — одним блоком (п. 4). */
  reviews: number;
}

export interface Slot {
  kind: 'meeting' | 'task' | 'reviews' | 'reserve' | 'lunch';
  title: string;
  start: number; end: number;
  itemId?: string; taskId?: string | null;
  /** Оценки нет — 1 ч и пометка «≈» (п. 1). */
  estimated?: boolean;
  count?: number;
}

export interface DayPlan {
  /** Рабочий день уже идёт: числа — от текущего времени до его конца. */
  started: boolean;
  workMin: number;
  meetingMin: number;
  availableMin: number;
  plannedMin: number;
  reviewsMin: number;
  reserveMin: number;
  /** На сколько задач больше, чем свободного времени (п. 1а). */
  overloadMin: number;
  timeline: Slot[];
  /** Задачи, которым не нашлось окна, — по рангу. */
  unplaced: string[];
}

const hm = (s: string | null | undefined) => { const [h, m] = String(s ?? '').split(':').map(Number); return { h: h || 0, m: m || 0 }; };
const union = (list: Interval[]) => {
  const s = [...list].filter((x) => x.end > x.start).sort((a, b) => a.start - b.start);
  let n = 0; let cs = -1; let ce = -1;
  for (const x of s) { if (x.start > ce) { if (ce > cs) n += ce - cs; cs = x.start; ce = x.end; } else ce = Math.max(ce, x.end); }
  if (ce > cs) n += ce - cs;
  return n;
};

/**
 * Сколько минут на проверки: та же оценка, что в разборе решений (#4890: 10 решений ≈ 20 минут),
 * не меньше 15 и не больше 2 ч — одно число и в плане дня, и в Пульсе.
 */
export const reviewsMinutes = (n: number) => (n > 0 ? Math.max(15, Math.min(120, Math.round(n * DECISION_MINUTES / 5) * 5)) : 0);

export function dayPlan(input: DayPlanInput): DayPlan {
  const [y, mo, d] = input.date.split('-').map(Number);
  const ws = hm(input.workStart); const we = hm(input.workEnd);
  const dayStart = zonedToUtc(y, mo, d, ws.h, ws.m, input.timeZone);
  const dayEnd = zonedToUtc(y, mo, d, we.h, we.m, input.timeZone);
  let lunch: Interval | null = null;
  if (input.lunchStart && input.lunchEnd) {
    const ls = hm(input.lunchStart); const le = hm(input.lunchEnd);
    const a = zonedToUtc(y, mo, d, ls.h, ls.m, input.timeZone);
    const b = zonedToUtc(y, mo, d, le.h, le.m, input.timeZone);
    if (b > a) lunch = { start: Math.max(a, dayStart), end: Math.min(b, dayEnd) };
  }
  const clip = (x: Interval) => ({ start: Math.max(x.start, dayStart), end: Math.min(x.end, dayEnd) });
  const meetings = input.meetings.map((m) => ({ ...m, ...clip(m) })).filter((m) => m.end > m.start);
  // #5496 п. 4: день идёт — считаем от текущего времени, прошедшие часы и встречи в счёт не идут
  const from = Math.max(dayStart, Math.ceil((input.now + MIN) / (5 * MIN)) * 5 * MIN);
  const started = input.now > dayStart;
  const rest = (list: Interval[]) => list.map((x) => ({ start: Math.max(x.start, from), end: Math.min(x.end, dayEnd) })).filter((x) => x.end > x.start);
  const lunchLeft = lunch ? rest([lunch]) : [];
  // рабочий день — без обеда; встречи — объединением, накладка не считается дважды
  const workMin = Math.round((Math.max(0, dayEnd - from) - union(lunchLeft)) / MIN);
  const meetLeft = rest(meetings);
  const meetingMin = Math.round((union([...meetLeft, ...lunchLeft]) - union(lunchLeft)) / MIN);
  const availableMin = Math.max(0, workMin - meetingMin);

  const timeline: Slot[] = meetings.map((m) => ({ kind: 'meeting' as const, title: m.title, start: m.start, end: m.end }));
  if (lunch) timeline.push({ kind: 'lunch', title: 'Обед', start: lunch.start, end: lunch.end });

  const tasks = input.items.filter((i) => !i.done && (i.kind === 'task' || i.kind === 'review') && i.taskId).sort((a, b) => a.rank - b.rank);
  const busy: Interval[] = [...meetings, ...input.otherBlocks.map(clip), ...(lunch ? [lunch] : [])];
  // задачи, у которых уже есть блок в календаре, стоят там же — «это те же блоки» (ТЗ календаря, п. 8)
  for (const t of tasks) if (t.block) busy.push(clip(t.block));
  let free = freeSlots(from < dayEnd ? [{ start: from, end: dayEnd }] : [], busy).map((f) => ({ ...f }));
  const take = (len: number, notBefore = 0): Interval | null => {
    const f = free.find((x) => Math.max(x.start, notBefore) + len <= x.end);
    if (!f) return null;
    const s = Math.max(f.start, notBefore);
    const out = { start: s, end: s + len };
    // отрезаем занятое из окна
    free = free.flatMap((x) => (x !== f ? [x] : [{ start: x.start, end: s }, { start: s + len, end: x.end }])).filter((x) => x.end - x.start >= 5 * MIN);
    return out;
  };

  // время, занятое в календаре вне плана (фокус, другие задачи), — тоже запланировано: иначе резерв больше, чем окна
  const otherLeft = rest(input.otherBlocks);
  let plannedMs = union([...otherLeft, ...meetLeft, ...lunchLeft]) - union([...meetLeft, ...lunchLeft]);
  const unplaced: string[] = [];
  for (const t of tasks) {
    const len = (t.estimateMin ?? 60) * MIN;
    const block = t.block ? clip(t.block) : null;
    plannedMs += block && block.end > from ? block.end - Math.max(block.start, from) : len;
    const at = block ?? take(len);
    if (!at) { unplaced.push(t.id); continue; }
    timeline.push({ kind: 'task', title: t.title, start: at.start, end: at.end, itemId: t.id, taskId: t.taskId, estimated: t.estimateMin == null });
  }
  const reviewsMin = reviewsMinutes(input.reviews);
  if (reviewsMin) {
    // блок проверок — во второй половине дня, если там есть место
    const afternoon = zonedToUtc(y, mo, d, 15, 0, input.timeZone);
    const at = take(reviewsMin * MIN, afternoon) ?? take(reviewsMin * MIN);
    if (at) timeline.push({ kind: 'reviews', title: 'Проверки и решения', start: at.start, end: at.end, count: input.reviews });
  }
  const plannedMin = Math.round(plannedMs / MIN);
  const reserveMin = Math.max(0, availableMin - plannedMin - reviewsMin);
  // рабочий день кончился — перегруза нет: планировать уже нечего
  const overloadMin = from >= dayEnd ? 0 : Math.max(0, plannedMin + reviewsMin - availableMin);
  // резерв — всеми свободными окнами: их сумма и есть число в сводке
  let left = reserveMin * MIN;
  for (const f of free) {
    if (left < 5 * MIN) break;
    const len = Math.min(f.end - f.start, left);
    timeline.push({ kind: 'reserve', title: 'резерв', start: f.start, end: f.start + len });
    left -= len;
  }
  return {
    started, workMin, meetingMin, availableMin, plannedMin, reviewsMin, reserveMin, overloadMin,
    timeline: timeline.sort((a, b) => a.start - b.start), unplaced,
  };
}

/** Короткое название для брифа (п. 2): до 60 знаков, без «Проверить и принять: …», без обрыва посреди слова. */
export function shortTitle(t: string, max = 60): string {
  const s = String(t ?? '').replace(/^(проверить и принять|согласовать)\s*:\s*/i, '').trim();
  if (s.length <= max) return s;
  const cut = s.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  // #5429 п. 2: обрезанное название — с многоточием, а не посреди фразы
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).replace(/[,;:\s—-]+$/, '')}…`;
}

export const hours = (min: number) => {
  const h = Math.floor(min / 60); const m = min % 60;
  return h && m ? `${h} ч ${m} мин` : h ? `${h} ч` : `${m} мин`;
};
