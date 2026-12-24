import { usdPrices } from './qa-base';

describe('#5526: справка web.qevo.app без рублей и ЮKassa', () => {
  it.each([
    ['QEVO: from 399 ₽ per user per month (399 ₽ billed annually, 449 ₽ monthly).', 'QEVO: from $5 per user per month ($5 billed annually, $6 monthly).'],
    ['449 ₽ per month per user or 4,788 ₽ per year', '$6 per month per user or $60 per year'],
    ['₽399 per user, ₽449 monthly', '$5 per user, $6 monthly'],
  ])('%s', (a, b) => expect(usdPrices(a)).toBe(b));
  it('ЮKassa', () => {
    const t = usdPrices('The owner pays. The YooKassa page will open, payment is in rubles. Auto-renewal is optional.');
    expect(t).not.toMatch(/YooKassa|ruble/i);
    expect(t).toContain('The owner pays.');
    expect(t).toContain('Auto-renewal is optional.');
  });
});
