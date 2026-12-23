/**
 * Дата и время для людей в ответах сервера и бота (#5398 п. 1, #5413 п. 1, #5417 п. 1, #5419):
 * всегда в поясе человека (профиля), не сервера. В EN (APP_LOCALE=en) — «Dec 18, 1:46 PM»,
 * с годом, если он не текущий: «Dec 18, 2027, 1:46 PM». В RU — «18.12, 13:46», как было в отчётах.
 * Конец дня без времени (23:59) и полночь — только дата.
 */
export const serverIsEn = (): boolean => process.env.APP_LOCALE === 'en';

/** Часы и дата «как на часах» в поясе. */
export function whenParts(d: Date, tz: string) { return parts(d, tz); }

/** День, часы и день недели (1 = пн) «сейчас» в поясе: расписания идут по нему, а не по Москве (#5517 п. 2). */
export function nowIn(tz: string | null | undefined, at = new Date()): { day: string; hm: string; dow: number } {
  let p: ReturnType<typeof parts>;
  try { p = parts(at, tz || 'Europe/Moscow'); } catch { p = parts(at, 'Europe/Moscow'); }
  const two = (n: number) => String(n).padStart(2, '0');
  const day = `${p.y}-${two(p.m)}-${two(p.d)}`;
  return { day, hm: `${two(p.h)}:${two(p.min)}`, dow: ((new Date(`${day}T12:00:00Z`).getUTCDay() + 6) % 7) + 1 };
}

/** Ночь у человека: его тихие часы, а если не заданы — с 20:00 до 08:00. Напоминания ждут утра (#5517 п. 2). */
export function isNight(hm: string, from?: string | null, to?: string | null): boolean {
  const own = !!from && !!to && from !== to;
  const a = own ? from!.slice(0, 5) : '20:00';
  const b = own ? to!.slice(0, 5) : '08:00';
  return a < b ? hm >= a && hm < b : hm >= a || hm < b;
}

function parts(d: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    .formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), min: Number(p.minute) };
}

const MON_EN = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function clockHuman(h: number, m: number, en = serverIsEn()): string {
  if (!en) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  return `${h % 12 === 0 ? 12 : h % 12}:${String(m).padStart(2, '0')} ${h >= 12 ? 'PM' : 'AM'}`;
}

export function dateHuman(v: Date | string | null | undefined, tz: string, opts: { now?: Date; en?: boolean } = {}): string | null {
  if (!v) return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  const en = opts.en ?? serverIsEn();
  const p = parts(d, tz);
  const year = p.y !== parts(opts.now ?? new Date(), tz).y;
  return en ? `${MON_EN[p.m - 1]} ${p.d}${year ? `, ${p.y}` : ''}` : `${String(p.d).padStart(2, '0')}.${String(p.m).padStart(2, '0')}${year ? `.${p.y}` : ''}`;
}

export function whenHuman(v: Date | string | null | undefined, tz: string, opts: { now?: Date; en?: boolean; time?: boolean } = {}): string | null {
  const day = dateHuman(v, tz, opts);
  if (!day) return null;
  const p = parts(new Date(v!), tz);
  const noTime = opts.time === false || (p.h === 0 && p.min === 0) || (p.h === 23 && p.min === 59);
  return noTime ? day : `${day}, ${clockHuman(p.h, p.min, opts.en ?? serverIsEn())}`;
}
