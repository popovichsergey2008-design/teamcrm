import { useEffect, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { toastSaved } from '../../lib/notifications';
import { navigate } from '../../lib/router';
import { useAuth } from '../../state/auth';
import { dowShort, dueShort, Space, SprintDetail, SprintShort, sprintsApi, sprintWhen } from './sprints-api';
import { EnableSprints } from './EnableSprints';
import { NewSprintDialog } from './SprintDialogs';
import { GoalFirst, needsGoal } from './SprintHelp';
import './sprints.css';

const KEY = 'qevo.sprints.mobile';
const STAGE: Record<string, string> = { work: 'В работе', testing: 'На проверке', review: 'На проверке', approval: 'На согласовании', backlog: 'Новая', todo: 'Новая', new: 'Новая', done: 'Готово' };

/**
 * #5079, п. 9: спринт на телефоне — «Проекты / Спринты» вверху раздела «Проекты». Выбор
 * проекта, блок цели с прогрессом и «Мои задачи в спринте». Экран проекта и доска на
 * телефоне не меняются; перенос задачи в спринт — из карточки задачи (поле «Спринт»).
 */
export function SprintsMobile() {
  const { user } = useAuth();
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [spaceId, setSpaceId] = useState(() => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } });
  const [d, setD] = useState<SprintDetail | null>(null);
  const [err, setErr] = useState('');
  const [enableable, setEnableable] = useState<{ id: string; name: string }[]>([]);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [sprints, setSprints] = useState<SprintShort[]>([]);
  const [adding, setAdding] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    void api.listUsers().then((us: { id: string | number; fullName?: string; full_name?: string; isActive?: boolean }[]) => setUsers(us.filter((u) => u.isActive !== false).map((u) => ({ id: String(u.id), name: u.fullName ?? u.full_name ?? '' })))).catch(() => undefined);
  }, []);
  useEffect(() => {
    void sprintsApi.spaces('full').then((r) => {
      setSpaces(r.spaces); setEnableable(r.enableable);
      if (!r.spaces.some((s) => s.id === spaceId) && r.spaces[0]) setSpaceId(r.spaces[0].id);
    }).catch((e) => { setErr(e instanceof ApiError ? e.message : 'Не загрузилось'); setSpaces([]); });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tick]);
  useEffect(() => {
    if (!spaceId) return;
    try { localStorage.setItem(KEY, spaceId); } catch { /* только до перезагрузки */ }
    // тот же проект — обновляем на месте, другой — сначала пусто
    setD((x) => (x?.space.id === spaceId ? x : null));
    // текущего нет (только что создали следующий) — показываем ближайший
    void sprintsApi.list(spaceId).then((r) => { setSprints(r.sprints); const id = r.currentId ?? r.nextId; return id ? sprintsApi.detail(id) : null; }).then((x) => setD(x)).catch((e) => setErr(e instanceof ApiError ? e.message : ''));
  }, [spaceId, tick]);
  if (!spaces) return <div className="dim" style={{ padding: 16 }}>Загрузка…</div>;
  if (!spaces.length) {
    return (
      <div style={{ padding: '4px 12px 16px' }}>
        {err && <div className="error-text">{err}</div>}
        {enableable.length
          ? <EnableSprints projects={enableable} users={users} me={user?.id ? String(user.id) : undefined} full onEnabled={(sid) => { setSpaceId(sid); setTick((n) => n + 1); }} />
          : <div className="spr-card dim">Спринты включает руководитель или ответственный за проект.</div>}
      </div>
    );
  }
  const space = spaces.find((x) => x.id === spaceId);
  const mine = (d?.tasks ?? []).filter((t) => String(t.assigneeId) === String(user?.id));
  const pct = d && d.progress.total ? Math.round((d.progress.done / d.progress.total) * 100) : 0;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12, padding: '4px 12px 16px' }}>
      <select className="input" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} aria-label="Проект" style={{ alignSelf: 'flex-start', border: 0, background: 'none', color: 'var(--text-mut)', paddingLeft: 0 }}>
        {spaces.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
      </select>
      <div className="spr-inline">
        <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => setAdding(true)}>Новый спринт</button>
        <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" onClick={() => navigate({ section: 'projects', view: 'sprints' })}>Планирование и доска</button>
      </div>
      {err && <div className="error-text">{err}</div>}
      {adding && space && (
        <NewSprintDialog space={space} lastEnd={sprints[0]?.endsOn ?? null} count={sprints.length} users={users} onClose={() => setAdding(false)}
          onCreated={() => { setAdding(false); toastSaved('Спринт создан'); setTick((n) => n + 1); }} />
      )}
      {d && <GoalFirst key={d.sprint.id} d={d} onSaved={() => setTick((n) => n + 1)} />}
      {!d ? <div className="dim">Текущего спринта нет.</div> : (<>
        <section className="spr-card">
          <div className="dim">{d.sprint.name} · {sprintWhen(d)}</div>
          <div style={{ fontWeight: 750, margin: '8px 0' }}>{d.sprint.goal || (needsGoal(d) ? null : 'Цель не задана')}</div>
          <div className="spr-bar spr-tone-ok"><span style={{ width: `${pct}%` }} /></div>
          <div className="dim" style={{ fontSize: 13 }}>сделано {d.progress.done} из {d.progress.total}</div>
        </section>
        <div className="dim">Мои задачи в спринте</div>
        <div className="spr-list">
          {mine.map((t) => (
            <button key={t.id} type="button" className="spr-card" style={{ textAlign: 'left', padding: '10px 14px', cursor: 'pointer', color: 'inherit', font: 'inherit' }}
              onClick={() => navigate({ section: 'projects', projectId: t.projectId, taskId: t.id })}>
              <div>{t.title}</div>
              <div className="dim" style={{ fontSize: 13 }}>{[t.deadlineAt ? (dueShort(t.deadlineAt, t.done) === 'просрочена' ? 'просрочена' : `${dowShort(t.deadlineAt)} ${new Date(t.deadlineAt).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' })}`) : null, t.done ? 'Готово' : t.columnName ?? STAGE[String(t.stage)]].filter(Boolean).join(' · ')}</div>
            </button>
          ))}
          {!mine.length && <div className="dim">Ваших задач в этом спринте нет.</div>}
        </div>
      </>)}
    </div>
  );
}
