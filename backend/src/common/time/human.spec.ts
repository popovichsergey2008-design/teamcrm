import { dateHuman, whenHuman } from './human';
import { installEnClock } from './en-clock';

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

describe('installEnClock (#5417)', () => {
  it('EN: «2:00 PM», разбор с hourCycle не трогаем', () => {
    installEnClock(true);
    const d = new Date('2026-12-20T19:00:00Z');
    expect(d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', timeZone: 'America/New_York' })).toBe('2:00 PM');
    expect(new Intl.DateTimeFormat('en-US', { hour: '2-digit', hourCycle: 'h23', timeZone: 'UTC' }).format(d)).toBe('19');
    expect(d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' })).toBe('22:00');
  });
});
