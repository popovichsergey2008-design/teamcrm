import { dateHuman, whenHuman } from './human';

describe('whenHuman (#5398, #5417)', () => {
  const now = new Date('2026-12-20T12:00:00Z');
  it('EN: 12 часов и пояс профиля', () => {
    expect(whenHuman('2026-12-18T18:46:00Z', 'America/New_York', { en: true, now })).toBe('Dec 18, 1:46 PM');
    expect(whenHuman('2027-01-05T15:00:00Z', 'America/New_York', { en: true, now })).toBe('Jan 5, 2027, 10:00 AM');
  });
  it('RU: 24 часа', () => {
    expect(whenHuman('2026-12-18T10:46:00Z', 'Europe/Moscow', { en: false, now })).toBe('18.12, 13:46');
  });
  it('конец дня — только дата', () => {
    expect(whenHuman('2026-12-19T04:59:00Z', 'America/New_York', { en: true, now })).toBe('Dec 18');
    expect(dateHuman(null, 'UTC')).toBeNull();
  });
});
