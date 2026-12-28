import { useEffect, useState } from 'react';
import { api } from '../../lib/api';
import { connectGoogle, google, GoogleStatus } from '../../lib/google';
import { useAuth } from '../../state/auth';
import { Icon } from '../Icon';
import './link-cards.css';

const LATER_KEY = 'qevo.driveHint.later';
const LATER_MS = 7 * 86_400_000;
const later = () => { try { return Number(localStorage.getItem(LATER_KEY) ?? 0) > Date.now(); } catch { return false; } };

// одно на вкладку: статус подключения спрашиваем только когда в переписке есть ссылка на Диск
let asked: Promise<GoogleStatus | null> | null = null;
let closed = false;

/**
 * #1293: под последней ссылкой на Google Диск QEVO-бот предлагает подключить Диск. Видит только
 * сам человек; подключил, нажал «Не сейчас» (на неделю) или «Больше не спрашивать» — не показываем.
 */
export default function DriveHint() {
  const { user } = useAuth();
  const never = !!user?.uiPrefs?.driveHint?.never;
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  useEffect(() => {
    if (closed || never || later()) return;
    let alive = true;
    asked ??= google.status().catch(() => { asked = null; return null; });
    void asked.then((s) => { if (alive && !closed && s?.configured && !(s.account?.drive && s.account.status === 'active')) setShow(true); });
    return () => { alive = false; };
  }, [never]);
  if (!show) return null;

  const hide = () => { closed = true; setShow(false); };
  const connect = () => {
    setBusy(true); setErr('');
    asked = null; // в приложении вход идёт в отдельном браузере — после возврата спросим заново
    connectGoogle('drive').catch(() => setErr('Google не открылся. Попробуйте ещё раз.')).finally(() => setBusy(false));
  };
  const notNow = () => { try { localStorage.setItem(LATER_KEY, String(Date.now() + LATER_MS)); } catch { /* скроется до перезагрузки */ } hide(); };
  const stop = () => { hide(); void api.saveUiPrefs({ driveHint: { never: true } }).catch(() => undefined); };
  return (
    <div className="lc-card lc-drive" role="note">
      <div className="lc-meta"><Icon name="eye" size={13} /> <span>Видно только вам</span></div>
      <div><b>QEVO-бот</b></div>
      <div>Это ссылка на Google Диск. Подключите свой Диск — и сможете прикреплять файлы с него к задачам, проектам и встречам, не выходя из QEVO.</div>
      <div className="lc-actions">
        <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" disabled={busy} onClick={connect}>Подключить</button>
        <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={notNow}>Не сейчас</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={stop}>Больше не спрашивать</button>
      </div>
      {err && <div className="lc-err" role="alert">{err}</div>}
    </div>
  );
}
