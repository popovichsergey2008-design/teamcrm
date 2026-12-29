import { estimateCost, isMockModel } from './usage-catalog';

/** #5618: чьи деньги, на что и надолго ли хватит. Чистые правила — без базы и сети. */
export const MONEY_PROVIDERS = ['openai', 'kimi', 'yandex', 'anthropic', 'openrouter'] as const;
export type MoneyProvider = (typeof MONEY_PROVIDERS)[number];
export const PROVIDER_TITLE: Record<MoneyProvider, string> = {
  openai: 'OpenAI', kimi: 'Kimi', yandex: 'Yandex', anthropic: 'Anthropic', openrouter: 'OpenRouter',
};
export type Purpose = 'bot' | 'loops' | 'meetings' | 'checks' | 'other';
export const PURPOSES: Purpose[] = ['bot', 'loops', 'meetings', 'checks', 'other'];

/** Предупреждаем, когда осталось меньше двух дней; снимаем — когда снова больше трёх (не мигать на границе). */
export const LOW_DAYS = 2;
export const LOW_CLEAR_DAYS = 3;
export const CHECKS_DEFAULT_USD = 2;

/** Поставщик по модели, которая ответила. Заглушка денег не стоит — null. */
export function providerOfModel(model: string): MoneyProvider | null {
  if (!model || isMockModel(model)) return null;
  if (/^yandex/i.test(model)) return 'yandex';
  if (/^kimi/i.test(model)) return 'kimi';
  if (model.includes('/')) return 'openrouter';
  if (/^claude/i.test(model)) return 'anthropic';
  // поиск в интернете (tavily, chromium) — не языковая модель, у него свой счёт
  return /^(?:gpt|chatgpt|whisper|tts|text-embedding|o\d)/i.test(model) ? 'openai' : null;
}

export function purposeOf(feature: string, purpose?: string | null): Purpose {
  if (purpose === 'check' || feature === 'sandbox_run' || feature === 'meeting_analyze_sandbox') return 'checks';
  if (feature.startsWith('anthill_')) return 'bot';
  if (feature === 'agent_loops') return 'loops';
  if (feature.startsWith('meeting_')) return 'meetings';
  return 'other';
}

/** Стоимость строки: у звука она записана сразу, у текста — по прайсу и числу токенов. */
export const rowUsd = (r: { model: string; input: number; output: number; stored: number; cached?: number; hour?: number }): number =>
  r.stored + estimateCost(r.model, r.input, r.output, { read: r.cached, hour: r.hour });

/** Сообщение поставщика «деньги кончились». Обычный предел частоты запросов сюда не относится. */
export const isMoneyError = (msg: string): boolean =>
  /insufficient[_ ](?:quota|balance|funds)|no credits|exceeded[_ ](?:your[_ ])?current[_ ]quota|credit balance is too low|check your plan and billing|HTTP 402\b/i.test(msg);

export function daysLeft(leftUsd: number, perDayUsd: number): number | null {
  if (leftUsd <= 0) return 0;
  return perDayUsd > 0 ? leftUsd / perDayUsd : null;
}

/** Что сделать с предупреждением «скоро кончатся»: открыть, снять или не трогать. */
export function lowMove(days: number | null, open: boolean): 'open' | 'close' | 'keep' {
  if (!open) return days !== null && days < LOW_DAYS ? 'open' : 'keep';
  return days === null || days > LOW_CLEAR_DAYS ? 'close' : 'keep';
}

/** #5672: сколько можно не знать остаток, прежде чем сказать об этом владельцам. */
export const UNKNOWN_AFTER_MS = 60 * 60_000;

/** Последний ответ поставщика об остатке; failSince — с какого времени узнать не получается. */
export interface SeenBalance { usd?: number; at?: string; failSince?: string }
export const unknownTooLong = (s: SeenBalance | null, now = Date.now()): boolean =>
  !!s?.failSince && now - Date.parse(s.failSince) >= UNKNOWN_AFTER_MS;

export interface SpendConfig {
  checksDailyUsd: number;
  /** Остаток, который владелец ввёл сам (поставщик его не отдаёт), и когда. */
  balances: Partial<Record<MoneyProvider, { usd: number; at: string }>>;
}
export function normalizeSpend(v: unknown): SpendConfig {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const limit = Number(o.checksDailyUsd ?? NaN);
  const balances: SpendConfig['balances'] = {};
  const b = (o.balances && typeof o.balances === 'object' ? o.balances : {}) as Record<string, { usd?: unknown; at?: unknown } | null>;
  for (const p of MONEY_PROVIDERS) {
    const x = b[p];
    if (x && Number.isFinite(Number(x.usd)) && !Number.isNaN(Date.parse(String(x.at)))) balances[p] = { usd: Number(x.usd), at: String(x.at) };
  }
  return { checksDailyUsd: Number.isFinite(limit) && limit >= 0 ? limit : CHECKS_DEFAULT_USD, balances };
}
