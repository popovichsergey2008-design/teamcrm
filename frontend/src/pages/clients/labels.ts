import { wall } from '../../lib/app-tz';
import { en } from '../../lib/locale';
import { defaultCurrency, isRuBuild } from '../../lib/region';
import type { BadgeTone } from '../../components/ui/badge';

/** Подписи раздела «Клиенты» (ТЗ-17): ключи — как на сервере, текст — для людей. */
export const STATUS: Record<string, { label: string; tone: BadgeTone }> = {
  lead: { label: 'Лид', tone: 'info' },
  active: { label: 'Активный', tone: 'ok' },
  paused: { label: 'На паузе', tone: 'warn' },
  inactive: { label: 'Неактивный', tone: 'neutral' },
  lost: { label: 'Потерян', tone: 'danger' },
};
export const STATUS_KEYS = Object.keys(STATUS);

// #5417 п. 7: словарь переводит «Компания» как Workspace (так в меню) — у клиента это Company
export const TYPE: Record<string, string> = { company: en('Компания', 'Company'), person: 'Частное лицо' };

export const SOURCE: Record<string, string> = {
  website: 'Сайт', referral: 'Рекомендация', advertising: 'Реклама', telegram: 'Telegram', email: 'Почта',
  manual: 'Вручную', import: 'Импорт', partner: 'Партнёр', other: 'Другое',
};

export const STAGE: Record<string, { label: string; tone: BadgeTone }> = {
  new: { label: 'Новая', tone: 'neutral' },
  negotiation: { label: 'Переговоры', tone: 'info' },
  proposal: { label: 'Предложение', tone: 'info' },
  approval: { label: 'Согласование', tone: 'warn' },
  won: { label: 'Выиграна', tone: 'ok' },
  lost: { label: 'Проиграна', tone: 'danger' },
};
export const STAGE_KEYS = Object.keys(STAGE);

export const MEMBER_ROLE: Record<string, string> = {
  account: 'Аккаунт-менеджер', sales: 'Продажи', pm: 'Руководитель проекта', support: 'Поддержка', watcher: 'Наблюдает',
};

export const FILE_CATEGORY: Record<string, string> = {
  contract: 'Договоры', invoice: 'Счета', proposal: 'Коммерческие предложения', presentation: 'Презентации',
  technical: 'Технические документы', other: 'Другое',
};

export const HEALTH: Record<string, { label: string; tone: BadgeTone }> = {
  healthy: { label: 'Всё в порядке', tone: 'ok' },
  attention: { label: 'Требует внимания', tone: 'warn' },
  risk: { label: 'Риск', tone: 'danger' },
};

// #5259 п. 3: за рубежом доллар и евро — первыми
export const CURRENCIES = isRuBuild() ? ['RUB', 'EUR', 'USD', 'KZT', 'BYN', 'UAH', 'GBP', 'CNY'] : ['USD', 'EUR', 'GBP', 'CNY', 'RUB', 'KZT', 'BYN', 'UAH'];

export function money(v: number | null | undefined, cur = defaultCurrency()): string {
  if (v == null) return '—';
  // #5343 п. 7: за рубежом знак валюты впереди — «$12,000», а не «12,000 $»
  if (!isRuBuild()) {
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, maximumFractionDigits: 0 }).format(Math.round(v)); } catch { /* код валюты не знаком Intl — ниже по-старому */ }
  }
  const sign = cur === 'RUB' ? '₽' : cur === 'EUR' ? '€' : cur === 'USD' ? '$' : cur;
  return `${new Intl.NumberFormat('ru-RU').format(Math.round(v))} ${sign}`;
}

export function ago(iso: string | null | undefined): string {
  if (!iso) return '—';
  // #5495 п. 4: дни — календарные, по поясу профиля
  const day = (v?: string) => { const w = wall(v ?? new Date()); return new Date(w.getFullYear(), w.getMonth(), w.getDate()).getTime(); };
  const d = Math.round((day() - day(iso)) / 86_400_000);
  if (d <= 0) return 'сегодня';
  if (d === 1) return 'вчера';
  if (d < 30) return `${d} дн. назад`;
  return new Date(iso).toLocaleDateString('ru-RU');
}

export const dateRu = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString('ru-RU', { day: 'numeric', month: 'short' }) : '');
export const dateTimeRu = (iso: string | null | undefined) =>
  (iso ? new Date(iso).toLocaleString('ru-RU', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) : '');
