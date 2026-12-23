/**
 * #5190: русская это сборка или зарубежная (web.qevo.app). Английская сборка меняет
 * <html lang> при сборке (Dockerfile, LOCALE) — по нему и судим.
 * Галочки согласий (152-ФЗ) нужны только в РФ; за рубежом согласие — строкой под кнопкой.
 */
export const isRuBuild = (): boolean => (typeof document === 'undefined' ? 'ru' : document.documentElement?.lang || 'ru').slice(0, 2) === 'ru';

/** Документы зарубежной версии — на сайте qevo.app. */
export const EN_LEGAL = 'https://qevo.app/legal';
/** #5259 п. 8: английские документы вместо российских (152-ФЗ) — privacy и terms на qevo.app. */
export const enLegalUrl = (kind: string) => `${EN_LEGAL}/${kind === 'privacy' ? 'privacy' : 'terms'}/`;
/**
 * #5259 п. 3: часы одним форматом — в РФ «09:00», за рубежом «9:00 AM». Для подписей, не для значений полей.
 * Принимает часы и минуты или строку «HH:MM».
 */
export function clock(h: number | string, m = 0): string {
  if (typeof h === 'string') { const [a, b] = h.split(':').map(Number); return Number.isNaN(a) ? h : clock(a, b || 0); }
  if (isRuBuild()) return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  const ap = h >= 12 && h < 24 ? 'PM' : 'AM';
  const hh = h % 12 === 0 ? 12 : h % 12;
  return `${hh}:${String(m).padStart(2, '0')} ${ap}`;
}
/** #5259 п. 3: валюта по умолчанию — рубль в РФ, доллар за рубежом. */
export const defaultCurrency = (): string => (isRuBuild() ? 'RUB' : 'USD');
/**
 * #5397: короткое имя пояса для подписей. В РФ «МСК» для Москвы, иначе город; за рубежом —
 * «EST», «PST», «GMT+3» (как пишет браузер для en-US), без «MSK».
 */
export function tzShort(tz: string): string {
  if (isRuBuild()) return tz === 'Europe/Moscow' ? 'МСК' : tz.split('/').pop()!.replace(/_/g, ' ');
  try {
    const p = new Intl.DateTimeFormat('en-US', { timeZone: tz, timeZoneName: 'short' }).formatToParts(new Date());
    return p.find((x) => x.type === 'timeZoneName')?.value || tz;
  } catch { return tz; }
}
/** #5425 п. 9: сенсорный экран (телефон, планшет) — подсказки без мыши и клавиш. */
export const isTouch = (): boolean => typeof window !== 'undefined' && !!window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
