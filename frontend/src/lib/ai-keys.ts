import { navigate } from './router';

const KEY = 'teamcrm.integrationsTab';

/** #5494 п. 4: «Настройки → Интеграции» из подсказок про ИИ — сразу на вкладку с ключами. */
export function openAiKeys(): void {
  try { sessionStorage.setItem(KEY, 'ai'); } catch { /* приватное окно — откроется первая вкладка */ }
  navigate({ section: 'settings', tab: 'integrations' });
}

/** Просили ли открыть вкладку ключей; просьба одноразовая. #5705: кнопка письма ведёт на /settings/integrations?tab=ai. */
export function wantsAiKeys(): boolean {
  if (new URLSearchParams(window.location.search).get('tab') === 'ai') return true;
  try { const on = sessionStorage.getItem(KEY) === 'ai'; if (on) sessionStorage.removeItem(KEY); return on; } catch { return false; }
}
