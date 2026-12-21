import { getSocket } from '../lib/socket';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';

export type NavCounters = {
  focus: { decide: number; today: number };
  /** приглашения на встречи без ответа */
  calendar?: { pending: number };
  radar: { risks: number } | null;
  /** Новое в моих задачах: чужие изменения, которых я ещё не видел. */
  tasks?: { unread: number };
  /** Непрочитанные объявления компании. */
  news?: { unread: number };
  /** #5118 п. 8: дела для кнопки бота; urgent — решение с прошедшим сроком («!»). */
  bot?: { n: number; urgent: { title: string; href: string } | null };
};

const EMPTY: NavCounters = {
  focus: { decide: 0, today: 0 }, calendar: { pending: 0 }, radar: null,
  tasks: { unread: 0 }, news: { unread: 0 }, bot: { n: 0, urgent: null },
};
/** Чаще этого за счётчиками не ходим: перещёлкивание разделов не должно долбить сервер. */
const MIN_INTERVAL_MS = 10_000;
const POLL_MS = 60_000;

/**
 * Счётчики бейджей левой панели.
 *
 * Обновляются от четырёх поводов: смена раздела, возврат во вкладку, свои изменения
 * задач (событие из api) и раз в минуту — чужие изменения приходят только так.
 * Постоянного WS-канала ради трёх чисел не заводим: панель и без того всегда на экране.
 */
export function useNavCounters(enabled: boolean, section: string): NavCounters {
  const [counters, setCounters] = useState<NavCounters>(EMPTY);
  const lastAt = useRef(0);

  const load = useCallback((force = false) => {
    if (!enabled) return;
    const now = Date.now();
    if (!force && now - lastAt.current < MIN_INTERVAL_MS) return;
    lastAt.current = now;
    api.navCounters().then(setCounters).catch(() => undefined); // молча: бейдж — не повод для ошибки на весь экран
  }, [enabled]);

  useEffect(() => { load(); }, [load, section]);

  useEffect(() => {
    if (!enabled) return;
    // мобильный аудит 21.12 (С1): в фоновой вкладке не опрашиваем — вернулись, и «focus» обновит сразу
    const timer = setInterval(() => { if (!document.hidden) load(true); }, POLL_MS);
    // Своё действие обязано отражаться СРАЗУ: открыл задачу — цифра упала. Раньше
    // здесь стоял обычный `load()`, и его глушила защита «не чаще раза в десять
    // секунд» — человек читал задачу, а бейдж гас только через страницу.
    const now = () => load(true);
    const soon = () => load();
    window.addEventListener('teamcrm:tasks-changed', now);
    window.addEventListener('focus', soon);
    // «Новости» (ТЗ-20): зашёл в раздел, нажал «Ознакомился», появился или исчез пост —
    // счётчик меняется сразу, а не через минуту
    window.addEventListener('teamcrm:news-seen', now);
    const socket = getSocket();
    const onFeed = (p: { kind?: string }) => { if (p?.kind === 'created' || p?.kind === 'deleted') load(true); };
    socket.on('feed.changed', onFeed);
    socket.on('feed.seen', now);
    return () => {
      clearInterval(timer);
      window.removeEventListener('teamcrm:tasks-changed', now);
      window.removeEventListener('focus', soon);
      window.removeEventListener('teamcrm:news-seen', now);
      socket.off('feed.changed', onFeed);
      socket.off('feed.seen', now);
    };
  }, [enabled, load]);

  return counters;
}
