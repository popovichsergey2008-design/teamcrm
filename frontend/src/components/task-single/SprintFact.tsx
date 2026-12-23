import { useEffect, useState } from 'react';
import { en } from '../../lib/locale';
import { ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { ForTask, sprintLabel, sprintsApi, sprintTag } from '../../pages/sprints/sprints-api';

/**
 * #5079, п. 3: поле «Спринт» в карточке — в свободной ячейке справа от «Наблюдатели». Есть
 * только у задач проекта со спринтами: в остальных карточках ничего не меняется. В режиме
 * Scrum рядом — «Оценка» (п. 12.2). Список: текущий, следующий, «Без спринта (бэклог)».
 */
export function SprintFact({ taskId, closed }: { taskId: string; closed: boolean }) {
  const [f, setF] = useState<ForTask | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    void sprintsApi.forTask(taskId).then((r) => { if (alive) setF(r); }).catch(() => undefined);
    return () => { alive = false; };
  }, [taskId]);
  if (!f?.enabled) return null;
  const pick = async (v: string) => {
    setBusy(true);
    try { setF(await sprintsApi.setTaskSprint(taskId, v || null)); window.dispatchEvent(new Event('teamcrm:tasks-changed')); }
    catch (e) { toastSaved('Спринт не поменялся', e instanceof ApiError ? e.message : ''); } finally { setBusy(false); }
  };
  const setPoints = async (v: string) => {
    const n = v === '' ? null : Number(v);
    try { const r = await sprintsApi.setPoints(taskId, n); setF((x) => (x ? { ...x, points: r.points } : x)); } catch (e) { toastSaved('Оценка не сохранилась', e instanceof ApiError ? e.message : ''); }
  };
  const opts = f.options ?? [];
  return (
    <>
      <div className="ts-fact" onClick={(e) => e.stopPropagation()}>
        <div className="ts-lbl">Спринт</div>
        <div className="ts-val">
          <select className="input" style={{ maxWidth: '100%', fontWeight: 600 }} value={f.sprintId ?? ''} disabled={busy || closed} aria-label="Спринт" onChange={(e) => void pick(e.target.value)}>
            {opts.map((o) => <option key={o.id} value={o.id}>{sprintLabel(o)}{sprintTag(o.label, ' · ')}</option>)}
            <option value="">{en('Без спринта (бэклог)', 'Backlog')}</option>
          </select>
        </div>
      </div>
      {f.scrum && f.estimateMode !== 'none' && (
        <div className="ts-fact" onClick={(e) => e.stopPropagation()}>
          <div className="ts-lbl">Оценка{f.estimateMode === 'hours' ? ', ч' : ''}</div>
          <div className="ts-val">
            {f.estimateMode === 'points' ? (
              <select className="input" value={f.points ?? ''} aria-label="Оценка в очках" onChange={(e) => void setPoints(e.target.value)}>
                <option value="">нет</option>
                {(f.scale ?? [1, 2, 3, 5, 8, 13]).map((n) => <option key={n} value={n}>{n}</option>)}
              </select>
            ) : (
              <input className="input" type="number" min={0} max={999} style={{ width: 90 }} defaultValue={f.points ?? ''} aria-label="Оценка в часах" onBlur={(e) => void setPoints(e.target.value)} />
            )}
          </div>
        </div>
      )}
    </>
  );
}
