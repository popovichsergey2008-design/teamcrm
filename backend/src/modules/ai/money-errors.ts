import type { MoneyProvider } from './ai-spend-rules';
import { isMoneyError } from './ai-spend-rules';

/** #5618: поставщик ответил «денег нет» — сообщаем тому, кто предупреждает владельцев платформы. */
type Listener = (provider: MoneyProvider, key: string, message: string) => void;
let listener: Listener | null = null;
export const onMoneyError = (fn: Listener | null): void => { listener = fn; };
export function noteMoneyError(provider: MoneyProvider | null, key: string | null | undefined, message: string): void {
  if (!provider || !key || !listener || !isMoneyError(message)) return;
  try { listener(provider, key, message); } catch { /* предупреждение не должно мешать ответу */ }
}
export function providerOfUrl(url: string): MoneyProvider | null {
  if (url.includes('api.openai.com')) return 'openai';
  if (url.includes('openrouter.ai')) return 'openrouter';
  if (url.includes('moonshot')) return 'kimi';
  if (url.includes('anthropic.com')) return 'anthropic';
  return url.includes('yandex') ? 'yandex' : null;
}
