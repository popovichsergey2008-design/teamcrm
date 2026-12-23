import { navigate } from './router';

const KEY = 'teamcrm.integrationsTab';

/** #5494 п. 4: «Настройки → Интеграции» из подсказок про ИИ — сразу на вкладку с ключами. */
export function openAiKeys(): void {
  try { sessionStorage.setItem(KEY, 'ai'); } catch { /* приватное окно — откроется первая вкладка */ }
  navigate({ section: 'settings', tab: 'integrations' });
}

/** Просили ли открыть вкладку ключей; просьба одноразовая. */
export function wantsAiKeys(): boolean {
  try { const on = sessionStorage.getItem(KEY) === 'ai'; if (on) sessionStorage.removeItem(KEY); return on; } catch { return false; }
}
