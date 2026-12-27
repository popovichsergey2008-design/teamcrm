import { Icon } from './Icon';
import type { HostCall } from './GuestHostCall';

/** Сама карточка — отдельным куском: гость ждёт редко, в первый экран её не везём. */
export function GuestHostCallCard({ call, onJoin, onDismiss }: {
  call: HostCall;
  onJoin: (roomId: string) => void;
  onDismiss: () => void;
}) {
  return (
    <div className={`guest-host-call ${call.kind === 'waiting' ? 'is-waiting' : ''}`} role="alert">
      <Icon name={call.kind === 'waiting' ? 'bell' : 'calendar'} size={20} />
      <div className="guest-host-call-text">
        <div className="guest-host-call-title">{call.title}</div>
        <div className="dim">{call.body}</div>
      </div>
      <div className="guest-host-call-actions">
        <button className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => { onJoin(call.roomId); onDismiss(); }} autoFocus>
          <Icon name="phone" size={14} /> Войти
        </button>
        <button className="ui-btn ui-btn-ghost ui-btn-sm" onClick={onDismiss}>Позже</button>
      </div>
    </div>
  );
}
