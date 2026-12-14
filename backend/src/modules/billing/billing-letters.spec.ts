import { teamBonusLetter } from './billing-letters';

describe('teamBonusLetter (#5195)', () => {
  const until = new Date('2027-01-27T12:00:00Z');
  const before = new Date('2026-12-27T12:00:00Z');
  it('пробный период — «QEVO бесплатно до …»', () => {
    const l = teamBonusLetter(until, before, 'https://app.qevo.one/settings/billing');
    expect(l.subject).toBe('+1 месяц начислен');
    expect(l.text).toContain('QEVO бесплатно до 27 января (было до 27 декабря)');
  });
  it('оплаченный срок — «Срок продлён до …», без «бесплатно»', () => {
    const l = teamBonusLetter(until, before, 'https://app.qevo.one/settings/billing', true);
    expect(l.text).toContain('Срок продлён до 27 января (было до 27 декабря)');
    expect(l.text).not.toContain('бесплатно');
  });
});
