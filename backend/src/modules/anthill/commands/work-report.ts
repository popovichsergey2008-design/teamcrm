/**
 * #5282: «отчёт о проделанной работе за период» — разбор периода и текст отчёта.
 *
 * Сделано — задачи, перешедшие в «готово» в этот период (дата — из журнала переходов статусов,
 * ТЗ-32; нет записи — дата закрытия). В работе — открытые задачи со сроком. Просрочено — открытые
 * со сроком раньше сейчас. Все задачи исполнителя, а не только видимые на доске
 * (свёрнутые «Показать более ранние» тоже).
 */
import { zonedParts, zonedToUtc } from '../../calendar/find-time';

export interface Period { from: Date; to: Date; label: string }

const DAY = 86_400_000;
const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const MONTH_LABEL = ['январь', 'февраль', 'март', 'апрель', 'май', 'июнь', 'июль', 'август', 'сентябрь', 'октябрь', 'ноябрь', 'декабрь'];
const pad = (n: number) => String(n).padStart(2, '0');
const dm = (d: { m: number; d: number }) => `${pad(d.d)}.${pad(d.m)}`;

function shift(y: number, m: number, d: number, n: number) {
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

/**
 * Период из фразы: «за неделю» (последние 7 дней), «прошлая неделя» (пн–вс), «эта неделя»,
 * «за месяц» (30 дней), «прошлый месяц», «за ноябрь», «7–13.12», «с 1.12 по 15.12», «за N дней»,
 * «вчера», «сегодня», «за всё время». Ничего не сказано — последние 7 дней.
 */
export function parsePeriod(text: string, now: Date, tz: string): Period {
  const t = ` ${String(text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[—–]/g, '-')} `;
  const p = zonedParts(now.getTime(), tz);
  const today = { y: p.y, m: p.m, d: p.d };
  const wd = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
  const start = (x: { y: number; m: number; d: number }) => new Date(zonedToUtc(x.y, x.m, x.d, 0, 0, tz));
  const range = (a: { y: number; m: number; d: number }, b: { y: number; m: number; d: number }, label: string): Period => {
    const end = shift(b.y, b.m, b.d, 1);
    return { from: start(a), to: start(end), label };
  };
  const yearOf = (m: number) => (m > p.m + 1 ? p.y - 1 : p.y);
  let m: RegExpExecArray | null;
  // «с 1.12 по 15.12», «7-13.12», «07.12-13.12», «с 1 по 15 декабря»
  if ((m = /(\d{1,2})(?:\.(\d{1,2}))?\s*(?:-|по|до)\s*(\d{1,2})\.(\d{1,2})/.exec(t))) {
    const m2 = +m[4]; const m1 = m[2] ? +m[2] : m2;
    const a = { y: yearOf(m1), m: m1, d: +m[1] }; const b = { y: yearOf(m2), m: m2, d: +m[3] };
    return range(a, b, `${dm(a)}–${dm(b)}`);
  }
  // после нормализации фразы точки становятся пробелами: «7-13 12», «с 1 12 по 15 12»
  if ((m = /(?:^|\s)(\d{1,2})(?:\s(\d{1,2}))?\s*(?:-|по|до)\s*(\d{1,2})\s(\d{1,2})(?=\s|$)/.exec(t)) && +m[4] >= 1 && +m[4] <= 12) {
    const m2 = +m[4]; const m1 = m[2] ? +m[2] : m2;
    const a = { y: yearOf(m1), m: m1, d: +m[1] }; const b = { y: yearOf(m2), m: m2, d: +m[3] };
    return range(a, b, `${dm(a)}–${dm(b)}`);
  }
  // #5311: «1–15 декабря», «14-20 декабря 2026 года»
  if ((m = /(?:^|\s)(\d{1,2})\s*-\s*(\d{1,2})\s+([а-я]+)/.exec(t))) {
    const mi = MONTHS.findIndex((x) => m![3].startsWith(x));
    if (mi >= 0) { const a = { y: yearOf(mi + 1), m: mi + 1, d: +m[1] }; const b = { ...a, d: +m[2] }; return range(a, b, `${dm(a)}–${dm(b)}`); }
  }
  if ((m = /с\s+(\d{1,2})\s+по\s+(\d{1,2})\s+([а-я]+)/.exec(t))) {
    const mi = MONTHS.findIndex((x) => m![3].startsWith(x));
    if (mi >= 0) { const a = { y: yearOf(mi + 1), m: mi + 1, d: +m[1] }; const b = { ...a, d: +m[2] }; return range(a, b, `${dm(a)}–${dm(b)}`); }
  }
  if (/прошл\S* недел/.test(t)) {
    const mon = shift(p.y, p.m, p.d, -((wd + 6) % 7) - 7); const sun = shift(mon.y, mon.m, mon.d, 6);
    return range(mon, sun, `прошлую неделю (${dm(mon)}–${dm(sun)})`);
  }
  if (/(эт\S*|текущ\S*) недел/.test(t)) {
    // #5311: «эта неделя» — понедельник–воскресенье текущей недели
    const mon = shift(p.y, p.m, p.d, -((wd + 6) % 7)); const sun = shift(mon.y, mon.m, mon.d, 6);
    return range(mon, sun, `эту неделю (${dm(mon)}–${dm(sun)})`);
  }
  if (/прошл\S* месяц/.test(t)) {
    const a = { y: p.m === 1 ? p.y - 1 : p.y, m: p.m === 1 ? 12 : p.m - 1, d: 1 };
    const last = shift(p.y, p.m, 1, -1);
    return range(a, last, MONTH_LABEL[a.m - 1]);
  }
  if ((m = /за\s+([а-я]+)(?:\s|$)/.exec(t))) {
    const mi = MONTHS.findIndex((x) => m![1].startsWith(x));
    if (mi >= 0) {
      const y = yearOf(mi + 1); const a = { y, m: mi + 1, d: 1 };
      const next = mi === 11 ? { y: y + 1, m: 1, d: 1 } : { y, m: mi + 2, d: 1 };
      const b = shift(next.y, next.m, next.d, -1);
      return range(a, b, MONTH_LABEL[mi]);
    }
  }
  if (/(эт\S*|текущ\S*) месяц/.test(t)) return range({ y: p.y, m: p.m, d: 1 }, today, MONTH_LABEL[p.m - 1]);
  if (/за\s+месяц|последн\S* месяц|30 дн/.test(t)) { const a = shift(p.y, p.m, p.d, -29); return range(a, today, `30 дней (${dm(a)}–${dm(today)})`); }
  if ((m = /за\s+(\d{1,3})\s+дн/.exec(t))) { const n = Math.min(366, Math.max(1, +m[1])); const a = shift(p.y, p.m, p.d, -(n - 1)); return range(a, today, `${n} дн. (${dm(a)}–${dm(today)})`); }
  if (/вчера/.test(t)) { const y = shift(p.y, p.m, p.d, -1); return range(y, y, `вчера (${dm(y)})`); }
  if (/сегодня/.test(t)) return range(today, today, `сегодня (${dm(today)})`);
  if (/вс[её] время|за все время/.test(t)) return { from: new Date(0), to: new Date(now.getTime() + DAY), label: 'всё время' };
  const a = shift(p.y, p.m, p.d, -6);
  return range(a, today, `неделю (${dm(a)}–${dm(today)})`);
}

export interface ReportTask { id: string; title: string; projectId: string; projectName: string; doneAt?: Date | null; deadlineAt?: Date | null; stage?: string }

const day = (d: Date, tz: string) => new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit' }).format(d);
/** #5311: срок с часами, если он не «к концу дня»: «03.12, 21:00» — видно, почему в другом поясе дата другая. */
const dueDay = (d: Date, tz: string) => {
  const hm = new Intl.DateTimeFormat('ru-RU', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(d);
  return /^(00:00|23:59)$/.test(hm) ? day(d, tz) : `${day(d, tz)}, ${hm}`;
};

/** Отчёт тремя блоками: Сделано (с датой готовности), В работе (со сроком), Просрочено. */
export function reportText(who: string, period: Period, done: ReportTask[], open: ReportTask[], now: Date, tz: string, base: string): string {
  const link = (t: ReportTask) => `[#${t.id} ${t.title}](${base}/projects/${t.projectId}/task/${t.id})`;
  const overdue = open.filter((t) => t.deadlineAt && t.deadlineAt.getTime() < now.getTime());
  // «В работе» — все открытые задачи (просроченные тоже, с пометкой); «Просрочено» — те из них, где срок прошёл
  const inWork = open;
  const block = (title: string, list: ReportTask[], line: (t: ReportTask) => string, empty: string) =>
    [`**${title} · ${list.length}**`, ...(list.length ? list.slice(0, 40).map((t) => `- ${line(t)}`) : [`- ${empty}`]), ...(list.length > 40 ? [`- …и ещё ${list.length - 40}`] : [])].join('\n');
  return [
    `Отчёт о проделанной работе: ${who}, за ${period.label}.`,
    '',
    block('Сделано', done, (t) => `${link(t)} — готово ${t.doneAt ? day(t.doneAt, tz) : '—'}`, 'за этот период задач в «Готово» нет'),
    '',
    block('В работе', inWork, (t) => `${link(t)}${t.deadlineAt ? ` — срок ${dueDay(t.deadlineAt, tz)}${overdue.includes(t) ? ' (просрочена)' : ''}` : ' — без срока'}`, 'открытых задач нет'),
    '',
    block('Просрочено', overdue, (t) => `${link(t)} — срок был ${dueDay(t.deadlineAt!, tz)}`, 'просрочек нет'),
  ].join('\n');
}
