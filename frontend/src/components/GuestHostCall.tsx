import { useEffect, useState } from 'react';
import { getSocket } from '../lib/socket';
import { showNotification } from '../lib/notifications';
import { playKnock, playMessageChime } from '../lib/sound';

export interface HostCall {
  kind: 'waiting' | 'soon';
  linkId: string;
  roomId: string;
  label: string | null;
  guestName: string | null;
  title: string;
  body: string;
}

/**
 * «Гость ждёт в созвоне» и «скоро встреча с гостем — откройте комнату».
 *
 * Впустить гостя может только сотрудник, который уже сидит в комнате, а стук слышат
 * лишь те, кто внутри. Поэтому сервер зовёт автора ссылки сам, и зов должен дожить
 * до ответа: всплывашка гаснет через шесть секунд, а гость за дверью ждёт дольше.
 * Карточка висит, пока не нажали «Войти» или «Позже».
 */
export function useGuestHostCalls(enabled: boolean): { call: HostCall | null; dismiss: () => void } {
  const [call, setCall] = useState<HostCall | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const socket = getSocket();
    const on = (p: HostCall) => {
      setCall(p);
      // ждущий гость — стук, как в комнате; напоминание заранее — обычный сигнал
      if (p.kind === 'waiting') playKnock(); else playMessageChime();
      showNotification(p.title, p.body, undefined, { web: true }); // гость ждёт — это не спам (#5023)
    };
    socket.on('meet.guest-call-host', on);
    return () => { socket.off('meet.guest-call-host', on); };
  }, [enabled]);

  return { call, dismiss: () => setCall(null) };
}
