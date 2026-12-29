import { ConfigService } from '@nestjs/config';
import { VaultCrypto } from './vault-crypto';
import { Company, domainNorm, leaveActions, leaveLines, loginContact, markOf, marksText, notCompany, passwordStale, People, permOf, phoneNorm } from './vault-rules';

const anton = { id: '7', name: 'Антон' };
const people: People = { byPhone: new Map([['79165550102', anton]]), byEmail: new Map([['anton.p@gmail.com', anton]]), byId: new Map([['7', anton]]) };
const company: Company = { domains: new Set(['romashka.ru']), emails: new Set(['office@mail.ru']), phones: new Set(['79001112233']) };
const m = (kind: 'email' | 'phone', value: string, x = {}) => { const r = markOf({ kind, value, ...x }, company, people); return [r.mark, r.person?.name ?? null]; };

describe('#5682: пометки «корпоративная / личная»', () => {
  it('почта: домен компании, общий сервис, общий ящик компании, незнакомый домен', () => {
    expect(m('email', 'SMM@Romashka.ru')).toEqual(['corporate', null]);
    expect(m('email', 'office@mail.ru')).toEqual(['corporate', null]);
    expect(m('email', 'sasha@mail.ru')).toEqual(['personal', null]);
    expect(m('email', 'anton.p@gmail.com')).toEqual(['personal', 'Антон']);
    expect(m('email', 'x@vasilek.ru')).toEqual(['unknown', null]);
    expect(m('email', 'x@vasilek.ru', { isPersonal: true, personalUserId: '7' })).toEqual(['personal', 'Антон']);
  });
  it('телефон: из списка, из профиля сотрудника, незнакомый', () => {
    expect(m('phone', '8 (900) 111-22-33')).toEqual(['corporate', null]);
    expect(m('phone', '+7 916 555-01-02')).toEqual(['personal', 'Антон']);
    expect(m('phone', '+7 925 300-40-50')).toEqual(['unknown', null]);
    // список компании сильнее ответа «личный»: внесли номер — старая карточка пересчиталась
    expect(m('phone', '+7 900 111 22 33', { isPersonal: true, personalUserId: '7' })).toEqual(['corporate', null]);
  });
  it('номера и домены приводятся к одному виду', () => {
    expect(phoneNorm('9001112233')).toBe('79001112233');
    expect(phoneNorm('112')).toBeNull();
    expect(domainNorm('https://www.Romashka.ru/contacts')).toBe('romashka.ru');
    expect(domainNorm('romashka')).toBeNull();
  });
});

describe('#5699: у клиентов только почты и номера компании', () => {
  const bad = (kind: 'email' | 'phone', value: string, was: { kind: 'email' | 'phone'; value: string }[] = [], x = {}) => notCompany([{ kind, value, ...x }], was, company, people)?.mark ?? null;
  it('личное и непонятное не сохраняем, своё и общий ящик из списка — да', () => {
    expect(bad('email', 'smm@romashka.ru')).toBeNull();
    expect(bad('email', 'office@mail.ru')).toBeNull();
    expect(bad('phone', '+7 900 111-22-33')).toBeNull();
    expect(bad('email', 'sasha@mail.ru')).toBe('personal');
    expect(bad('phone', '+7 916 555-01-02')).toBe('personal');
    expect(bad('email', 'x@vasilek.ru')).toBe('unknown');
    expect(bad('phone', '+7 925 300-40-50')).toBe('unknown');
    expect(bad('phone', '+7 925 300-40-50', [], { isPersonal: true })).toBe('personal');
  });
  it('что уже лежит в карточке, не мешает менять остальное', () => {
    expect(bad('phone', '8 916 555 01 02', [{ kind: 'phone', value: '+7 916 555-01-02' }])).toBeNull();
    expect(bad('email', 'new@mail.ru', [{ kind: 'email', value: 'sasha@mail.ru' }])).toBe('personal');
  });
  it('логин-почта и логин-телефон проверяются, номер кабинета — нет', () => {
    expect(loginContact('sasha@mail.ru')?.kind).toBe('email');
    expect(loginContact('8 (916) 555-01-02')?.kind).toBe('phone');
    for (const v of ['romashka', '1234567890', '', null]) expect(loginContact(v)).toBeNull();
  });
});

describe('#5698, #5701: тексты уведомлений', () => {
  it('про почту и телефон — словами, без адресов', () => {
    expect(marksText([{ kind: 'email', mark: 'corporate' }, { kind: 'phone', mark: 'personal' }])).toBe('Почта корпоративная, телефон личный');
    expect(marksText([{ kind: 'email', mark: 'unknown' }])).toBe('Почта не из списка компании, телефон не указан');
  });
  it('уход: что сделать и кто отвечает; длинный список обрывается', () => {
    const x = { service: 'Дзен', isOwner: true, seen: true, actions: ['password', 'owner'] as ('password' | 'owner')[], next: 'Ольга' };
    expect(leaveLines([x])).toEqual(['Дзен (владелец доступа, пароль известен): сменить пароль, передать права владельца в сервисе. Отвечает: Ольга']);
    expect(leaveLines(Array(10).fill(x))).toHaveLength(9);
  });
});

describe('#5682: права, срок пароля, уход', () => {
  it('«видит пароли» и «меняет» включают список, но не друг друга', () => {
    expect(permOf({ reveal: true })).toEqual({ list: true, reveal: true, edit: false });
    expect(permOf({ edit: true })).toEqual({ list: true, reveal: false, edit: true });
    expect(permOf({})).toEqual({ list: false, reveal: false, edit: false });
  });
  it('«пора сменить» — после шести месяцев', () => {
    const now = new Date('2026-12-28T12:00:00Z');
    expect(passwordStale('2026-06-27T12:00:00Z', now)).toBe(true);
    expect(passwordStale('2026-06-29T12:00:00Z', now)).toBe(false);
    expect(passwordStale(null, now)).toBe(false);
  });
  it('что сделать при уходе', () => {
    const f = { isOwner: false, isUser: false, mail: false, phone: false, seenAt: null, hasPassword: true, passwordChangedAt: null };
    expect(leaveActions(f)).toEqual([]);
    expect(leaveActions({ ...f, isOwner: true, mail: true, phone: true })).toEqual(['email', 'phone', 'password', 'owner']);
    expect(leaveActions({ ...f, seenAt: new Date(2) })).toEqual(['password']);
    // пароль сменили после того, как человек его видел, — менять нечего
    expect(leaveActions({ ...f, seenAt: new Date(2), passwordChangedAt: new Date(3) })).toEqual([]);
    expect(leaveActions({ ...f, isUser: true, hasPassword: false })).toEqual(['password']);
  });
});

describe('#5682: шифр', () => {
  const c = new VaultCrypto({ get: () => undefined, getOrThrow: () => 'test-secret' } as unknown as ConfigService);
  it('открывается только в своей карточке, компании и поле', () => {
    const s = c.seal('Пароль-1', '148', 'aaa', 'password');
    expect(s).not.toContain('Пароль');
    expect(s).not.toBe(c.seal('Пароль-1', '148', 'aaa', 'password'));
    expect(c.open(s, '148', 'aaa', 'password')).toBe('Пароль-1');
    expect(() => c.open(s, '149', 'aaa', 'password')).toThrow();
    expect(() => c.open(s, '148', 'bbb', 'password')).toThrow();
    expect(() => c.open(s, '148', 'aaa', 'note')).toThrow();
  });
});
