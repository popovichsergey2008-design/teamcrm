import { detectAgreements, isAck } from './catcher-rules';
import { parseDueEn } from './catcher-en';

const tz = 'America/New_York';
// среда, 9 декабря 2026, 12:00 в Нью-Йорке
const wed = new Date('2026-12-09T17:00:00Z');
const local = (d: Date | undefined) => d && new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(d);
const due = (t: string) => local(parseDueEn(t, wed, tz)?.at);
const members = [{ id: '1', name: 'Anna Smith' }, { id: '2', name: 'John Miller' }, { id: '3', name: 'Kate Brown' }];
const ctx = (authorId = '1', dm = false) => ({ authorId, members, dm, now: wed, tz });

describe('#5259 п. 6: Ловец по-английски', () => {
  it('сроки', () => {
    expect(due('by Friday')).toBe('2026-12-11 18:00');
    expect(due('tomorrow morning')).toBe('2026-12-10 10:00');
    expect(due('tomorrow')).toBe('2026-12-10 18:00');
    expect(due('today at 3 pm')).toBe('2026-12-09 15:00');
    expect(due('by EOD')).toBe('2026-12-09 18:00');
    expect(due('in 2 days')).toBe('2026-12-11 18:00');
    expect(due('by end of week')).toBe('2026-12-11 18:00');
    expect(parseDueEn('no deadline here', wed, tz)).toBeNull();
  });
  it('обещание от первого лица', () => {
    const [a] = detectAgreements("I'll send the report by Friday", ctx());
    expect(a.self).toBe(true);
    expect(a.assigneeId).toBe('1');
    expect(a.title).toBe('Send the report');
    expect(local(a.due?.at)).toBe('2026-12-11 18:00');
  });
  it('просьба собеседнику в личке и по имени', () => {
    const [b] = detectAgreements('Can you send the invoice by Friday?', ctx('1', true));
    expect(b.assigneeId).not.toBe('1');
    expect(b.title).toBe('Send the invoice');
    const [c] = detectAgreements('John, please update the pricing page tomorrow', ctx());
    expect(c.assigneeId).toBe('2');
    expect(c.title).toBe('Update the pricing page');
  });
  it('не договорённости', () => {
    expect(detectAgreements('I sent the report yesterday', ctx())).toEqual([]);
    expect(detectAgreements('maybe I will check it tomorrow', ctx())).toEqual([]);
    expect(detectAgreements('lol', ctx())).toEqual([]);
    expect(detectAgreements('What time is the call?', ctx())).toEqual([]);
  });
  it('ответ «will do»', () => {
    expect(isAck('Ok, will do')).toBe(true);
    expect(isAck('on it')).toBe(true);
    expect(isAck('I will prepare the deck tomorrow')).toBe(false);
  });
});
