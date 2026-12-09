/**
 * #5039 (ТЗ сайта, п. 9): партнёрский код и скидка 5 % клиенту партнёра.
 *
 * Код — латиница, цифры, «_» и «-», до 80 знаков (так его пишет сайт в cookie
 * qevo_partner). Источники по приоритету: поле «Промокод» → ?ref= в адресе регистрации →
 * cookie сайта; берётся первый непустой. Скидка — 5 % на подписку 12 месяцев с даты
 * первой оплаты пространства.
 */
export const PARTNER_DISCOUNT_PCT = 5;
export const PARTNER_DISCOUNT_MONTHS = 12;
/**
 * #5201 (решение владельца 09.12): ступеней нет — партнёру 20 % с оплат приведённых компаний
 * в течение года; 30 % — только блогеру или каналу, который бесплатно размещает рекламу QEVO
 * (решается договором, не кодом). Прежней ступени «25 % с 10-й компании» больше нет.
 */
export const PARTNER_RATE_PCT = 20;
export const PARTNER_RATE_BLOGGER_PCT = 30;

export function partnerCodeOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return /^[A-Za-z0-9_-]{1,80}$/.test(s) ? s : null;
}

/** Первый непустой и правильный по виду код: поле → ?ref= → cookie. */
export function pickPartnerCode(field?: unknown, urlRef?: unknown, cookie?: unknown): string | null {
  for (const v of [field, urlRef, cookie]) {
    const c = partnerCodeOf(v);
    if (c) return c;
  }
  return null;
}

/** Действует ли скидка на оплату `now`: код есть, и с первой оплаты не прошло 12 месяцев. */
export function discountActive(signupRef: string | null | undefined, firstPaidAt: Date | null | undefined, now = new Date()): boolean {
  if (!signupRef) return false;
  if (!firstPaidAt) return true; // эта оплата и будет первой
  const until = new Date(firstPaidAt.getTime());
  until.setMonth(until.getMonth() + PARTNER_DISCOUNT_MONTHS);
  return now.getTime() < until.getTime();
}

/** До какого дня действует скидка (null — ещё не платили: 12 месяцев начнутся с первой оплаты). */
export function discountUntil(firstPaidAt: Date | null | undefined): Date | null {
  if (!firstPaidAt) return null;
  const until = new Date(firstPaidAt.getTime());
  until.setMonth(until.getMonth() + PARTNER_DISCOUNT_MONTHS);
  return until;
}

/** Сумма со скидкой, в рублях с копейками строкой — как её ждёт ЮKassa. */
export function applyDiscount(price: string | number): { before: string; discount: string; total: string } {
  const before = Math.round(Number(price) * 100);
  const discount = Math.round(before * PARTNER_DISCOUNT_PCT / 100);
  const fmt = (k: number) => (k / 100).toFixed(2);
  return { before: fmt(before), discount: fmt(discount), total: fmt(before - discount) };
}
