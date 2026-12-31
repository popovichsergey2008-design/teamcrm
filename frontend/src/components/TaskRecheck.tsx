import { useState } from 'react';
import { ApiError, request } from '../lib/api';
import { Icon } from './Icon';

type Rep = { id: string; status: 'running' | 'ready' | 'failed' };

/** #5753: «Проверить ещё раз» под итогом ИИ: исполнитель дополнил отчёт — то же сообщение обновится. */
export function Recheck({ taskId }: { taskId: string }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const run = async () => {
    setBusy(true); setNote('');
    try {
      const r = await request<{ report: Rep; unchanged: boolean }>('POST', `/tasks/${taskId}/before-after/recheck`);
      if (r.unchanged) { setNote('Ничего нового с прошлой проверки: допишите отчёт или приложите снимок, файл, ссылку.'); return; }
      let rep = r.report;
      for (let i = 0; rep.status === 'running' && i < 90; i++) {
        await new Promise((ok) => setTimeout(ok, 2000));
        rep = await request<Rep>('GET', `/tasks/${taskId}/before-after/${rep.id}`);
      }
      setNote(rep.status === 'ready' ? 'Проверено, итог обновлён.' : 'Проверить не получилось, попробуйте ещё раз.');
    } catch (e) { setNote(e instanceof ApiError ? e.message : 'Проверить не получилось, попробуйте ещё раз.'); }
    finally { setBusy(false); }
  };
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center', margin: '6px 0' }}>
      <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" disabled={busy} onClick={() => void run()}>
        <Icon name="refresh" size={13} /> {busy ? 'Проверяю…' : 'Проверить ещё раз'}
      </button>
      {note && <span className="dim" role="status">{note}</span>}
    </div>
  );
}
