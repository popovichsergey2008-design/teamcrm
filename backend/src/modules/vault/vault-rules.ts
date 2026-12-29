/** Правила «Доступов» (#5682) — чистые функции. */

export const DEFAULT_SECTIONS: { code: string; name: string }[] = [
  { code: 'mail', name: 'Почта' }, { code: 'google', name: 'Google и Google Диск' }, { code: 'yandex', name: 'Яндекс и Яндекс Диск' },
  { code: 'seo', name: 'SEO-инструменты' }, { code: 'social', name: 'Соцсети' }, { code: 'messengers', name: 'Мессенджеры' },
  { code: 'ads', name: 'Рекламные кабинеты' }, { code: 'hosting', name: 'Хостинг и сайты' }, { code: 'other', name: 'Прочее' },
];

/** Общие почтовые сервисы: ящик на них — личный, пока его не внесли в список компании. */
const PUBLIC_MAIL = new Set([
  'gmail.com', 'googlemail.com', 'mail.ru', 'bk.ru', 'list.ru', 'inbox.ru', 'internet.ru', 'xmail.ru',
  'yandex.ru', 'ya.ru', 'yandex.com', 'yandex.by', 'yandex.kz', 'yandex.ua', 'narod.ru', 'rambler.ru', 'lenta.ru', 'autorambler.ru', 'ro.ru',
  'icloud.com', 'me.com', 'mac.com', 'outlook.com', 'hotmail.com', 'live.com', 'live.ru', 'msn.com', 'yahoo.com', 'aol.com',
  'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de', 'gmx.net', 'web.de', 'zoho.com', 'tutanota.com', 'ukr.net', 'mail.com', 'vk.com',
]);

export type Mark = 'corporate' | 'personal' | 'unknown';
export interface Company { domains: Set<string>; emails: Set<string>; phones: Set<string> }
export interface Contact { kind: 'email' | 'phone'; value: string; isPersonal?: boolean; personalUserId?: string | null }
export interface People { byPhone: Map<string, { id: string; name: string }>; byEmail: Map<string, { id: string; name: string }>; byId: Map<string, { id: string; name: string }> }

export const mailNorm = (v: string) => v.trim().toLowerCase();
export const isMail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v.trim());
export const domainOf = (v: string) => mailNorm(v).split('@').pop() ?? '';
export function domainNorm(v: string): string | null {
  const d = v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/^@/, '').replace(/[/?#].*$/, '');
  return /^([\p{L}\p{N}-]+\.)+[\p{L}\p{N}-]{2,}$/u.test(d) ? d : null;
}
export const isPublicMail = (domain: string) => PUBLIC_MAIL.has(domain);

/** +7 900 111-22-33, 8 (900) 1112233 → 79001112233; меньше 7 цифр — не номер. */
export function phoneNorm(v: string): string | null {
  let d = v.replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`;
  if (d.length === 10 && d.startsWith('9')) d = `7${d}`;
  return d.length >= 7 && d.length <= 15 ? d : null;
}

/** Пометка у почты или телефона. Список компании сильнее всего: добавили номер — старые карточки пересчитались. */
export function markOf(c: Contact, company: Company, people: People): { mark: Mark; person: { id: string; name: string } | null } {
  const said = c.personalUserId ? people.byId.get(String(c.personalUserId)) ?? null : null;
  if (c.kind === 'email') {
    const mail = mailNorm(c.value); const domain = domainOf(mail);
    if (company.emails.has(mail) || company.domains.has(domain)) return { mark: 'corporate', person: null };
    if (isPublicMail(domain) || c.isPersonal) return { mark: 'personal', person: said ?? people.byEmail.get(mail) ?? null };
    return { mark: 'unknown', person: null };
  }
  const phone = phoneNorm(c.value) ?? c.value;
  if (company.phones.has(phone)) return { mark: 'corporate', person: null };
  const match = people.byPhone.get(phone) ?? null;
  if (match || c.isPersonal) return { mark: 'personal', person: match ?? said };
  return { mark: 'unknown', person: null };
}

/** Логин часто и есть почта или телефон — тогда правила для него те же. Просто число (номер кабинета) телефоном не считаем. */
export function loginContact(login: string | null | undefined): Contact | null {
  const v = login?.trim() ?? '';
  if (isMail(v)) return { kind: 'email', value: v };
  const d = v.replace(/[\s()-]/g, '');
  return /^\+\d{10,15}$/.test(d) || /^[78]9\d{9}$/.test(d) ? { kind: 'phone', value: v } : null;
}
const sameKey = (c: Contact) => `${c.kind}:${c.kind === 'email' ? mailNorm(c.value) : phoneNorm(c.value) ?? c.value}`;

/**
 * #5699: у клиентов в «Доступах» — только почты и номера компании. Первый неподходящий или null.
 * Что уже лежит в карточке, не мешает менять остальное: иначе старый доступ нельзя было бы даже поправить.
 */
export function notCompany(now: Contact[], was: Contact[], company: Company, people: People): { contact: Contact; mark: Mark; text: string } | null {
  const old = new Set(was.map(sameKey));
  for (const contact of now) {
    if (old.has(sameKey(contact))) continue;
    const { mark } = markOf(contact, company, people);
    if (mark === 'corporate') continue;
    const mail = contact.kind === 'email'; const v = contact.value.trim();
    const text = mark === 'personal'
      ? (mail ? `Почта ${v} личная. Укажите почту компании` : `Номер ${v} личный. Укажите номер компании`)
      : (mail ? `Почты ${v} нет в списке компании. Сохранить можно, когда руководитель подтвердит, что она принадлежит компании`
        : `Номера ${v} нет в списке компании. Сохранить можно, когда руководитель подтвердит, что он принадлежит компании`);
    return { contact, mark, text };
  }
  return null;
}

/** «Почта корпоративная, телефон личный» — для уведомления, без самих адресов и номеров. */
export function marksText(contacts: { kind: 'email' | 'phone'; mark: Mark }[]): string {
  const one = (kind: 'email' | 'phone') => {
    const m = contacts.filter((c) => c.kind === kind).map((c) => c.mark);
    if (kind === 'email') return !m.length ? 'почта не указана' : m.includes('personal') ? 'почта личная' : m.includes('unknown') ? 'почта не из списка компании' : 'почта корпоративная';
    return !m.length ? 'телефон не указан' : m.includes('personal') ? 'телефон личный' : m.includes('unknown') ? 'телефон не из списка компании' : 'телефон корпоративный';
  };
  const t = `${one('email')}, ${one('phone')}`;
  return t[0].toUpperCase() + t.slice(1);
}

export const STALE_MONTHS = 6;
export function passwordStale(changedAt: Date | string | null, now = new Date()): boolean {
  if (!changedAt) return false;
  const edge = new Date(now); edge.setMonth(edge.getMonth() - STALE_MONTHS);
  return new Date(changedAt) < edge;
}

export interface Perm { list: boolean; reveal: boolean; edit: boolean }
export const NONE: Perm = { list: false, reveal: false, edit: false };
export const ALL: Perm = { list: true, reveal: true, edit: true };
/** Видеть пароли или менять карточку, не видя списка, нельзя — список подразумевается. Обратного нет. */
export const permOf = (p: Partial<Perm>): Perm => ({ list: !!(p.list || p.reveal || p.edit), reveal: !!p.reveal, edit: !!p.edit });

export type LeaveAction = 'password' | 'email' | 'phone' | 'owner';
export interface LeaveFacts { isOwner: boolean; isUser: boolean; mail: boolean; phone: boolean; seenAt: Date | null; hasPassword: boolean; passwordChangedAt: Date | null }
/** Что сделать с доступом, когда человек уходит. Пусто — доступ его не касается. */
export function leaveActions(f: LeaveFacts): LeaveAction[] {
  const seen = !!f.seenAt && (!f.passwordChangedAt || f.seenAt >= f.passwordChangedAt);
  const out: LeaveAction[] = [];
  if (f.mail) out.push('email');
  if (f.phone) out.push('phone');
  if (seen || (f.hasPassword && (f.isOwner || f.isUser))) out.push('password');
  if (f.isOwner) out.push('owner');
  if (!out.length && f.isUser) out.push('password');
  return out;
}
const LEAVE_DO: Record<LeaveAction, string> = {
  password: 'сменить пароль', email: 'заменить почту на корпоративную', phone: 'заменить телефон на корпоративный', owner: 'передать права владельца в сервисе',
};
/** Строки уведомления об уходе. Не больше восьми: остальное видно в разделе. */
export function leaveLines(list: { service: string; isOwner: boolean; seen: boolean; actions: LeaveAction[]; next: string }[]): string[] {
  const MAX = 8;
  const out = list.slice(0, MAX).map((x) => {
    const was = [x.isOwner && 'владелец доступа', x.seen && 'пароль известен'].filter(Boolean);
    return `${x.service}${x.isOwner || x.seen ? ` (${was.join(', ')})` : ''}: ${x.actions.map((a) => LEAVE_DO[a]).join(', ')}. Отвечает: ${x.next}`;
  });
  if (list.length > MAX) out.push(`Ещё доступов: ${list.length - MAX} — в разделе «Доступы».`);
  return out;
}
export const ACTION_TEXT: Record<LeaveAction, string> = {
  email: 'почта восстановления заменена на корпоративную', phone: 'телефон для кодов заменён на корпоративный',
  password: 'пароль сменён', owner: 'права владельца в сервисе переданы',
};
