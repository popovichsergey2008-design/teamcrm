/**
 * Профиль с прошлого открытия (#5435) — с него приложение рисуется, пока отвечает сервер.
 *
 * #5594: настройки, сохранённые по ходу работы («обучение пройдено», «знакомство: шаг 2»),
 * сразу кладём и сюда. Раньше в браузере оставался профиль на момент входа: обновил страницу —
 * и всё уже показанное начиналось заново.
 */
const ME_KEY = 'teamcrm.me';
type Me = { id: string | number; uiPrefs?: object };
let over: { id: string; prefs: object } | null = null;

export function readMe<T>(): T | null {
  try { return JSON.parse(localStorage.getItem(ME_KEY) || 'null') as T | null; } catch { return null; }
}
export function keepMe(user: Me): void {
  const mine = over && over.id === String(user.id) ? over.prefs : null;
  try { localStorage.setItem(ME_KEY, JSON.stringify(mine ? { ...user, uiPrefs: { ...user.uiPrefs, ...mine } } : user)); } catch { /* приватный режим */ }
}
export function keepPrefs(prefs: object): void {
  const me = readMe<Me>();
  if (!me) return;
  over = { id: String(me.id), prefs: { ...(over?.id === String(me.id) ? over.prefs : {}), ...prefs } };
  keepMe(me);
}
export function forgetMe(): void {
  over = null;
  try { localStorage.removeItem(ME_KEY); } catch { /* приватный режим */ }
}
