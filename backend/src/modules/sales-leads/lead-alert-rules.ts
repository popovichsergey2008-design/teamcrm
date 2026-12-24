/**
 * #5460: текст сообщения Борису о новом лиде — чистые функции. Данные берутся из той же заявки,
 * что и карточка на доске, поэтому сообщение и карточка совпадают.
 */
import { LeadInput, leadMarks, leadWhen } from './lead-rules';

/** Как человек просит связаться: сам написал про WhatsApp / Telegram или оставил только телефон. */
export function contactWish(l: Pick<LeadInput, 'email' | 'phone' | 'telegram' | 'message'>): string | null {
  const m = String(l.message ?? '');
  const ways: string[] = [];
  if (/whats\s*app|(?:^|[^а-яё])(?:ватс|вотс|вацап|воцап)/i.test(m)) ways.push('WhatsApp');
  if (/telegram|телеграм|(?:^|[^а-яё])(?:тг|телег[аеуи])(?![а-яё])/i.test(m) || (l.telegram?.trim() && !l.email?.trim())) ways.push('Telegram');
  if (!ways.length && l.phone?.trim() && !l.email?.trim()) ways.push('позвонить');
  return ways.length ? `Просит связаться: ${ways.join(' / ')}` : null;
}

export interface AlertOpts { url: string | null; repeat?: boolean; failed?: boolean; test?: boolean }

/** #5570: чего человек ещё не сделал — словами, а не прочерком. */
export const nameLine = (name?: string | null): string => `Имя: ${String(name ?? '').trim() || 'пока не указал'}`;
export const spaceLine = (company?: string | null, id?: string | null): string => (
  String(company ?? '').trim() ? `Пространство: «${String(company).trim()}»${id ? ` (#${id})` : ''}` : 'Пространство: ещё не создал');
/** Проверочная заявка: видно с первого слова, приходит без звука. */
export const TEST_HEAD = 'ТЕСТ — проверка, отвечать не нужно';

/** #5570: человек назвался — те же строки в уже отправленном сообщении. null — менять нечего. */
export function withNames(body: string, p: { name: string | null; company: string | null; spaceId: string; test: boolean }): string | null {
  let next = body
    .replace(/^Имя: .*$/m, () => nameLine(p.name))
    .replace(/^Пространство: .*$/m, () => spaceLine(p.company, p.spaceId));
  if (p.test && !next.startsWith('ТЕСТ')) next = `${TEST_HEAD}\n${next}`;
  return next === body ? null : next;
}

export function leadAlertText(l: LeadInput, o: AlertOpts): string {
  const v = (x: unknown) => String(x ?? '').trim() || '—';
  const wish = contactWish(l);
  const lines = [
    o.test ? TEST_HEAD : null,
    wish,
    o.repeat ? 'Повторная заявка — человек уже есть на доске «Продажи QEVO»' : 'Новый лид — «Продажи QEVO»',
    '',
    `Откуда: ${l.source}${l.form ? ` «${l.form}»` : ''}`,
    `Время: ${leadWhen(l.at)} (МСК)`,
    nameLine(l.name),
    // у заявки с сайта пространства может не быть, а компания названа
    l.company?.trim() && !l.spaceTenantId ? `Компания: ${l.company.trim()}` : spaceLine(l.company, l.spaceTenantId),
    `Телефон: ${v(l.phone)}`,
    `Почта: ${v(l.email)}`,
    `Telegram: ${v(l.telegram)}`,
    l.message?.trim() ? `Сообщение: ${l.message.trim().slice(0, 2000)}` : null,
    `Метки: ${leadMarks(l) || '—'}`,
    '',
    o.url ? `Карточка: ${o.url}` : null,
    o.failed ? 'Карточка на доске не создалась — ответьте человеку по контактам выше.' : null,
  ];
  return lines.filter((x) => x !== null).join('\n').trim();
}

/** Аккаунт Telegram человека: ник и имя, как он назвал себя в Telegram. */
export interface TgAccountInfo { username: string | null; name: string | null }

/** «@nick — https://t.me/nick (Имя)»; ника нет — так и пишем (#5513 п. 3). */
export function tgAccountText(a: TgAccountInfo): string {
  const nick = (a.username ?? '').trim().replace(/^@/, '');
  const name = (a.name ?? '').trim();
  if (nick) return `@${nick} — https://t.me/${nick}${name ? ` (${name})` : ''}`;
  return `ника нет, имя в Telegram: ${name || 'не указано'}`;
}

/** Описание карточки со строкой «Telegram»; null — менять нечего. Вписанное человеком не затираем. */
export function withTelegram(description: string | null, a: TgAccountInfo): string | null {
  const line = `Telegram: ${tgAccountText(a)}`;
  const lines = String(description ?? '').split('\n');
  const i = lines.findIndex((x) => /^Telegram:/.test(x));
  if (i < 0) return [...(description ? lines : []), line].join('\n');
  const was = lines[i].slice('Telegram:'.length).trim();
  if (lines[i].trim() === line || (a.username && was.toLowerCase().includes(a.username.toLowerCase()) && was.includes('t.me/'))) return null;
  lines[i] = !was || was === '—' || was.startsWith('ника нет') || (a.username && was.replace(/^@/, '').toLowerCase() === a.username.toLowerCase())
    ? line : `${lines[i].trim()}; в боте: ${tgAccountText(a)}`;
  return lines.join('\n');
}

/** Сколько ждать до следующей попытки; null — хватит, отправляем письмо. */
export function alertRetrySec(attempts: number): number | null {
  return [20, 60, 180][attempts - 1] ?? null;
}
