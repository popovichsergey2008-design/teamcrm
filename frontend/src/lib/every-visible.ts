/**
 * #5435 п. 3: опрос сервера — только пока экран на виду.
 *
 * Приложение, просто открытое на телефоне, раньше каждые 15–60 секунд спрашивало сервер
 * о созвонах, дежурных, повестке встреч — и в фоне тоже: садилась батарея, уходил трафик.
 * Здесь: в фоне не ходим; вернулись на экран — один раз сверяемся сразу. Возвращает отписку.
 */
export function everyVisible(fn: () => void, ms: number): () => void {
  const tick = () => { if (!document.hidden) fn(); };
  const t = window.setInterval(tick, ms);
  const onVis = () => { if (!document.hidden) fn(); };
  document.addEventListener('visibilitychange', onVis);
  return () => { window.clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
}
