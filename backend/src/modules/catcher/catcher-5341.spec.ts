import { detectAgreements } from './catcher-rules';

const tz = 'America/New_York';
const wed = new Date('2026-12-17T17:00:00Z');
const local = (d: Date | undefined) => d && new Intl.DateTimeFormat('sv-SE', { timeZone: tz, dateStyle: 'short', timeStyle: 'short' }).format(d);
const members = [{ id: '1', name: 'Boris Chest' }, { id: '2', name: 'Anna Smith' }];

describe('#5341 п. 3: фраза из проверки EN', () => {
  it('Anna, please send the proposal to the client by tomorrow 10 am', () => {
    const [a] = detectAgreements('Anna, please send the proposal to the client by tomorrow 10 am', { authorId: '1', members, dm: false, now: wed, tz });
    expect(a?.assigneeId).toBe('2');
    expect(a?.title).toBe('Send the proposal to the client');
    expect(local(a?.due?.at)).toBe('2026-12-18 10:00');
  });
});
