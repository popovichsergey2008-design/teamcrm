import { inviteStep, InviteFacts, tgInviteLetter } from './tg-invite';

const now = new Date('2027-01-10T10:00:00Z');
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
const base: InviteFacts = { namedAt: ago(2), startedAt: ago(5), firstAt: null, secondAt: null, otherToday: false, trialEndsAt: null, hour: 13 };

describe('#5740: приглашение в Telegram письмом', () => {
  it('первое — через два дня после названия пространства, не раньше', () => {
    expect(inviteStep(base, now)).toBe(1);
    expect(inviteStep({ ...base, namedAt: ago(1.9) }, now)).toBeNull();
  });
  it('повтор — через семь дней и один раз', () => {
    const f = { ...base, namedAt: ago(9), startedAt: ago(20), firstAt: ago(7) };
    expect(inviteStep(f, now)).toBe(2);
    expect(inviteStep({ ...f, firstAt: ago(6.9) }, now)).toBeNull();
    expect(inviteStep({ ...f, secondAt: ago(1) }, now)).toBeNull();
  });
  it('назвал пространство до запуска — одно письмо, без повтора', () => {
    const old = { ...base, namedAt: ago(60), startedAt: ago(8) };
    expect(inviteStep(old, now)).toBe(1);
    expect(inviteStep({ ...old, firstAt: ago(8) }, now)).toBeNull();
  });
  it('не в один день с другим письмом, не ночью и не рядом с письмами о конце пробного', () => {
    expect(inviteStep({ ...base, otherToday: true }, now)).toBeNull();
    expect(inviteStep({ ...base, hour: 3 }, now)).toBeNull();
    expect(inviteStep({ ...base, trialEndsAt: ago(-2) }, now)).toBeNull();
    expect(inviteStep({ ...base, trialEndsAt: ago(-12) }, now)).toBe(1);
  });
  it('текст и кнопка: одна, ведёт к подключению; без имени — «Здравствуйте!»', () => {
    const l = tgInviteLetter('Анна Петрова', 'a@b.ru');
    expect(l.subject).toBe('Подключите Telegram, чтобы узнавать о новых задачах в Qevo');
    expect(l.text).toMatch(/^Здравствуйте, Анна! Это Евгения из команды Qevo\./);
    expect(l.html.match(/<a /g)).toHaveLength(1);
    expect(l.text).toContain('/focus?connect=telegram');
    expect(tgInviteLetter(null).text).toMatch(/^Здравствуйте! Это Евгения/);
  });
});
