/**
 * #5268: правила доски лидов «Продажи QEVO» — чистые функции (нормализация, срок, текст карточки, спам).
 */
import { isWorkday } from '../catcher/catcher-dates';
import { zonedParts, zonedToUtc } from '../calendar/find-time';

export const LEAD_COLUMNS = ['Новый лид', 'Связались', 'Показали QEVO', 'Пробный период', 'Оплатил', 'Отказ'] as const;
export const LEAD_TZ = 'Europe/Moscow';

export interface LeadInput {
  name?: string | null;
  company?: string | null;
  teamSize?: string | null;
  email?: string | null;
  phone?: string | null;
  telegram?: string | null;
  /** «Регистрация в приложении», «Форма сайта «…»», «Бот», «Вручную» */
  source: string;
  form?: string | null;
  message?: string | null;
  utm?: Record<string, string | null | undefined> | null;
  partner?: string | null;
  spaceTenantId?: string | null;
  consent?: { given: boolean; at?: Date | null } | null;
  at: Date;
}

export function normEmail(v: unknown): string | null {
  const s = String(v ?? '').trim().toLowerCase();
  return /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-zа-я]{2,24}$/i.test(s) ? s.slice(0, 254) : null;
}

/** Телефон — только цифры; российские 8XXXXXXXXXX и 10 цифр приводим к 7XXXXXXXXXX. */
export function normPhone(v: unknown): string | null {
  let d = String(v ?? '').replace(/\D/g, '');
  if (d.length === 11 && d.startsWith('8')) d = `7${d.slice(1)}`;
  if (d.length === 10 && d.startsWith('9')) d = `7${d}`;
  return d.length >= 10 && d.length <= 15 ? d : null;
}

/**
 * Срок карточки: заявка + 15 минут в рабочее время (пн–пт 09:00–18:00 по Москве, праздники РФ —
 * нерабочие). Пришла вечером или в выходной — 09:15 ближайшего рабочего дня.
 */
export function leadDeadline(at: Date, tz = LEAD_TZ): Date {
  const p = zonedParts(at.getTime(), tz);
  const min = p.hh * 60 + p.mm;
  if (isWorkday(p.y, p.m, p.d) && min >= 9 * 60 && min + 15 <= 18 * 60) return new Date(at.getTime() + 15 * 60_000);
  let day = { y: p.y, m: p.m, d: p.d };
  const next = (x: typeof day) => { const t = new Date(Date.UTC(x.y, x.m - 1, x.d) + 86_400_000); return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() }; };
  if (!(isWorkday(day.y, day.m, day.d) && min < 9 * 60)) day = next(day);
  while (!isWorkday(day.y, day.m, day.d)) day = next(day);
  return new Date(zonedToUtc(day.y, day.m, day.d, 9, 15, tz));
}

const fmt = (d: Date) => new Intl.DateTimeFormat('ru-RU', { timeZone: LEAD_TZ, day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d);

/** Название карточки: «Имя — Компания»; без имени — контакт, а с формы сайта — «контакт — форма» (#5444 п. 8a). */
export function leadTitle(l: Pick<LeadInput, 'name' | 'company' | 'email' | 'phone' | 'telegram' | 'form'>): string {
  const name = (l.name ?? '').trim(); const company = (l.company ?? '').trim();
  const tg = (l.telegram ?? '').trim(); const form = (l.form ?? '').trim();
  const contact = (tg && /^[a-z0-9_]{4,32}$/i.test(tg) ? `@${tg}` : tg) || (l.email ?? '').trim() || (l.phone ?? '').trim();
  const t = name && company ? `${name} — ${company}` : name || company || [contact, form].filter(Boolean).join(' — ') || 'Новый лид';
  return t.slice(0, 200);
}

const UTM_KEYS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_content', 'utm_term', 'yclid'];

/** Метки рекламы и партнёр одной строкой — в карточке и в сообщении Борису одинаково. */
export function leadMarks(l: Pick<LeadInput, 'utm' | 'partner'>): string {
  return [...UTM_KEYS.map((k) => (l.utm?.[k] ? `${k}=${l.utm[k]}` : null)), l.partner ? `партнёр=${l.partner}` : null].filter(Boolean).join('; ');
}

export const leadWhen = (d: Date): string => fmt(d);

/** Описание карточки по шаблону ТЗ: поля читаются одинаково и в регистрации, и в заявке с сайта. */
export function leadDescription(l: LeadInput, ownerConsole = 'https://owner.qevo.one'): string {
  const v = (x: unknown) => (String(x ?? '').trim() || '—');
  const marks = leadMarks(l);
  const lines = [
    `Имя: ${v(l.name)}`,
    `Компания: ${v(l.company)}`,
    `Размер команды: ${v(l.teamSize)}`,
    `Почта: ${v(l.email)}`,
    `Телефон: ${v(l.phone)}`,
    `Telegram: ${v(l.telegram)}`,
    `Источник: ${l.source}${l.form ? ` «${l.form}»` : ''}`,
    `Метки: ${marks || '—'}`,
    `Пространство: ${l.spaceTenantId ? `#${l.spaceTenantId} — ${ownerConsole} → «Компании»` : '—'}`,
    `Согласие на обработку данных: ${l.consent ? (l.consent.given ? `да${l.consent.at ? `, ${fmt(l.consent.at).slice(0, 10)}` : ''}` : 'нет') : '—'}`,
    `Дата и время заявки: ${fmt(l.at)} (МСК)`,
  ];
  if (l.message?.trim()) lines.push('', `Сообщение: ${l.message.trim().slice(0, 2000)}`);
  return lines.join('\n');
}

/** Строка в карточку при повторной заявке. */
export function repeatNote(l: LeadInput): string {
  const marks = UTM_KEYS.map((k) => (l.utm?.[k] ? `${k}=${l.utm[k]}` : null)).filter(Boolean).join('; ');
  return [`Повторная заявка ${fmt(l.at)} (МСК): ${l.source}${l.form ? ` «${l.form}»` : ''}.`,
    l.name || l.company ? `${[l.name, l.company].filter(Boolean).join(', ')}.` : null,
    l.email || l.phone ? `Контакты: ${[l.email, l.phone, l.telegram].filter(Boolean).join(', ')}.` : null,
    marks ? `Метки: ${marks}.` : null,
    l.message?.trim() ? `Сообщение: ${l.message.trim().slice(0, 1000)}` : null].filter(Boolean).join('\n');
}

/**
 * #5307: тестовая регистрация — отдельное слово «тест»/«test» в почте, имени или названии
 * («ТЕСТ #5039», test5039-x@…, «Тест Проверка»). Фамилию «Тестова» не задевает: после слова — не буква.
 */
export function looksTest(...vals: (string | null | undefined)[]): boolean {
  return vals.some((v) => /(?:^|[^a-zа-яё])(?:тест|test)(?![a-zа-яё])/i.test(String(v ?? '')));
}

/** Спам и пустые заявки: ловушка заполнена, нет ни почты, ни телефона, ссылки в сообщении. */
export function spamReason(b: { website?: unknown; email?: unknown; phone?: unknown; message?: unknown; name?: unknown }): string | null {
  if (String(b.website ?? '').trim()) return 'trap';
  if (!normEmail(b.email) && !normPhone(b.phone)) return 'no_contact';
  const msg = String(b.message ?? '');
  if ((msg.match(/https?:\/\//g) ?? []).length > 2) return 'links';
  if (/https?:\/\//.test(String(b.name ?? ''))) return 'links';
  return null;
}
