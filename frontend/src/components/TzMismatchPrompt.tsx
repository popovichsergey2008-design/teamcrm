import { useState } from 'react';
import { api } from '../lib/api';
import { deviceTimeZone } from '../lib/app-tz';
import { en } from '../lib/locale';
import { useAuth } from '../state/auth';
import './qa-switch.css';

const KEEP = 'qevo.tz.keep';

/**
 * #5525: полоса над разделом, в потоке страницы, — окна, чат и кнопки она не закрывает ни на одном
 * экране (раньше висела поверх внизу и закрывала «Создать задачу» и поле сообщения).
 * #5419 п. 4: пояс устройства не совпадает с поясом профиля — один раз спрашиваем, сменить ли
 * его в профиле. Без ответа пояс не меняется. После «Оставить» молчим, пока пояс устройства
 * снова не изменится (запоминаем, при каком поясе устройства ответили).
 */
export default function TzMismatchPrompt() {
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
    <div className="qa-bar" role="status" aria-label={en('Часовой пояс', 'Time zone')}>
      <span className="qa-bar-text">
        {en(`На устройстве другой часовой пояс (${name}). Сменить в профиле?`, `Your device is in a different time zone (${name}). Update your profile?`)}
      </span>
      <button type="button" className="qa-bar-back" disabled={busy} onClick={() => void update()}>{en('Сменить', 'Update')}</button>
      <button type="button" className="qa-bar-back" disabled={busy} onClick={keep}>{en('Оставить', 'Keep')}</button>
    </div>
  );
}
