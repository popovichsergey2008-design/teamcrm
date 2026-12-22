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

export interface AlertOpts { url: string | null; repeat?: boolean; failed?: boolean }

export function leadAlertText(l: LeadInput, o: AlertOpts): string {
  const v = (x: unknown) => String(x ?? '').trim() || '—';
  const wish = contactWish(l);
  const lines = [
    wish,
    o.repeat ? 'Повторная заявка — человек уже есть на доске «Продажи QEVO»' : 'Новый лид — «Продажи QEVO»',
    '',
    `Откуда: ${l.source}${l.form ? ` «${l.form}»` : ''}`,
    `Время: ${leadWhen(l.at)} (МСК)`,
    `Имя: ${v(l.name)}`,
    l.company?.trim() ? `Компания: ${l.company.trim()}` : null,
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

/** Сколько ждать до следующей попытки; null — хватит, отправляем письмо. */
export function alertRetrySec(attempts: number): number | null {
  return [20, 60, 180][attempts - 1] ?? null;
}
