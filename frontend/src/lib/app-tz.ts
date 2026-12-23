/**
 * #5419: всё время в приложении — по часовому поясу профиля, а не часам устройства
 * (решение владельца 20.12). Часы устройства только подставляют пояс при регистрации и
 * служат подсказкой (TzMismatchPrompt).
 *
 * Как: после входа пояс профиля становится поясом по умолчанию для всех подписей даты и
 * времени — toLocaleString / toLocaleDateString / toLocaleTimeString и Intl.DateTimeFormat
 * без явного timeZone. Явно названный пояс (встреча «по Киеву», расписание) не трогаем.
 *
 * Календарный день («18 декабря» в шапке дня, дата без времени из базы) — не момент времени:
 * его строят полуночью или полуднем по часам устройства, и в другом поясе он съехал бы на
 * день. Поэтому подписи только с датой для такой полуночи/полудня остаются как есть.
 *
 * Пояс меняется в профиле — setAppTimeZone(новый) и событие 'qevo:tz': приложение
 * перерисовывается сразу, без перезахода. Старый пояс нигде не кэшируется.
 */
import { IS_EN } from './locale';

const OrigDTF = Intl.DateTimeFormat;
const orig = {
  str: Date.prototype.toLocaleString,
  date: Date.prototype.toLocaleDateString,
  time: Date.prototype.toLocaleTimeString,
};

let APP_TZ: string | null = null;
let patched = false;

/** Пояс устройства — всегда настоящий, даже после подмены по умолчанию. */
export function deviceTimeZone(): string {
  try { return new OrigDTF().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

/** Пояс, в котором приложение показывает время: профиля, а до входа — устройства. */
export function appTimeZone(): string { return APP_TZ ?? deviceTimeZone(); }

const valid = (tz: string) => { try { new OrigDTF('en-US', { timeZone: tz }); return true; } catch { return false; } };

/** Полночь или полдень по часам устройства без секунд — так в коде строят «день», а не момент. */
const isCalendarDay = (d: unknown) => d instanceof Date && !Number.isNaN(d.getTime())
  && (d.getHours() === 0 || d.getHours() === 12) && d.getMinutes() === 0 && d.getSeconds() === 0 && d.getMilliseconds() === 0;

const hasTime = (o?: Intl.DateTimeFormatOptions) => !!o && !!(o.hour || o.minute || o.second || o.timeStyle || o.dayPeriod);
const hasAny = (o?: Intl.DateTimeFormatOptions) => !!o && !!(o.year || o.month || o.day || o.weekday || o.era || o.dateStyle || hasTime(o));

type Kind = 'str' | 'date' | 'time' | 'dtf';
type Loc = string | string[] | undefined;

/**
 * #5417 п. 2–3: в EN одни форматы для людей — «Dec 22», с годом «Dec 18, 2026», часы без
 * ведущего нуля «1:27 PM» (а не «12/22», «12/18/2026», «01:27 PM»). Касается только подписей
 * интерфейса (локаль en-US или не задана): разбор на части задаёт hour12: false / hourCycle
 * или другую локаль (en-CA, en-GB) — его не трогаем.
 */
function norm(o: Intl.DateTimeFormatOptions | undefined, kind: Kind, loc: Loc): Intl.DateTimeFormatOptions | undefined {
  if (!IS_EN) return o;
  const l = Array.isArray(loc) ? loc[0] : loc;
  if (l && !/^en(-US)?$/i.test(l)) return o;
  if (o && (o.hour12 === false || o.hourCycle || o.timeZoneName)) return o;
  let r: Intl.DateTimeFormatOptions = { ...(o ?? {}) };
  if (!hasAny(o)) {
    if (kind === 'date') r = { ...r, month: 'short', day: 'numeric', year: 'numeric' };
    else if (kind === 'str') r = { ...r, month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' };
    else return o;
  }
  if (r.day && (r.month === '2-digit' || r.month === 'numeric')) r.month = 'short';
  if (r.year === '2-digit') r.year = 'numeric';
  if (r.hour === '2-digit') r.hour = 'numeric';
  return r;
}

function withTz(o: Intl.DateTimeFormatOptions | undefined, kind: Kind, loc: Loc): Intl.DateTimeFormatOptions | undefined {
  o = norm(o, kind, loc);
  if (!APP_TZ || (o && o.timeZone)) return o;
  return { ...(o ?? {}), timeZone: APP_TZ };
}

function patch() {
  if (patched) return;
  patched = true;
  Date.prototype.toLocaleString = function (this: Date, loc?: Loc, o?: Intl.DateTimeFormatOptions) {
    // только дата у календарного дня — как раньше; иначе момент времени — в поясе профиля
    const dateOnly = hasAny(o) && !hasTime(o);
    return orig.str.call(this, loc, dateOnly && isCalendarDay(this) ? norm(o, 'str', loc) : withTz(o, 'str', loc));
  } as typeof Date.prototype.toLocaleString;
  Date.prototype.toLocaleDateString = function (this: Date, loc?: Loc, o?: Intl.DateTimeFormatOptions) {
    return orig.date.call(this, loc, hasTime(o) || !isCalendarDay(this) ? withTz(o, 'date', loc) : norm(o, 'date', loc));
  } as typeof Date.prototype.toLocaleDateString;
  Date.prototype.toLocaleTimeString = function (this: Date, loc?: Loc, o?: Intl.DateTimeFormatOptions) {
    return orig.time.call(this, loc, withTz(o, 'time', loc));
  } as typeof Date.prototype.toLocaleTimeString;

  // Intl.DateTimeFormat(...).format(d): пояс по умолчанию — профиля. Только дата у календарного
  // дня — пояс устройства, поэтому format() решает по самой дате.
  const Patched = function (this: unknown, loc?: Loc, o?: Intl.DateTimeFormatOptions) {
    if (!APP_TZ || (o && o.timeZone)) return new OrigDTF(loc, norm(o, 'dtf', loc));
    const inTz = new OrigDTF(loc, withTz(o, 'dtf', loc));
    if (hasTime(o)) return inTz;
    const local = new OrigDTF(loc, norm(o, 'dtf', loc));
    const pick = (d?: Date | number) => (d === undefined || !isCalendarDay(new Date(d)) ? inTz : local);
    return new Proxy(inTz, {
      get(target, prop) {
        if (prop === 'format') return (d?: Date | number) => pick(d).format(d);
        if (prop === 'formatToParts') return (d?: Date | number) => pick(d).formatToParts(d);
        const v = Reflect.get(target, prop, target);
        return typeof v === 'function' ? v.bind(target) : v;
      },
    });
  } as unknown as typeof Intl.DateTimeFormat;
  Object.setPrototypeOf(Patched, OrigDTF);
  (Patched as unknown as { prototype: unknown }).prototype = OrigDTF.prototype;
  Intl.DateTimeFormat = Patched;
}

/** Поставить пояс профиля (после входа и после смены в профиле). null — снова часы устройства. */
export function setAppTimeZone(tz: string | null | undefined): void {
  const next = tz && valid(tz) ? tz : null;
  if (next === APP_TZ) return;
  APP_TZ = next;
  if (next) patch();
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('qevo:tz', { detail: next }));
}

/**
 * Части даты «как на часах» в поясе приложения: для сеток и «сегодня» (getHours() у Date —
 * всегда часы устройства). { y, m (1–12), d, h, min, dow (1 = пн … 7 = вс) }.
 */
const partsFmt = new Map<string, Intl.DateTimeFormat>();
export function zonedParts(d: Date | number, tz = appTimeZone()) {
  // форматтер на пояс — один: создавать его на каждую карточку доски дорого
  let fmt = partsFmt.get(tz);
  if (!fmt) { fmt = new OrigDTF('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }); partsFmt.set(tz, fmt); }
  const p = Object.fromEntries(fmt.formatToParts(new Date(d)).map((x) => [x.type, x.value]));
  const dows: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute), dow: dows[p.weekday as string] ?? 1 };
}

/**
 * #5488: «настенные часы» пояса профиля — Date, у которой getHours()/getDate()/toDateString() и
 * setHours() дают время профиля, а не устройства. Только для счёта дней и часов: печатать её через
 * toLocale… нельзя (пояс применится второй раз), а чтобы получить настоящий момент — fromWall().
 */
export function wall(d: Date | number | string = new Date()): Date {
  const src = new Date(d);
  if (!APP_TZ || Number.isNaN(src.getTime())) return src;
  const p = zonedParts(src);
  return new Date(p.y, p.m - 1, p.d, p.h, p.min, src.getSeconds(), src.getMilliseconds());
}

/** Обратно: настенное время профиля → настоящий момент. */
export function fromWall(w: Date): Date {
  if (!APP_TZ || Number.isNaN(w.getTime())) return new Date(w);
  return new Date(zonedToMs(w.getFullYear(), w.getMonth() + 1, w.getDate(), w.getHours(), w.getMinutes()) + w.getSeconds() * 1000 + w.getMilliseconds());
}

/** Один и тот же день в поясе профиля. */
export function sameAppDay(a: Date | number | string, b: Date | number | string = new Date()): boolean {
  return wall(a).toDateString() === wall(b).toDateString();
}

/** «Сегодня» в поясе приложения строкой YYYY-MM-DD. */
export function appToday(now = new Date()): string {
  const p = zonedParts(now);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** Местные дата и время в поясе приложения → настоящий момент (мс). Месяц 1–12; день может «переливаться». */
export function zonedToMs(y: number, m: number, d: number, h = 0, min = 0, tz = appTimeZone()): number {
  const guess = Date.UTC(y, m - 1, d, h, min);
  let ms = guess;
  for (let i = 0; i < 3; i++) {
    const p = zonedParts(ms, tz);
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.min);
    const diff = shown - guess;
    if (!diff) break;
    ms -= diff;
  }
  return ms;
}

/** «YYYY-MM-DDTHH:MM» для поля datetime-local — в поясе приложения. */
export function toZonedInput(d: Date | number): string {
  const p = zonedParts(d); const z = (n: number) => String(n).padStart(2, '0');
  return `${p.y}-${z(p.m)}-${z(p.d)}T${z(p.h)}:${z(p.min)}`;
}

/** Значение поля datetime-local («YYYY-MM-DDTHH:MM») — момент в поясе приложения. */
export function fromZonedInput(v: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(v);
  if (!m) return new Date(v);
  return new Date(zonedToMs(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0)));
}
