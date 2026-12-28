/**
 * #5228, Б2: сроки из фразы договорённости — правилами, по часовому поясу из профиля и
 * концу рабочего дня (по умолчанию 18:00). Чистые функции: фраза + «сейчас» → момент UTC.
 *
 * Таблица ТЗ:
 *  «сегодня», «до конца дня»       → сегодня, конец рабочего дня
 *  «после обеда»                    → сегодня 15:00
 *  «завтра» / «завтра утром»        → завтра 18:00 / 10:00
 *  «к пятнице», «до пятницы»        → ближайшая пятница 18:00 (пятница после 18:00 — следующая)
 *  «до конца недели»                → пятница 18:00
 *  «на следующей неделе»            → пятница следующей недели 18:00, «не уверен»
 *  «через 2 дня», «через неделю»    → +2 / +7 дней, 18:00
 *  «к 15-му», «до 15 декабря»       → 15-е 18:00; прошло — следующий месяц
 *  «в течение 10 рабочих дней»      → +10 рабочих дней по календарю пространства
 *  срока нет                        → пусто, в плашке «срок?»
 * Выходные и праздники — производственный календарь РФ плюс праздники пространства.
 */
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import { numeralsToDigits } from '../nl/event-draft';

export interface WorkCalendar {
  /** конец рабочего дня «ЧЧ:ММ» */
  workEnd?: string;
  /** выходные: 0 — вс … 6 — сб */
  weekendDays?: number[];
  /** праздники пространства YYYY-MM-DD — сверх календаря РФ */
  holidays?: string[];
}

export interface Due {
  at: Date;
  /** как срок прозвучал во фразе — для плашки и проверки */
  phrase: string;
  uncertain: boolean;
  /** час назван («at 10», «morning»), а не подставлен конец рабочего дня */
  timed?: boolean;
}

/**
 * Нерабочие праздничные дни РФ (производственный календарь). 2026 — по постановлению
 * с переносами; 2027 — праздники по ТК с переносом выходного совпадения на понедельник.
 */
export const RU_HOLIDAYS = new Set<string>([
  '2026-01-01', '2026-01-02', '2026-01-03', '2026-01-04', '2026-01-05', '2026-01-06', '2026-01-07', '2026-01-08', '2026-01-09',
  '2026-02-23', '2026-03-09', '2026-05-01', '2026-05-11', '2026-06-12', '2026-11-04', '2026-12-31',
  '2027-01-01', '2027-01-04', '2027-01-05', '2027-01-06', '2027-01-07', '2027-01-08',
  '2027-02-22', '2027-02-23', '2027-03-08', '2027-05-03', '2027-05-10', '2027-06-14', '2027-11-04', '2027-12-31',
]);

const DAY = 86_400_000;
const WD: Record<string, number> = {
  'понедельник': 1, 'понедельника': 1, 'понедельнику': 1, 'пн': 1,
  'вторник': 2, 'вторника': 2, 'вторнику': 2, 'вт': 2,
  'среда': 3, 'среду': 3, 'среды': 3, 'среде': 3, 'ср': 3,
  'четверг': 4, 'четверга': 4, 'четвергу': 4, 'чт': 4,
  'пятница': 5, 'пятницу': 5, 'пятницы': 5, 'пятнице': 5, 'пт': 5,
  'суббота': 6, 'субботу': 6, 'субботы': 6, 'субботе': 6, 'сб': 6,
  'воскресенье': 0, 'воскресенья': 0, 'воскресенью': 0, 'вс': 0,
};
const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'ма', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];

function hm(s: string | undefined, fallback: [number, number]): [number, number] {
  const m = /^(\d{1,2}):(\d{2})/.exec(s ?? '');
  return m ? [+m[1], +m[2]] : fallback;
}

/** Местная дата (y, m, d) → «YYYY-MM-DD». */
const ymd = (y: number, m: number, d: number) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

/** Сдвиг календарной даты на n дней (без поясов — арифметика по UTC-полуночи). */
function shift(y: number, m: number, d: number, n: number): { y: number; m: number; d: number; wd: number } {
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}

export function isWorkday(y: number, m: number, d: number, cal: WorkCalendar = {}): boolean {
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const weekend = cal.weekendDays ?? [0, 6];
  if (weekend.includes(wd)) return false;
  const key = ymd(y, m, d);
  return !RU_HOLIDAYS.has(key) && !(cal.holidays ?? []).includes(key);
}

/** +n рабочих дней от даты (сама дата не считается). */
export function addWorkdays(y: number, m: number, d: number, n: number, cal: WorkCalendar = {}) {
  let cur = { y, m, d, wd: 0 };
  let left = n;
  for (let guard = 0; left > 0 && guard < 400; guard++) {
    cur = shift(cur.y, cur.m, cur.d, 1);
    if (isWorkday(cur.y, cur.m, cur.d, cal)) left--;
  }
  return cur;
}

/** Срок из фразы. Нет срока — null («срок?» в плашке). */
export function parseDue(raw: string, now: Date, tz: string, cal: WorkCalendar = {}): Due | null {
  const t = numeralsToDigits(` ${raw.toLowerCase().replace(/ё/g, 'е').replace(/[«»"!?.,;:()]/g, ' ').replace(/\s+/g, ' ')} `);
  // #5244: «в 10 по мск», «утром по Москве» — по Москве, а не по поясу автора
  if (/ по (мск|москве|московскому)( |$)| мск( |$)/.test(t)) tz = 'Europe/Moscow';
  const p = zonedParts(now.getTime(), tz);
  const [endH, endM] = hm(cal.workEnd, [18, 0]);
  const at = (day: { y: number; m: number; d: number }, h = endH, mi = endM) => new Date(zonedToUtc(day.y, day.m, day.d, h, mi, tz));
  const today = { y: p.y, m: p.m, d: p.d };
  const nowMin = p.hh * 60 + p.mm;
  // время, названное явно: «к 15:00», «до 12», «в 16 30»
  // #5244: «в 10 утра», «завтра в 10» в конце фразы и «в 10 по мск» — тоже время
  // #5416 п. 3: «до завтра 10:00», «завтра 10 утра», «в пятницу 15:30» — время после дня тоже время;
  // «после 19:00» — тоже
  const clock = /(?:^|\s)(?:к|до|в|на|после)\s+(\d{1,2})(?::|\s)(\d{2})(?:\s|$)/.exec(t)
    ?? /(?:завтра|сегодня|послезавтра|понедельник\S*|вторник\S*|сред\S|четверг\S*|пятниц\S|суббот\S|воскресень\S)\s+(?:в\s+|к\s+|до\s+)?(\d{1,2})(?:\s(\d{2})|\s+(?:час\S*|утра|дня|вечера))(?:\s|$)/.exec(t)
    ?? /(?:^|\s)(?:к|до|в)\s+(\d{1,2})\s+(?:час\S*|утра|дня|вечера)(?:\s|$)/.exec(t)
    ?? /(?:^|\s)(?:к|до|в)\s+(\d{1,2})(?:\s+по\s+(?:мск|москве|московскому))?\s*$/.exec(t);
  const named = (): [number, number] | null => {
    if (!clock) return null;
    let h = +clock[1]; const mi = clock[2] ? +clock[2] : 0;
    if (h > 23 || mi > 59) return null;
    if (/вечера|дня/.test(clock[0]) && h < 12) h += 12;
    return [h, mi];
  };
  const withTime = (day: { y: number; m: number; d: number }, phrase: string, uncertain = false, def?: [number, number]): Due => {
    const c = named() ?? def ?? [endH, endM];
    return { at: at(day, c[0], c[1]), phrase, uncertain };
  };

  let m: RegExpExecArray | null;
  // «в течение 10 рабочих дней», «за 5 рабочих дней», «через 3 рабочих дня»
  if ((m = /(?:в течение|за|через)\s+(\d{1,2})\s+рабоч\S+\s+дн\S*/.exec(t))) {
    return withTime(addWorkdays(p.y, p.m, p.d, +m[1], cal), m[0].trim());
  }
  // #5323: «щас скину», «сейчас сделаю» — через полчаса, а не к концу дня
  if (/(?:^|\s)(?:сейчас|прямо сейчас|щас|ща)(?:\s|$)/.test(t) && !/(?:^|\s)(?:сегодня|завтра|послезавтра|до конца дня|к концу дня)(?:\s|$)/.test(t) && !named()) {
    return { at: new Date(now.getTime() + 30 * 60_000), phrase: /прямо сейчас|сейчас|щас|ща/.exec(t)![0], uncertain: false };
  }
  // #5323: «в течение дня», «срочно» — сегодня
  if (/(?:^|\s)(?:до конца дня|к концу дня|в течение дня|сегодня|сейчас|прямо сейчас|щас|ща|срочно)(?:\s|$)/.test(t)) {
    const phrase = /до конца дня|к концу дня|в течение дня|срочно/.exec(t)?.[0] ?? 'сегодня';
    if (/(?:^|\s)утром(?:\s|$)/.test(t)) return withTime(today, phrase, false, [10, 0]);
    if (/после обеда/.test(t)) return withTime(today, phrase, false, [15, 0]);
    return withTime(today, phrase);
  }
  if (/после обеда/.test(t) && !/завтра|послезавтра/.test(t)) return withTime(today, 'после обеда', false, [15, 0]);
  if ((m = /(?:^|\s)(послезавтра|завтра)(?:\s+(утром|после обеда|вечером))?(?:\s|$)/.exec(t))) {
    const day = shift(p.y, p.m, p.d, m[1] === 'послезавтра' ? 2 : 1);
    // «завтра обсудим утром» — «утром» может стоять и не рядом с «завтра»
    const def: [number, number] | undefined = m[2] === 'утром' || /(?:^|\s)утром(?:\s|$)/.test(t) ? [10, 0] : m[2] === 'после обеда' ? [15, 0] : undefined;
    return withTime(day, m[0].trim(), false, def);
  }
  if (/(?:до|к) конц\S* недели|на этой неделе/.test(t)) {
    let add = (5 - p.weekday + 7) % 7;
    if (add === 0 && nowMin >= endH * 60 + endM) add = 7;
    if (p.weekday === 6 || p.weekday === 0) add = (5 - p.weekday + 7) % 7;
    return withTime(shift(p.y, p.m, p.d, add), /(?:до|к) конц\S* недели|на этой неделе/.exec(t)![0]);
  }
  if (/(?:на|в) следующ\S+ недел\S*|на неделе следующ/.test(t)) {
    const toMon = ((8 - p.weekday) % 7) || 7;
    return withTime(shift(p.y, p.m, p.d, toMon + 4), 'на следующей неделе', true);
  }
  // «через час», «через полчаса» — от сейчас
  // до перевода числительных: «час» там превращается в «1»
  if ((m = /через\s+(час|полчаса|полтора часа)(?:[\s.,!?]|$)/.exec(raw.toLowerCase()))) {
    const min = m[1] === 'полчаса' ? 30 : m[1] === 'полтора часа' ? 90 : 60;
    return { at: new Date(now.getTime() + min * 60_000), phrase: m[0].trim(), uncertain: false };
  }
  // #5323 (№28): «через 20 минут» — от сейчас; раньше число без «дней» считалось днями (срок через 20 дней)
  if ((m = /через\s+(\d{1,3}|пару|пять|десять)\s*мин\S*/.exec(t))) {
    const n = m[1] === 'пару' ? 2 : m[1] === 'пять' ? 5 : m[1] === 'десять' ? 10 : +m[1];
    if (n > 0 && n <= 600) return { at: new Date(now.getTime() + n * 60_000), phrase: m[0].trim(), uncertain: false };
  }
  if ((m = /через\s+(\d{1,2}|пару|неделю|месяц|день)\s*(дн\S*|недел\S*|час\S*)?/.exec(t)) && (m[2] || !/^\d/.test(m[1]))) {
    const nRaw = m[1];
    if (/час/.test(m[2] ?? '')) {
      const n = nRaw === 'пару' ? 2 : +nRaw || 1;
      return { at: new Date(now.getTime() + n * 3600_000), phrase: m[0].trim(), uncertain: false };
    }
    const n = nRaw === 'неделю' ? 7 : nRaw === 'месяц' ? 30 : nRaw === 'день' ? 1 : nRaw === 'пару' ? 2 : /недел/.test(m[2] ?? '') ? +nRaw * 7 : +nRaw;
    if (n > 0 && n < 400) return withTime(shift(p.y, p.m, p.d, n), m[0].trim());
  }
  // «к пятнице», «до среды», «в понедельник», «в пт»
  if ((m = /(?:^|\s)(?:к|до|в|во|на)\s+(понедельник\S*|вторник\S*|сред\S|четверг\S*|пятниц\S|суббот\S|воскресень\S|пн|вт|ср|чт|пт|сб|вс)(?:\s|$)/.exec(t))) {
    const wd = WD[m[1]];
    if (wd !== undefined) {
      let add = (wd - p.weekday + 7) % 7;
      const c = named() ?? [endH, endM];
      if (add === 0 && nowMin >= c[0] * 60 + c[1]) add = 7;
      return withTime(shift(p.y, p.m, p.d, add), m[0].trim());
    }
  }
  // «до 15 декабря», «к 3 января»
  if ((m = /(?:^|\s)(?:к|до|на)?\s*(\d{1,2})\s+([а-я]+)(?:\s+(\d{4}))?/.exec(t))) {
    const mi = MONTHS.findIndex((x) => m![2].startsWith(x) && (x !== 'ма' || /^ма[йяе]/.test(m![2])));
    const d = +m[1];
    if (mi >= 0 && d >= 1 && d <= 31) {
      let y = m[3] ? +m[3] : p.y;
      if (!m[3] && ymd(y, mi + 1, d) < ymd(p.y, p.m, p.d)) y += 1;
      return withTime({ y, m: mi + 1, d }, m[0].trim());
    }
  }
  // «к 15-му», «до 20 числа», «к 15-ому»
  if ((m = /(?:^|\s)(?:к|до)\s+(\d{1,2})(?:-?(?:му|ому|е|го|ое)|\s+числ\S*)(?:\s|$)/.exec(t))) {
    const d = +m[1];
    if (d >= 1 && d <= 31) {
      let y = p.y; let mo = p.m;
      if (d < p.d || (d === p.d && nowMin >= endH * 60 + endM)) { mo += 1; if (mo > 12) { mo = 1; y += 1; } }
      return withTime({ y, m: mo, d }, m[0].trim());
    }
  }
  // «утром» без дня: сегодня 10:00, если утро ещё не прошло, иначе завтра
  if (/(?:^|\s)утром(?:\s|$)/.test(t)) return withTime(nowMin < 10 * 60 ? today : shift(p.y, p.m, p.d, 1), 'утром', false, [10, 0]);
  // только время: «к 15:00» — сегодня (прошло — завтра)
  const c = named();
  if (c && /(?::|\s)\d{2}(?:\s|$)|час|утра|дня|вечера|\d\s*$|мск|москв/.test(clock![0])) {
    const day = c[0] * 60 + c[1] > nowMin ? today : shift(p.y, p.m, p.d, 1);
    return { at: at(day, c[0], c[1]), phrase: clock![0].trim(), uncertain: false };
  }
  return null;
}
