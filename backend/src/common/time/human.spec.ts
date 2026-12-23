import { dateHuman, whenHuman, isNight, nowIn } from './human';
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

describe('расписания по поясу человека (#5517 п. 2)', () => {
  it('10:06 в Москве — ещё ночь в Нью-Йорке, день недели свой', () => {
    const at = new Date('2026-12-23T07:06:00Z');
    expect(nowIn('Europe/Moscow', at)).toEqual({ day: '2026-12-23', hm: '10:06', dow: 3 });
    expect(nowIn('America/New_York', at)).toEqual({ day: '2026-12-23', hm: '02:06', dow: 3 });
    expect(nowIn('нет такого пояса', at).hm).toBe('10:06');
  });
  it('ночь — свои тихие часы, иначе с 20 до 8', () => {
    expect(isNight('02:06')).toBe(true);
    expect(isNight('08:00')).toBe(false);
    expect(isNight('19:59')).toBe(false);
    expect(isNight('21:00', '23:00', '07:00')).toBe(false);
    expect(isNight('13:30', '13:00', '14:00')).toBe(true);
  });
});
