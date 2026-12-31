import { careReplyAt } from './support-concierge';

describe('#5746 — когда ответит служба заботы (пн–пт 9–21 по Москве)', () => {
  const at = (iso: string) => careReplyAt(new Date(iso));
  it('в рабочие часы, но никого нет — до конца смены', () => {
    expect(at('2026-12-30T10:00:00Z')).toEqual({ kind: 'by', at: '2026-12-30T18:00:00.000Z' });
  });
  it('рано утром — с девяти сегодня, вечером — с девяти завтра', () => {
    expect(at('2026-12-30T03:00:00Z')).toEqual({ kind: 'from', at: '2026-12-30T06:00:00.000Z' });
    expect(at('2026-12-30T18:30:00Z')).toEqual({ kind: 'from', at: '2026-12-31T06:00:00.000Z' });
  });
  it('вечер пятницы и выходные — с понедельника', () => {
    expect(at('2027-01-08T19:00:00Z')).toEqual({ kind: 'from', at: '2027-01-11T06:00:00.000Z' });
    expect(at('2027-01-09T09:00:00Z')).toEqual({ kind: 'from', at: '2027-01-11T06:00:00.000Z' });
  });
});
