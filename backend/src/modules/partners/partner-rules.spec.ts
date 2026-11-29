import { applyDiscount, discountActive, discountUntil, partnerCodeOf, pickPartnerCode } from './partner-rules';

describe('#5039: партнёрский код и скидка 5 %', () => {
  it('ручной промокод важнее кода из ссылки и cookie; пустые и кривые пропускаем', () => {
    expect(pickPartnerCode('QEVO-TEST-B', 'QEVO-TEST-A', 'COOKIE')).toBe('QEVO-TEST-B');
    expect(pickPartnerCode('  ', 'QEVO-TEST-A', 'COOKIE')).toBe('QEVO-TEST-A');
    expect(pickPartnerCode('', '', 'COOKIE_1')).toBe('COOKIE_1');
    expect(pickPartnerCode('плохой код', undefined, 'ok-2')).toBe('ok-2');
    expect(pickPartnerCode()).toBeNull();
  });

  it('вид кода: латиница, цифры, _ и -, до 80', () => {
    expect(partnerCodeOf('a'.repeat(80))).toBe('a'.repeat(80));
    expect(partnerCodeOf('a'.repeat(81))).toBeNull();
    expect(partnerCodeOf('код')).toBeNull();
  });

  it('скидка: 12 месяцев с первой оплаты; без кода — нет', () => {
    const first = new Date('2026-01-15T10:00:00Z');
    expect(discountActive('P1', null)).toBe(true);
    expect(discountActive('P1', first, new Date('2026-12-31T00:00:00Z'))).toBe(true);
    expect(discountActive('P1', first, new Date('2027-01-16T00:00:00Z'))).toBe(false);
    expect(discountActive(null, null)).toBe(false);
    expect(discountUntil(first)?.toISOString()).toBe('2027-01-15T10:00:00.000Z');
  });

  it('суммы в копейках: до скидки, скидка, к оплате', () => {
    expect(applyDiscount('1990.00')).toEqual({ before: '1990.00', discount: '99.50', total: '1890.50' });
    expect(applyDiscount(333)).toEqual({ before: '333.00', discount: '16.65', total: '316.35' });
  });
});
