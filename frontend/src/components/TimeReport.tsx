import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { ApiError, request, tokens } from '../lib/api';
import { apiUrl } from '../lib/origin';
import { platform } from '../platform';
import { OptionSelect } from './ui/option-select';

type Group = 'user' | 'project' | 'task' | 'tag' | 'client';
interface Report {
  group: Group; from: string; to: string; team: boolean; totalSec: number; totalHours: number; entries: number;
  rows: { key: string; label: string; sec: number; hours: number; tasks: number; people: number }[];
}
const GROUPS: { key: Group; label: string }[] = [
  { key: 'user', label: 'По сотрудникам' }, { key: 'project', label: 'По проектам' }, { key: 'task', label: 'По задачам' },
  { key: 'tag', label: 'По тегам' }, { key: 'client', label: 'По клиентам' },
];
const hm = (sec: number) => { const h = Math.floor(sec / 3600); const m = Math.round((sec % 3600) / 60); return `${h} ч ${String(m).padStart(2, '0')} мин`; };

/**
 * #5406: отчёт «Время» — часы по таймеру задач за период с группировкой и выгрузкой.
 * Сотрудник видит своё время, руководитель и владелец — команду (сервер всё равно не отдаст чужое).
 */
export function TimeReport({ from, to, projectId, userId, canManage }: { from: string; to: string; projectId?: string; userId?: string; canManage: boolean }) {
  const [group, setGroup] = useState<Group>(canManage ? 'user' : 'project');
  const [r, setR] = useState<Report | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<'' | 'xlsx' | 'csv'>('');
  const [err, setErr] = useState('');
  const params = () => new URLSearchParams({ from, to, group, ...(projectId ? { projectId } : {}), ...(userId ? { userId } : {}) });

  useEffect(() => {
    if (!from || !to || from > to) { setR(null); return; }
    let alive = true;
    setLoading(true); setErr('');
    const t = window.setTimeout(() => {
      request<Report>('GET', `/reports/time?${params()}`)
        .then((x) => { if (alive) setR(x); })
        .catch((e) => { if (alive) { setR(null); setErr(e instanceof ApiError ? e.message : 'Не удалось посчитать время'); } })
        .finally(() => { if (alive) setLoading(false); });
    }, 250);
    return () => { alive = false; window.clearTimeout(t); };
  }, [from, to, group, projectId, userId]); // eslint-disable-line react-hooks/exhaustive-deps

  const download = async (format: 'xlsx' | 'csv') => {
    setBusy(format); setErr('');
    try {
      const res = await fetch(apiUrl(`/api/reports/time/export?${params()}&format=${format}`), { headers: tokens.access ? { Authorization: `Bearer ${tokens.access}` } : {} });
      if (!res.ok) { const b = await res.json().catch(() => null); throw new ApiError(b?.error?.code ?? 'INTERNAL', b?.error?.message ?? `Не удалось выгрузить (${res.status})`); }
      await platform.filesystem.save(`Время ${from}–${to}.${format}`, await res.blob());
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не удалось выгрузить'); } finally { setBusy(''); }
  };

  const max = Math.max(1, ...(r?.rows.map((x) => x.sec) ?? [1]));
  return (
    <div style={{ display: 'grid', gap: 10 }}>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <OptionSelect className="input" value={group} onChange={(e) => setGroup(e.target.value as Group)} aria-label="Группировка">
          {GROUPS.filter((g) => canManage || g.key !== 'user').map((g) => <option key={g.key} value={g.key}>{g.label}</option>)}
        </OptionSelect>
        {r && <b>Итого: {hm(r.totalSec)}</b>}
        {r && !r.team && <span className="dim"><Icon name="user" size={13} /> только ваше время</span>}
      </div>
      {loading && !r && <div className="dim">Считаю…</div>}
      {r && !r.rows.length && <div className="dim">За этот период по таймеру задач времени нет.</div>}
      {r && r.rows.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, opacity: loading ? 0.6 : 1 }}>
          <thead><tr className="dim" style={{ textAlign: 'left' }}>
            <th style={{ padding: '4px 6px' }}>{({ user: 'Сотрудник', project: 'Проект', task: 'Задача', tag: 'Тег', client: 'Клиент' } as const)[r.group]}</th>
            <th style={{ padding: '4px 6px', width: '40%' }} />
            <th style={{ padding: '4px 6px', textAlign: 'right' }}>Часы</th>
            <th style={{ padding: '4px 6px', textAlign: 'right' }}>Задач</th>
          </tr></thead>
          <tbody>
            {r.rows.slice(0, 100).map((x) => (
              <tr key={x.key} style={{ borderTop: '1px solid var(--border)' }}>
                <td style={{ padding: '5px 6px' }}>{x.label}</td>
                <td style={{ padding: '5px 6px' }}><div style={{ height: 8, borderRadius: 4, background: 'var(--accent)', width: `${Math.max(2, (x.sec / max) * 100)}%` }} /></td>
                <td style={{ padding: '5px 6px', textAlign: 'right', whiteSpace: 'nowrap' }}>{String(x.hours).replace('.', ',')}</td>
                <td style={{ padding: '5px 6px', textAlign: 'right' }}>{x.tasks}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {err && <div className="error-text">{err}</div>}
      <div className="reports-actions">
        <button className="ui-btn ui-btn-primary ui-btn-md" disabled={!r || !r.rows.length || !!busy} onClick={() => void download('xlsx')}>
          <Icon name="download" size={16} /> {busy === 'xlsx' ? 'Собираю…' : 'Скачать Excel'}
        </button>
        <button className="ui-btn ui-btn-outline ui-btn-md" disabled={!r || !r.rows.length || !!busy} onClick={() => void download('csv')}>
          {busy === 'csv' ? 'Собираю…' : 'CSV'}
        </button>
        <span className="dim">В Excel — итоги и все отрезки времени</span>
      </div>
    </div>
  );
}
