/**
 * Язык сборки (#5340, #5343, #5347, #5348).
 *
 * Русская сборка — app.qevo.one, английская — web.qevo.app. Перевод делает сборка EN
 * (scripts/i18n.cjs): подставляет английские строки и меняет литерал 'ru-RU' на 'en-US'.
 * По этому литералу код и узнаёт, что он английский: форматы дат, 12 часов, деньги,
 * английское число, и где русский текст одним словарём не переводится (одно русское слово
 * в разных местах значит разное) — en('Тема', 'Theme').
 */
import { isRuBuild } from './region';
export const UI_LOCALE: string = 'ru-RU';
/** То же, что !isRuBuild() из ./region (#5190): сборка EN меняет <html lang>. */
export const IS_EN = !isRuBuild();

/** Час дня: «23:00», в английской версии — «11:00 PM» (#5517 п. 7). */
export function hourLabel(h: number): string {
  return IS_EN ? `${h % 12 || 12}:00 ${h >= 12 ? 'PM' : 'AM'}` : `${String(h).padStart(2, '0')}:00`;
}

/** Время «10:00» из базы — в английской версии «10:00 AM» (#5271 п. 3). */
export function clockLabel(hm: string): string {
  const [h, m] = hm.split(':');
  return IS_EN ? `${Number(h) % 12 || 12}:${m} ${Number(h) >= 12 ? 'PM' : 'AM'}` : hm;
}

/** Дни недели в порядке страны: список с понедельника, в английской версии первым — воскресенье (#5517 п. 8). */
export function weekOrder<T>(fromMonday: T[]): T[] {
  return IS_EN ? [fromMonday[6], ...fromMonday.slice(0, 6)] : fromMonday;
}

/** Русский текст в RU-сборке, английский — в EN (английская строка сборкой не трогается). */
export function en<T>(ru: T, english: T): T { return IS_EN ? english : ru; }

/**
 * Число и слово. В RU — русские формы (1 задача, 2 задачи, 5 задач), в EN — английские:
 * 1 → единственное, остальное — множественное (переведённое «few» вроде «member's» не берём).
 */
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n);
  if (IS_EN) {
    if (a === 1) return one === many ? singular(one) : one;
    return many;
  }
  const d = a % 10, h = a % 100;
  return d === 1 && h !== 11 ? one : d >= 2 && d <= 4 && (h < 12 || h > 14) ? few : many;
}

/** «раз» → «times» и для одного: английское единственное из множественного. */
function singular(w: string): string {
  if (/^times$/i.test(w)) return w.replace(/s$/i, '');
  if (/(ss|sh|ch|x)es$/i.test(w)) return w.slice(0, -2);
  if (/[^aeiou]ies$/i.test(w)) return `${w.slice(0, -3)}y`;
  if (/[^s]s$/i.test(w)) return w.slice(0, -1);
  return w;
}

/** Деньги: «$12,000» в EN, «12 000 ₽» в RU. */
export function money(n: number, currency = IS_EN ? 'USD' : 'RUB'): string {
  return new Intl.NumberFormat(UI_LOCALE, { style: 'currency', currency, maximumFractionDigits: n % 1 ? 2 : 0 }).format(n);
}

/** Короткая дата и время для людей: «Dec 18, 2026, 11:00 AM» в EN, «18.12.26, 11:00» в RU. */
export function dateTimeShort(d: Date): string {
  return IS_EN
    ? d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })
    : `${d.toLocaleDateString(UI_LOCALE, { day: '2-digit', month: '2-digit', year: '2-digit' })}, ${d.toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' })}`;
}

/** #5413 п. 1: «10 шт.» в RU, «1 item» / «10 items» в EN. */
export function pcs(n: number): string {
  return IS_EN ? `${n} ${n === 1 ? 'item' : 'items'}` : `${n} шт.`;
}

/**
 * #5413, #5417: дата и время одним форматом — «Dec 18, 1:46 PM» в EN (с годом, если не текущий:
 * «Dec 18, 2027, 1:46 PM»), «18 дек., 13:46» в RU. Пояс — профиля (#5419, lib/app-tz).
 */
export function whenShort(v: Date | string | number, withTime = true): string {
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return '';
  const year = d.toLocaleDateString('en-US', { year: 'numeric' }) !== new Date().toLocaleDateString('en-US', { year: 'numeric' });
  const date = IS_EN
    ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(year ? { year: 'numeric' } : {}) })
    : d.toLocaleDateString(UI_LOCALE, { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}) });
  if (!withTime) return date;
  const time = IS_EN ? d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : d.toLocaleTimeString(UI_LOCALE, { hour: '2-digit', minute: '2-digit' });
  return `${date}, ${time}`;
}
