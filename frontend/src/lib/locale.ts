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
