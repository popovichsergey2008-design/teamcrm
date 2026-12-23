import { wall } from '../lib/app-tz';
import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { Button } from './ui/button';
import { promptText } from './ui/dialog';
import { api, ApiError, TeamPresence } from '../lib/api';
import { getSocket } from '../lib/socket';
import { toastSaved } from '../lib/notifications';
import { clock } from '../lib/region';

const hm = (iso: string | null) => {
  if (!iso) return '';
  const d = wall(iso);
  return clock(d.getHours(), d.getMinutes());
};

/**
 * «Умный щит» в личной переписке (ТЗ-16, п. 53): собеседник в глубоком фокусе —
 * над полем ввода честно сказано, что сообщение придёт без звука, и есть «Постучать
 * срочно» для того, что правда не ждёт. Писать это не мешает.
 */
export function DeepFocusGuard({ peerId, peerName }: { peerId: string; peerName: string }) {
  const [p, setP] = useState<TeamPresence | null>(null);
  const [knocked, setKnocked] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let alive = true;
    setKnocked(false);
    api.teamPulseOne(peerId).then((r) => { if (alive) setP(r); }).catch(() => undefined);
    const socket = getSocket();
    const onUpdate = (u: TeamPresence) => { if (String(u.userId) === String(peerId)) setP(u); };
    socket.on('presence.updated', onUpdate);
    return () => { alive = false; socket.off('presence.updated', onUpdate); };
  }, [peerId]);

  if (!p || p.status !== 'deep_focus') return null;
  const first = peerName.split(' ')[0] || peerName;

  const knock = async () => {
    const reason = await promptText({
      title: `Срочно связаться: ${first}`,
      description: 'Пробивает тишину фокуса одним заметным сигналом. Один раз на весь фокус — только по-настоящему срочное.',
      placeholder: 'Кратко: что случилось — без причины не отправится',
      confirmLabel: 'Отправить',
      singleLine: true,
    });
    if (reason === null) return;
    // #4787, п. 12: при срочном обращении отправитель указывает причину
    if (!reason.trim()) { toastSaved('Напишите причину', 'Срочное обращение отправляется только с причиной'); return; }
    setBusy(true);
    try {
      await api.knock(peerId, reason || undefined);
      setKnocked(true);
      toastSaved('Отправлено', `${first} увидит это сразу`);
    } catch (e) {
      toastSaved('Не получилось', e instanceof ApiError ? e.message : 'Попробуйте ещё раз');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tv2-callout" role="status" style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', margin: '0 0 8px' }}>
      <Icon name="target" size={15} />
      <span style={{ flex: 1, minWidth: 200 }}>
        {/* #4891, п. 9: «Константин в фокусе до 15:30 — сообщение придёт после. Срочно?» */}
        {first} в фокусе{p.until ? ` до ${hm(p.until)}` : ''}{p.focusTasks?.length ? ` · ${p.focusTasks.map((t) => `#${t.id}`).join(', ')}` : ''} — сообщение придёт после. Срочно?
      </span>
      {knocked
        ? <span className="dim">Срочное обращение отправлено</span>
        : <Button variant="outline" size="sm" disabled={busy} onClick={() => void knock()}><Icon name="hand" size={14} /> Срочно</Button>}
    </div>
  );
}
