import { useEffect } from 'react';
import { api } from '../lib/api';
import { showNotification, showToast } from '../lib/notifications';
import { getSocket } from '../lib/socket';
import { navigate, parsePath } from '../lib/router';
import { playMessageChime } from '../lib/sound';
import { platform, isNativeShell } from '../platform';
import { setCenterUnread } from '../lib/notification-center';
import { isPersonalEvent, quietFor } from '../lib/quiet';

const CURSOR_KEY = 'teamcrm.inbox-cursor';
/** Оболочка сообщает о push, пришедшем при открытом приложении. */
export const PUSH_FOREGROUND_EVENT = 'teamcrm:push-foreground';

/**
 * Ящик уведомлений — правда, push — сигнал (ТЗ-9, волна 4).
 *
 * При старте, при возврате в приложение и по каждому push (в том числе пришедшему в
 * открытое приложение) телефон спрашивает сервер «что было после моей последней
 * записи». Так событие не теряется, даже если push не дошёл. Новое показываем
 * всплывашками (не больше трёх — остальное на значке), значок = непрочитанное.
 */
export function useMobileInbox(signedIn: boolean): void {
  useEffect(() => {
    if (!signedIn || !isNativeShell()) return;
    let alive = true;
    let busy = false;
    const sync = async () => {
      if (busy) return;
      busy = true;
      try {
        const cursor = localStorage.getItem(CURSOR_KEY);
        const r = await api.mobileNotifications(cursor);
        if (!alive) return;
        if (r.cursor) localStorage.setItem(CURSOR_KEY, r.cursor);
        platform.notifications.setBadge(r.unread);
        // шторка — только о непрочитанном: прочитанное в любом месте исчезает и оттуда (#1531)
        platform.notifications.prune(r.unread > 0 ? (r.unreadItems ?? []) : null);
        // без курсора это первый запуск: не заваливать человека всей историей
        // #4807 §6.5, п. 4: в глубоком фокусе — без всплывашек и звука, только значок
        const fresh = cursor ? r.items.filter((it) => !quietFor({ personal: isPersonalEvent(it.eventKey) })) : [];
        for (const it of fresh.slice(-3)) {
          // приложение свёрнуто — всплывашку никто не увидит: в центр уведомлений ОС (волна 12)
          if (document.hidden) showNotification(it.title, it.body, () => openInboxItem(it.id, it.open ?? it.path ?? undefined), { key: it.path ?? undefined, personal: isPersonalEvent(it.eventKey) });
          else showToast({ title: it.title, body: it.body, section: 'inbox', inboxPath: it.open ?? it.path ?? undefined, inboxId: it.id, personal: isPersonalEvent(it.eventKey) });
        }
        if (fresh.length) playMessageChime();
      } catch { /* нет сети — догоним в следующий раз */ }
      finally { busy = false; }
    };
    void sync();
    const onVisible = () => { if (document.visibilityState === 'visible') void sync(); };
    const onPush = () => { void sync(); };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener(PUSH_FOREGROUND_EVENT, onPush);
    // Сервер положил запись в ящик — говорит об этом по сокету: пока процесс жив, push не нужен.
    const socket = getSocket();
    socket.on('inbox.item', onPush);
    // прочитал переписку на любом устройстве — значок пересчитываем сразу (#1538)
    socket.on('inbox.read', onPush);
    return () => {
      alive = false;
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener(PUSH_FOREGROUND_EVENT, onPush);
      socket.off('inbox.item', onPush);
      socket.off('inbox.read', onPush);
    };
  }, [signedIn]);
}

/**
 * Щелчок по уведомлению: отметить прочитанным ЕГО и перейти.
 *
 * Раньше гасилось всё «до него» — пока ящик был лишь шторкой телефона, это было
 * одно и то же. В центре уведомлений (#4655) щелчок по свежей всплывашке не должен
 * молча прочитывать за человека десяток старых записей, которых он не видел.
 */
export function openInboxItem(id: string | undefined, path: string | undefined): void {
  if (id) void api.notificationsRead([id]).then((r) => setCenterUnread(r.unread)).catch(() => undefined);
  if (path) openPath(path);
}

/** Открыть адрес из уведомления или ссылки: `?m=` — сообщение, `?event=` — встреча (#5661), остальное — раздел. */
export function openPath(path: string): void {
  if (/^\/(?!\/)/.test(path)) navigate(path.includes('?') ? path : parsePath(path));
}