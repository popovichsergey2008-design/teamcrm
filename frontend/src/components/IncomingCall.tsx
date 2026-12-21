import { useEffect, useRef, useState } from 'react';
import { quietFor } from '../lib/quiet';
import { inFocusSession, noteMissedCall } from '../hooks/useFocusSession';
import { wsUrl } from '../lib/origin';
import { Icon } from './Icon';
import { tokens } from '../lib/api';
import { startRingtone, stopRingtone } from '../lib/sound';
import { platform } from '../platform';

export interface Incoming {
  meetingId: string;
  callerName: string;
  callerId: string;
}

/**
 * Приём входящих звонков. Держит лёгкое соединение с сигналингом, пока человек
 * в системе: без него позвонить конкретному сотруднику невозможно — он просто
 * не узнает о звонке. В комнату это соединение не входит, только слушает.
 */
export function useIncomingCalls(enabled: boolean, inCall = false): { incoming: Incoming | null; accept: () => string | null; decline: () => void } {
  const [incoming, setIncoming] = useState<Incoming | null>(null);
  const ws = useRef<WebSocket | null>(null);
  // что показано прямо сейчас: обработчик сокета живёт в замыкании и состояния не видит,
  // а погасить нужно ИМЕННО тот звонок, который отменили, а не любой
  const shown = useRef<Incoming | null>(null);
  const show = (call: Incoming | null) => { shown.current = call; setIncoming(call); };
  // уже на другом мите: вызов показываем плашкой, но без звонка — идёт разговор
  const busy = useRef(inCall);
  busy.current = inCall;

  useEffect(() => {
    if (!enabled || !tokens.access) return;
    let closed = false;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const connect = () => {
      if (closed) return;
      const socket = new WebSocket(`${wsUrl('/ws/meet')}?token=${encodeURIComponent(tokens.access ?? '')}`);
      ws.current = socket;
      socket.onmessage = (e) => {
        let msg: any;
        try { msg = JSON.parse(e.data); } catch { return; }
        if (msg.type === 'meet.incoming-call') {
          // #4787, п. 12: в глубоком фокусе обычный звонок не прерывает — он попадёт в сводку
          // после фокуса; срочное проходит через «постучать срочно» по правилам человека
          if (inFocusSession()) {
            noteMissedCall(msg.payload?.caller_name ?? 'Коллега');
            return;
          }
          show({
            meetingId: String(msg.payload?.meeting_id),
            callerName: msg.payload?.caller_name ?? 'Коллега',
            callerId: msg.payload?.caller_id,
          });
          // звонок слышно, даже когда вкладка свёрнута: окно вызова человек попросту не увидит.
          // #4782, п. 8: «На созвоне» и «Обед / перерыв» — окно есть, но без звука
          if (!quietFor() && !busy.current) startRingtone();
          // …а в оболочке свёрнутое приложение ещё и показывает уведомление ОС (волна 12)
          if (document.hidden && !busy.current) void platform.calls.reportIncoming({ id: String(msg.payload?.meeting_id), title: msg.payload?.caller_name ?? 'Коллега', video: false });
        }
        // ответили с другого устройства — гасим окно здесь
        if (msg.type === 'meet.call-answered-elsewhere') { show(null); stopRingtone(); void platform.calls.reportEnded(String(msg.payload?.meeting_id ?? '')); }
        // звонящий передумал и вышел: окно должно закрыться само, а не звенеть в пустоту
        if (msg.type === 'meet.call-cancelled' && shown.current?.meetingId === String(msg.payload?.meeting_id)) {
          show(null);
          stopRingtone();
          void platform.calls.reportEnded(String(msg.payload?.meeting_id));
        }
      };
      // сеть моргнула — переподключаемся, иначе звонки перестанут доходить молча
      socket.onclose = () => { if (!closed) retry = setTimeout(connect, 3000); };
    };
    connect();

    return () => {
      closed = true;
      if (retry) clearTimeout(retry);
      ws.current?.close();
      ws.current = null;
      stopRingtone(); // ушли со страницы или разлогинились — звонить некому
    };
  }, [enabled]);

  const accept = () => {
    const id = incoming?.meetingId ?? null;
    stopRingtone();
    show(null);
    return id;
  };
  const decline = () => {
    stopRingtone();
    if (incoming && ws.current?.readyState === WebSocket.OPEN) {
      ws.current.send(JSON.stringify({
        type: 'meet.decline',
        payload: { meeting_id: incoming.meetingId, caller_id: incoming.callerId, busy: busy.current },
      }));
    }
    show(null);
  };

  return { incoming, accept, decline };
}

/**
 * Входящий звонок — окном по центру экрана, поверх всего.
 *
 * Раньше это была карточка в углу: её пропускали. Звонок — единственное в системе,
 * что нельзя посмотреть потом: через двадцать секунд звонящий кладёт трубку, и от
 * пропущенного вызова остаётся только «я тебе звонил». Поэтому он занимает середину
 * экрана и закрывает собой работу — ровно как звонок на телефоне.
 *
 * Затемнение не закрывает окно и Esc не работает: и то и другое — случайные действия,
 * а у звонка ровно два ответа, оба нажимаются осознанно.
 */
export function IncomingCallDialog({ call, onAccept, onDecline }: {
  call: Incoming; onAccept: () => void; onDecline: () => void;
}) {
  const initials = (call.callerName || '?').trim()[0]?.toUpperCase() ?? '?';
  return (
    <div className="incoming-overlay" role="dialog" aria-modal="true" aria-label={`Звонит ${call.callerName}`}>
      <div className="incoming-call">
        <div className="incoming-avatar" aria-hidden="true">{initials}</div>
        <div className="incoming-who">{call.callerName}</div>
        <div className="incoming-sub"><Icon name="phone" size={14} /> Входящий звонок</div>
        <div className="incoming-actions">
          <button className="ui-btn ui-btn-outline ui-btn-md incoming-accept" onClick={onAccept} autoFocus>
            <Icon name="phone" size={16} /> Принять
          </button>
          <button className="ui-btn ui-btn-outline ui-btn-md incoming-decline" onClick={onDecline}>
            <Icon name="close" size={16} /> Отклонить
          </button>
        </div>
      </div>
    </div>
  );
}

/**
 * Позвали на другой мит, пока человек уже в созвоне. Не окно по центру — оно закрыло бы
 * идущий разговор, — а плашка сверху без звука. «Перейти» выводит из текущего мита и
 * сразу заводит в новый; «Отклонить» — звонящий увидит «Собеседник в другом созвоне».
 */
export function IncomingCallBanner({ call, onAccept, onDecline }: {
  call: Incoming; onAccept: () => void; onDecline: () => void;
}) {
  return (
    // #5446: заметной плашкой — в светлой теме синей, в тёмной зелёной, текст белый (цвета — в app.css)
    <div className="incoming-banner" role="alertdialog" aria-label={`${call.callerName} зовёт на другой мит`} style={{
      position: 'fixed', top: 12, left: '50%', transform: 'translateX(-50%)', zIndex: 2147483000,
      display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', justifyContent: 'center',
      maxWidth: 'calc(100vw - 24px)', padding: '10px 12px', borderRadius: 12,
      boxShadow: '0 8px 28px rgba(0,0,0,.28)',
    }}>
      <Icon name="phone" size={16} />
      <span style={{ fontWeight: 600 }}>{`${call.callerName} зовёт вас на другой мит`}</span>
      <span style={{ display: 'flex', gap: 8 }}>
        <button className="ui-btn ui-btn-sm incoming-banner-btn incoming-accept" onClick={onAccept}>Перейти</button>
        <button className="ui-btn ui-btn-sm incoming-banner-btn incoming-banner-ghost incoming-decline" onClick={onDecline}>Отклонить</button>
      </span>
    </div>
  );
}
