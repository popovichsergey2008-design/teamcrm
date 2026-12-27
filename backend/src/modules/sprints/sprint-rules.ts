/**
 * Правила спринтов (#5079): чистые функции без базы — даты, имя, загрузка людей, график
 * «Осталось задач по дням», темп и velocity, совет по объёму. Всё считается в днях
 * календаря пространства (строки YYYY-MM-DD), без часовых поясов внутри.
 */

export type Day = string; // YYYY-MM-DD

const toDate = (d: Day) => new Date(`${d}T12:00:00Z`);
const fmt = (d: Date): Day => d.toISOString().slice(0, 10);
export const addDays = (d: Day, n: number): Day => { const x = toDate(d); x.setUTCDate(x.getUTCDate() + n); return fmt(x); };
/** 1 = пн … 7 = вс */
export const dow = (d: Day): number => ((toDate(d).getUTCDay() + 6) % 7) + 1;
export const daysBetween = (a: Day, b: Day): number => Math.round((toDate(b).getTime() - toDate(a).getTime()) / 86_400_000);

/** Номер недели по ISO 8601 — «Спринт 48». */
export function isoWeek(d: Day): number {
  const x = toDate(d);
  const day = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(x.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((x.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
}

const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MON_RU = ['янв.', 'февр.', 'мар.', 'апр.', 'мая', 'июн.', 'июл.', 'авг.', 'сент.', 'окт.', 'нояб.', 'дек.'];
/** «Dec 17–23», «Dec 29 – Jan 4» в EN; «17–23 дек.», «29 дек. – 4 янв.» в RU. */
export function rangeLabel(a: Day, b: Day, isEn = process.env.APP_LOCALE === 'en'): string {
  const [, ma, da] = a.split('-').map(Number);
  const [, mb, db] = b.split('-').map(Number);
  if (isEn) return ma === mb ? `${MON_EN[ma - 1]} ${da}–${db}` : `${MON_EN[ma - 1]} ${da} – ${MON_EN[mb - 1]} ${db}`;
  return ma === mb ? `${da}–${db} ${MON_RU[mb - 1]}` : `${da} ${MON_RU[ma - 1]} – ${db} ${MON_RU[mb - 1]}`;
}

const WEEK_RE = /\{(?:номер недели|week number|week|неделя)\}/gi;
const SEQ_RE = /\{(?:n|number|порядковый номер|№)\}/gi;
const DATES_RE = /\{(?:dates|даты)\}/gi;
const ANY_RE = /\{(?:номер недели|week number|week|неделя|номер|n|number|порядковый номер|№|dates|даты)\}/i;

/**
 * Имя по шаблону: «Спринт {номер недели}» → «Спринт 48»; #5398 п. 5: «Sprint {n} — {dates}» →
 * «Sprint 2 — Dec 24–30» ({n} — порядковый номер спринта в пространстве, {dates} — даты).
 * Шаблон без подстановок (имя одного спринта, вписанное целиком) не даёт следующим одинаковых
 * имён: к нему добавляется порядковый номер.
 */
export function sprintName(template: string, start: Day, opts: { seq?: number; ends?: Day } = {}): string {
  const n = String(isoWeek(start));
  const seq = String(opts.seq ?? n);
  let t = (template || 'Спринт {номер недели}').trim();
  if (!ANY_RE.test(t)) t = `${t.replace(/\s*#\d+$/, '')} #{n}`;
  t = t.replace(WEEK_RE, n).replace(/\{номер\}/gi, n).replace(SEQ_RE, seq)
    .replace(DATES_RE, opts.ends ? rangeLabel(start, opts.ends) : start);
  return t.trim().slice(0, 120) || `Спринт ${n}`;
}

/**
 * Даты следующего спринта: ближайший день старта не раньше `from`; конец — пятница рабочей
 * недели при старте в понедельник (пн 23 — пт 27; две недели — пн 23 — пт 4), иначе
 * день перед следующим стартом.
 */
export function sprintRange(opts: { from: Day; startDow: number; weeks: 1 | 2 }): { starts: Day; ends: Day } {
  let starts = opts.from;
  while (dow(starts) !== opts.startDow) starts = addDays(starts, 1);
  const span = opts.weeks * 7;
  const ends = opts.startDow === 1 ? addDays(starts, span - 3) : addDays(starts, span - 1);
  return { starts, ends };
}

/** Спринт не налезает на соседние: начало — после конца предыдущего. */
export function overlaps(a: { starts: Day; ends: Day }, b: { starts: Day; ends: Day }): boolean {
  return a.starts <= b.ends && b.starts <= a.ends;
}

/** «осталось 2 дня» — до конца включительно, по сегодняшнему дню. */
export function daysLeft(ends: Day, today: Day): number {
  return Math.max(0, daysBetween(today, ends) + 1);
}

export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}

export type LoadTone = 'ok' | 'full' | 'over';
/** Полоса загрузки (п. 2.1): зелёный — есть запас, жёлтый — ровно темп, красный — перегруз. */
export function loadTone(planned: number, tempo: number): { tone: LoadTone; over: number } {
  const t = Math.max(1, tempo);
  if (planned > t) return { tone: 'over', over: planned - t };
  if (planned === t) return { tone: 'full', over: 0 };
  return { tone: 'ok', over: 0 };
}

/** Темп за 4 недели: закрыто за 28 дней / 4, не меньше 1 (новичку не ставим ноль). */
export function tempoFromClosed(closed28: number): number {
  return Math.max(1, Math.round(closed28 / 4));
}

/**
 * График «Осталось задач по дням» (п. 5). Идеальная линия — от запланированного к нулю по
 * рабочим дням спринта; факт — сколько задач спринта не сделано к концу дня (с учётом
 * добавленных и убранных в ходе спринта). Будущие дни факта — null.
 */
export function burndown(input: {
  days: Day[]; today: Day;
  /** задачи спринта: когда попала, когда ушла, когда сделана (null — нет) */
  tasks: { addedOn: Day | null; removedOn: Day | null; doneOn: Day | null; points?: number | null }[];
  planned: number;
  byPoints?: boolean;
}): { day: Day; ideal: number; fact: number | null }[] {
  const n = input.days.length;
  const w = (t: { points?: number | null }) => (input.byPoints ? Math.max(0, Number(t.points ?? 0)) : 1);
  return input.days.map((day, i) => {
    const ideal = n > 1 ? Math.round((input.planned * (1 - i / (n - 1))) * 10) / 10 : 0;
    if (day > input.today) return { day, ideal, fact: null };
    let fact = 0;
    for (const t of input.tasks) {
      const inSprint = (!t.addedOn || t.addedOn <= day) && (!t.removedOn || t.removedOn > day);
      const done = t.doneOn !== null && t.doneOn <= day;
      if (inSprint && !done) fact += w(t);
    }
    return { day, ideal, fact };
  });
}

/** Рабочие дни спринта (пн–пт), а если спринт целиком в выходных — все дни. */
export function sprintDays(starts: Day, ends: Day): Day[] {
  const out: Day[] = [];
  for (let d = starts; d <= ends; d = addDays(d, 1)) if (dow(d) <= 5) out.push(d);
  if (!out.length) for (let d = starts; d <= ends; d = addDays(d, 1)) out.push(d);
  return out;
}

/** Прогноз к концу по текущему темпу: сколько задач останется (для подсказки под графиком). */
export function forecastLeft(points: { fact: number | null }[]): number | null {
  const facts = points.map((p) => p.fact).filter((x): x is number => x !== null);
  if (facts.length < 2) return null;
  const perDay = (facts[0] - facts[facts.length - 1]) / (facts.length - 1);
  const daysAhead = points.length - facts.length;
  return Math.max(0, Math.round(facts[facts.length - 1] - perDay * daysAhead));
}

/** Средний темп/velocity по последним `n` завершённым спринтам (сделано). */
export function average(values: number[], n = 5): number | null {
  const v = values.slice(-n);
  if (!v.length) return null;
  return Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10;
}

/** Совет по объёму: «команда стабильно закрывает 11-13 задач. Планируйте на 12-13». */
export function sizeAdvice(done: number[], unit: 'задач' | 'очков' = 'задач'): string | null {
  const v = done.slice(-5);
  if (v.length < 2) return null;
  const min = Math.min(...v); const max = Math.max(...v);
  // #5267 п. 2: «стабильно закрывает 0, планируйте на 0» — бессмыслица; при нуле — честно, что данных мало
  if (max === 0) return unit === 'очков'
    ? 'Данных пока мало: закройте хотя бы одну задачу с оценкой — по ней QEVO подскажет объём спринта.'
    : 'Данных пока мало: закройте хотя бы одну задачу спринта — по ним QEVO подскажет объём следующего.';
  const avg = v.reduce((a, b) => a + b, 0) / v.length;
  const lo = Math.round(avg); const hi = Math.max(lo, Math.ceil((avg + max) / 2));
  return `Команда стабильно закрывает ${min === max ? min : `${min}-${max}`} ${unit}. Планируйте следующий спринт на ${lo === hi ? lo : `${lo}-${hi}`} ${unit}.`;
}

/** Метка готовности задачи к спринту в режиме Scrum (п. 12.2). */
export function readiness(t: { description?: string | null; points?: number | null }, estimate: 'points' | 'hours' | 'none'):
  'ready' | 'need_estimate' | 'need_description' {
  if (estimate !== 'none' && (t.points == null || t.points <= 0)) return 'need_estimate';
  if (!t.description || t.description.trim().length < 10) return 'need_description';
  return 'ready';
}

/** Значимые слова вывода: без «в следующем спринте», «в спринте 52», «Ретро …:» и окончаний. */
function conclusionWords(text: string): Set<string> {
  const words = text.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\d]+/gu) ?? [];
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (/^(спринт|следующ|текущ|sprint|next|current)/.test(w)) { if (/^\d+$/.test(words[i + 1] ?? '')) i++; continue; }
    if (w.length < 3 && !/^\d+$/.test(w)) continue;
    if (/^(the|and|для|что|это|как|при|или|его|все)$/.test(w)) continue;
    out.add(w.slice(0, 5));
  }
  return out;
}

/** #5660 п. 1: один и тот же вывод другими словами — «в следующем спринте проверить…» и «в спринте 52 проверить…». */
export function sameConclusion(a: string, b: string): boolean {
  const x = conclusionWords(a); const y = conclusionWords(b);
  if (!x.size || !y.size) return a.trim() === b.trim();
  const common = [...x].filter((w) => y.has(w)).length;
  return common / (x.size + y.size - common) >= 0.7;
}

/** Первый спринт — с этой недели; она уже прошла (включают в выходные) — со следующей (#5660 п. 5). */
export function firstSprint(today: Day, startDow: number, weeks: 1 | 2): { starts: Day; ends: Day } {
  const from = addDays(today, -((dow(today) - startDow + 7) % 7));
  const now = sprintRange({ from, startDow, weeks });
  return now.ends >= today ? now : sprintRange({ from: addDays(now.ends, 1), startDow, weeks });
}
