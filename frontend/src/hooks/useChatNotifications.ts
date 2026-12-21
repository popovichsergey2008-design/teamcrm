import { everyVisible } from '../lib/every-visible';
import { useCallback, useEffect, useRef, useState } from 'react';
import { dmPushOn } from '../lib/device-prefs';
import { isNativeShell } from '../platform';
import { quietFor } from '../lib/quiet';
import { loadChats, markChatReadLocal, setChatsViewer, subscribeChats, type FeedChat } from '../lib/chats-feed';
import { getSocket } from '../lib/socket';
import { CHATS_CHANGED, notifySeen, setTitleUnread, showNotification, showToast } from '../lib/notifications';
import { playMessageChime } from '../lib/sound';

/**
 * Непрочитанные сообщения на уровне всего приложения.
 *
 * Живёт в App, а не на странице чатов: иначе о сообщении узнавали бы, только пока
 * раздел «Чаты» открыт, — то есть ровно тогда, когда уведомление и не нужно.
 *
 * @param meId кто я — о собственных сообщениях не уведомляем
 * @param openChatId чат, открытый прямо сейчас — по нему уведомление не показываем
 */
export function useChatNotifications(enabled: boolean, meId: string | null, openChatId: string | null, onOpenChats: (chatId?: string, threadId?: string) => void) {
  const [unread, setUnread] = useState(0);
  /** Режим уведомлений по чатам — из списка: тихие чаты не звучат и не считаются в панели. */
  const kinds = useRef<Map<string, string>>(new Map());
  const modes = useRef<Map<string, string>>(new Map());
  // в колбэке сокета нужны свежие значения, но пересоздавать подписку на каждый чат не хочется
  const openRef = useRef(openChatId);
  const meRef = useRef(meId);
  const openChats = useRef(onOpenChats);
  useEffect(() => { openRef.current = openChatId; }, [openChatId]);
  useEffect(() => { meRef.current = meId; }, [meId]);
  // общий список чатов правит счётчики сам — ему тоже надо знать, кто я и что открыто
  useEffect(() => { setChatsViewer(meId, openChatId); }, [meId, openChatId]);
  useEffect(() => { openChats.current = onOpenChats; }, [onOpenChats]);

  // счётчик — из общего списка чатов (lib/chats-feed): он сам правится на каждое сообщение
  const recount = useCallback((chats: FeedChat[]) => {
    modes.current = new Map(chats.map((c) => [String(c.id), String(c.notify ?? 'all')]));
    kinds.current = new Map(chats.map((c) => [String(c.id), String(c.kind ?? '')]));
    // «none» — тихий чат: непрочитанное у него своё, а панель молчит
    setUnread(chats.reduce((sum, c) => sum + (c.notify === 'none' ? 0 : (Number(c.unread) || 0)), 0));
  }, []);
  const refresh = useCallback(() => {
    if (enabled) loadChats().catch(() => undefined); // сеть моргнула — счётчик обновится следующим событием
  }, [enabled]);

  useEffect(() => {
    if (!enabled) { setUnread(0); setTitleUnread(0); return; }
    refresh();

    const socket = getSocket();
    const onMessage = (p: { chatId: string; message: { id?: string | number; author_id: string | null; author_name: string | null; body: string; file_name?: string | null; thread_root_id?: string | null }; mentionIds?: string[] }) => {
      const m = p.message;
      // Настройка чата: «выключено» — тишина, «только упоминания» — звучит, лишь если позвали меня.
      const mode = modes.current.get(String(p.chatId)) ?? 'all';
      if (mode === 'none') return;
      if (mode === 'mentions' && !(p.mentionIds ?? []).map(String).includes(String(meRef.current ?? ''))) return;
      if (!m.author_id) return; // системные строки — не сообщение, тревожить нечем
      /*
        Своё сообщение уведомлением не возвращается.
        
        Событие приходит всем участникам чата, отправителю в том числе, и проверки
        «чат открыт» не хватало: стоило после отправки уйти в другую вкладку или
        свернуть окно (`document.hidden`), и человек получал звонок о собственном
        сообщении.
      */
      if (meRef.current && String(m.author_id) === String(meRef.current)) return;
      if (String(p.chatId) === String(openRef.current) && !document.hidden) return;
      const title = m.author_name ?? 'Новое сообщение';
      const body = m.body?.trim() || (m.file_name ? `Файл: ${m.file_name}` : 'Вложение');
      // Показываем сразу двумя способами: системное уведомление видно и при свёрнутом
      // окне, но требует разрешения; своё — работает всегда, пока вкладка открыта.
      const threadId = m.thread_root_id ? String(m.thread_root_id) : undefined;
      // #4782, п. 8: личное (упоминание, личный чат) пробивается в «Занят» и «Быстрых ответах»
      const personal = kinds.current.get(String(p.chatId)) === 'dm'
        || (p.mentionIds ?? []).map(String).includes(String(meRef.current ?? ''));
      if (quietFor({ personal })) return;
      // #4710: щелчок по системному уведомлению ведёт в сам чат (и ветку), а не в общий список.
      // #5023: в браузере системное уведомление — только о ЛИЧНОМ сообщении, только когда QEVO
      // не на экране (другая вкладка, свёрнуто) и если человек его не выключил; на экране
      // хватает своей всплывашки. В приложении на телефоне — как было.
      const away = document.hidden || !document.hasFocus();
      const isDm = kinds.current.get(String(p.chatId)) === 'dm';
      if (isNativeShell() || (isDm && away && dmPushOn())) {
        // тег = сообщение: две открытые вкладки QEVO показывают ОДНО уведомление; путь — для щелчка из Центра уведомлений
        showNotification(title, body, () => openChats.current(String(p.chatId), threadId), {
          personal, web: true, tag: m.id != null ? `qevo-msg-${m.id}` : undefined,
          path: threadId ? `/chat/${p.chatId}/thread/${threadId}` : `/chat/${p.chatId}`,
        });
      }
      showToast({ title, body, chatId: String(p.chatId), threadId, personal });
      playMessageChime();
    };

    // новый/удалённый чат и своё «прочитано» (#1531) общий список перечитывает сам
    const unsub = subscribeChats(recount);
    socket.on('chat.message', onMessage);
    // #4832: чат прочитан где угодно (телефон, другая вкладка, «Прочитать все») — всплывашки о нём гаснут и здесь
    const onSeenElsewhere = (p: { chatId?: string }) => { if (p?.chatId) { markChatReadLocal(String(p.chatId)); notifySeen({ chatId: String(p.chatId) }); } };
    socket.on('chat.seen', onSeenElsewhere);
    window.addEventListener(CHATS_CHANGED, refresh);
    // страховка на случай пропущенного события: раз в минуту сверяемся с сервером
    const stopPoll = everyVisible(refresh, 60_000); // #5435 п. 3: в фоне не ходим

    return () => {
      socket.off('chat.message', onMessage);
      socket.off('chat.seen', onSeenElsewhere);
      unsub();
      window.removeEventListener(CHATS_CHANGED, refresh);
      stopPoll();
    };
  }, [enabled, refresh, recount]);

  useEffect(() => { setTitleUnread(unread); }, [unread]);
  // уходя со страницы, возвращаем обычный заголовок
  useEffect(() => () => setTitleUnread(0), []);

  return { unread, refresh };
}
