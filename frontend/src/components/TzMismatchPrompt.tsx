import { useState } from 'react';
import { api } from '../lib/api';
import { deviceTimeZone } from '../lib/app-tz';
import { en } from '../lib/locale';
import { useAuth } from '../state/auth';

const KEEP = 'qevo.tz.keep';

/**
 * Стоит над нижним меню телефона, а не поверх него (#5516 п. 1).
 * #5419 п. 4: пояс устройства не совпадает с поясом профиля — один раз спрашиваем, сменить ли
 * его в профиле. Без ответа пояс не меняется. После «Оставить» молчим, пока пояс устройства
 * снова не изменится (запоминаем, при каком поясе устройства ответили).
 */
export function TzMismatchPrompt() {
  const { user, reloadUser } = useAuth();
  const device = deviceTimeZone();
  const [gone, setGone] = useState(false);
  const [busy, setBusy] = useState(false);
  const profile = user?.timezone ?? null;
  let kept: string | null = null;
  try { kept = localStorage.getItem(KEEP); } catch { /* приватный режим */ }
  if (gone || !user || !profile || profile === device || kept === device) return null;
  const keep = () => { try { localStorage.setItem(KEEP, device); } catch { /* ничего */ } setGone(true); };
  const update = async () => {
    setBusy(true);
    try { await api.updateProfile({ timezone: device }); setGone(true); await reloadUser(); }
    catch { setBusy(false); }
  };
  const name = device.replace(/_/g, ' ');
  return (
    <div role="dialog" aria-label={en('Часовой пояс', 'Time zone')}
      style={{ position: 'fixed', left: 0, right: 0, margin: '0 auto', bottom: 'calc(var(--bottom-nav-h, 0px) + 28px)', zIndex: 1200, width: 'min(520px, calc(100vw - 24px))',
        background: 'var(--bg-elev)', color: 'var(--text)', border: '1px solid var(--border-2)', borderRadius: 12,
        boxShadow: '0 8px 28px rgba(0,0,0,.18)', padding: '12px 14px', display: 'flex', gap: 12, alignItems: 'center', flexWrap: 'wrap' }}>
      <span style={{ flex: '1 1 240px', fontSize: 14 }}>
        {en(`На устройстве другой часовой пояс (${name}). Сменить в профиле?`, `Your device is in a different time zone (${name}). Update your profile?`)}
      </span>
      <span style={{ display: 'inline-flex', gap: 8 }}>
        <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy} onClick={() => void update()}>{en('Сменить', 'Update')}</button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={keep}>{en('Оставить', 'Keep')}</button>
      </span>
    </div>
  );
}
