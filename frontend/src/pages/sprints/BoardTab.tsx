import { useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { useVoiceInput } from '../../hooks/useVoiceInput';
import { navigate } from '../../lib/router';
import { Chart, dowOf, dueShort, hasStandup, plural, SprintDetail, SprintTask, Standup, sprintsApi, sprintWhen } from './sprints-api';
import { IS_EN } from '../../lib/locale';
import { needsGoal } from './SprintHelp';

const STAGES: { key: string; name: string; match: (t: SprintTask) => boolean }[] = [
  { key: 'new', name: 'Новые', match: (t) => !t.done && (t.stage === 'backlog' || t.stage === 'todo' || t.stage === 'new' || !t.stage) },
  { key: 'work', name: 'В работе', match: (t) => !t.done && t.stage === 'work' },
  { key: 'review', name: 'На проверке', match: (t) => !t.done && ['testing', 'review', 'approval', 'client'].includes(String(t.stage)) },
  { key: 'done', name: 'Готово', match: (t) => t.done },
];
const waitDays = (iso: string | null) => (iso ? Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000)) : 0);

/**
 * «Доска спринта» (п. 4): над доской — цель, ключевые результаты, прогресс и дни до конца,
 * кнопки «График» и «Завершить спринт». Колонки те же, что на доске проекта, но только
 * задачи спринта; перенос между колонками меняет статус так же, как на обычной доске.
 */
export function BoardTab({ d, onChanged, onOpenTask, onClose, chartOpen, onChart, standupOpen, onStandup }: {
  d: SprintDetail; onChanged: () => void; onOpenTask: (projectId: string, taskId: string) => void; onClose: () => void;
  chartOpen: boolean; onChart: (v: boolean) => void; standupOpen: boolean; onStandup: (v: boolean) => void;
}) {
  const [drag, setDrag] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [err, setErr] = useState('');
  const [projFilter, setProjFilter] = useState('');
  const team = d.space.kind === 'team';
  const projects = [...new Map(d.tasks.map((t) => [t.projectId, t.projectName])).entries()];
  const shown = d.tasks.filter((t) => !projFilter || t.projectId === projFilter);
  const byPoints = d.progress.unit === 'points';
  const pct = d.progress.total ? Math.round((d.progress.done / d.progress.total) * 100) : 0;
  const cols = team || !d.columns.length
    ? STAGES.map((s) => ({ id: s.key, name: s.name, tasks: shown.filter(s.match) }))
    : d.columns.map((c) => ({ id: c.id, name: c.name, tasks: d.tasks.filter((t) => t.columnId === c.id) }));
  const move = async (colId: string) => {
    setOver(null);
    const id = drag; setDrag(null);
    if (!id || team) return;
    const t = d.tasks.find((x) => x.id === id);
    if (!t || t.columnId === colId) return;
    try { await api.moveTask(id, { columnId: colId, position: 0, confirmGate: true }); onChanged(); }
    catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось перенести'); }
  };
  const toggleKr = async (krId: string, done: boolean) => { await sprintsApi.kr(d.sprint.id, krId, done).catch(() => undefined); onChanged(); };
  const range = `${dowOf(d.sprint.startsOn)} ${Number(d.sprint.startsOn.slice(8))} - ${dowOf(d.sprint.endsOn)} ${Number(d.sprint.endsOn.slice(8))}`;
  /*
    30.11 (баг 9): у первого спринта цель задать было негде — на экране включения поля нет,
    а на доске «Цель не задана» без правки. Теперь цель и ключевые результаты правятся здесь.
  */
  const [goalEdit, setGoalEdit] = useState<null | { goal: string; krs: { id?: string; title: string; done?: boolean; ownerId?: string | null }[] }>(null);
  const saveGoal = async () => {
    if (!goalEdit) return;
    try {
      await sprintsApi.update(d.sprint.id, { goal: goalEdit.goal, keyResults: goalEdit.krs.filter((k) => k.title.trim()) });
      setGoalEdit(null); onChanged();
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не сохранилось'); }
  };
  // #5732 п. 2: пока цели нет, про неё говорит блок «Начните с цели» над доской — здесь не повторяем
  const goalAbove = needsGoal(d);
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <section className={`spr-card spr-goal${goalAbove && !d.keyResults.length ? ' no-goal' : ''}`}>
        {(!goalAbove || d.keyResults.length > 0) && <div>
          <div className="dim">{goalAbove ? 'Ключевые результаты' : IS_EN ? 'Sprint goal' : <>Цель {d.sprint.name.replace(/^Спринт/, 'спринта')}</>}</div>
          {goalEdit ? (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              <input className="input" value={goalEdit.goal} placeholder="Цель спринта" aria-label="Цель спринта" onChange={(e) => setGoalEdit({ ...goalEdit, goal: e.target.value })} />
              {goalEdit.krs.map((k, i) => (
                <input key={k.id ?? `n${i}`} className="input" value={k.title} placeholder={`Ключевой результат ${i + 1}`} aria-label={`Ключевой результат ${i + 1}`}
                  onChange={(e) => setGoalEdit({ ...goalEdit, krs: goalEdit.krs.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)) })} />
              ))}
              <div className="spr-inline">
                <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => setGoalEdit({ ...goalEdit, krs: [...goalEdit.krs, { title: '' }] })}>+ Ключевой результат</button>
                <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void saveGoal()}>Сохранить</button>
                <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => setGoalEdit(null)}>Отмена</button>
              </div>
            </div>
          ) : (
            <div className="spr-goal-t">
              {d.sprint.goal || (goalAbove ? null : 'Цель не задана')}
              {d.sprint.status !== 'closed' && d.canManage && (d.sprint.goal || d.keyResults.length > 0) && (
                <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" style={{ marginLeft: 6 }} aria-label="Изменить цель и ключевые результаты"
                  onClick={() => setGoalEdit({ goal: d.sprint.goal ?? '', krs: d.keyResults.length ? d.keyResults.map((k) => ({ id: k.id, title: k.title, done: k.done, ownerId: k.ownerId })) : [{ title: '' }] })}>
                  Изменить
                </button>
              )}
            </div>
          )}
          {!goalEdit && d.keyResults.length > 0 && (
            <div className="spr-kr">
              {d.keyResults.map((k) => (
                <label key={k.id}><input type="checkbox" checked={k.done} onChange={(e) => void toggleKr(k.id, e.target.checked)} />{k.title}{k.ownerName ? ` · ${k.ownerName}` : ''}</label>
              ))}
            </div>
          )}
        </div>}
        <div>
          <div className="dim">Сделано {d.progress.done} из {d.progress.total}{byPoints ? ` ${plural(d.progress.total, 'очка', 'очков', 'очков')} · всего ${d.tasks.length} ${plural(d.tasks.length, 'задача', 'задачи', 'задач')}` : ''}</div>
          <div className="spr-bar spr-tone-ok"><span style={{ width: `${pct}%` }} /></div>
          <div className="dim" style={{ fontSize: 13 }}>{range} · {sprintWhen(d)}</div>
        </div>
        <div className="spr-inline">
          {hasStandup(d) && <button type="button" className="ui-btn ui-btn-outline ui-btn-md" aria-pressed={standupOpen} onClick={() => onStandup(!standupOpen)}>Стендап</button>}
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" aria-pressed={chartOpen} onClick={() => onChart(!chartOpen)}>{chartOpen ? 'Доска' : 'График'}</button>
          {/* #5433 п. 11: необратимое — вторичной кнопкой; подтверждение — в окне завершения */}
          {d.sprint.status !== 'closed' && d.sprint.started && <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onClose}>Завершить спринт</button>}
        </div>
      </section>
      {team && projects.length > 1 && !chartOpen && (
        <div className="spr-inline"><span className="dim">Проект:</span>
          <select className="input" value={projFilter} onChange={(e) => setProjFilter(e.target.value)} aria-label="Фильтр по проектам">
            <option value="">Все проекты</option>{projects.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </div>
      )}
      {err && <div className="error-text">{err}</div>}
      {standupOpen && hasStandup(d) && <StandupPanel d={d} onOpenTask={onOpenTask} />}
      {chartOpen ? <ChartView d={d} /> : (
        <div className="spr-cols">
          {cols.map((c) => (
            <div key={c.id} className={`spr-col${over === c.id ? ' is-over' : ''}`}
              onDragOver={(e) => { if (drag && !team) { e.preventDefault(); setOver(c.id); } }} onDragLeave={() => setOver(null)} onDrop={() => void move(c.id)}>
              <div className="spr-col-h"><span>{c.name}</span><span className="dim">{c.tasks.length}</span></div>
              {c.tasks.map((t) => (
                <div key={t.id} className="spr-tcard" draggable={!team} onDragStart={() => setDrag(t.id)} onDragEnd={() => { setDrag(null); setOver(null); }}>
                  <div className="spr-tcard-t">
                    <span className="spr-num">{d.space.scrum ? (t.points ?? (t.retro ? '–' : '?')) : d.sprint.number}</span>
                    <button type="button" onClick={() => onOpenTask(t.projectId, t.id)}>{t.title}</button>
                  </div>
                  <div className="spr-tcard-m">
                    {team && <span className="spr-proj" style={{ marginRight: 6 }}>{t.projectName}</span>}
                    {[t.assigneeName ?? 'без исполнителя', !t.done && dueShort(t.deadlineAt), t.waitingSince && waitDays(t.waitingSince) >= 1 ? `ждёт ${waitDays(t.waitingSince)} ${plural(waitDays(t.waitingSince), 'день', 'дня', 'дней')}` : null].filter(Boolean).join(' · ')}
                  </div>
                </div>
              ))}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** «График» (п. 5): четыре цифры и «Осталось задач по дням» — идеальный темп серым пунктиром, факт синим. */
export function ChartView({ d }: { d: SprintDetail }) {
  const [unit, setUnit] = useState<'tasks' | 'points'>(d.progress.unit);
  const [c, setC] = useState<Chart | null>(null);
  useEffect(() => { void sprintsApi.chart(d.sprint.id, unit).then(setC).catch(() => setC(null)); }, [d.sprint.id, unit, d.tasks.length, d.progress.done]);
  const svg = useMemo(() => {
    if (!c || !c.series.length) return null;
    const W = 820; const H = 300; const L = 50; const B = 30; const T = 14;
    const max = Math.max(1, c.planned, ...c.series.map((p) => p.fact ?? 0));
    const x = (i: number) => L + (c.series.length > 1 ? (i * (W - L - 20)) / (c.series.length - 1) : 0);
    const y = (v: number) => T + (H - T - B) * (1 - v / max);
    const ideal = c.series.map((p, i) => `${x(i)},${y(p.ideal)}`).join(' ');
    const fact = c.series.map((p, i) => (p.fact == null ? null : `${x(i)},${y(p.fact)}`)).filter(Boolean).join(' ');
    return (
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Осталось по дням">
        <line x1={L} y1={T} x2={L} y2={H - B} stroke="var(--border-2)" />
        <line x1={L} y1={H - B} x2={W - 10} y2={H - B} stroke="var(--border-2)" />
        <text x={L - 10} y={y(max) + 4} textAnchor="end" fill="var(--text-mut)" fontSize="13">{max}</text>
        <text x={L - 10} y={H - B + 4} textAnchor="end" fill="var(--text-mut)" fontSize="13">0</text>
        <polyline points={ideal} fill="none" stroke="var(--text-mut)" strokeWidth="2.5" strokeDasharray="8 7" />
        {fact && <polyline points={fact} fill="none" stroke="var(--accent)" strokeWidth="3.5" strokeLinejoin="round" />}
        {/* баг 13: в первый день факт — одна точка, линии нет; ставим маркер на последнюю */}
        {(() => { const i = c.series.map((p) => p.fact).lastIndexOf(c.series.filter((p) => p.fact != null).slice(-1)[0]?.fact ?? NaN); const p = c.series[i]; return p && p.fact != null ? <circle cx={x(i)} cy={y(p.fact)} r="5" fill="var(--accent)" /> : null; })()}
        {c.series.map((p, i) => <text key={p.day} x={x(i)} y={H - 8} textAnchor="middle" fill="var(--text-mut)" fontSize="13">{dowOf(p.day)}</text>)}
      </svg>
    );
  }, [c]);
  if (!c) return <div className="spr-card dim">Считаю график…</div>;
  const u = (n: number) => (c.unit === 'points' ? plural(n, 'очко', 'очка', 'очков') : '');
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div className="spr-grid4">
        <div className="spr-kpi"><b>{c.planned}</b><span>запланировано {u(c.planned)}</span></div>
        <div className="spr-kpi"><b>{c.done}</b><span>сделано</span></div>
        <div className="spr-kpi"><b>{c.added}</b><span>добавлено в ходе спринта</span></div>
        <div className={`spr-kpi${c.waitingOverDay ? ' warn' : ''}`}><b>{c.waitingOverDay}</b><span>ждёт проверки дольше суток</span></div>
      </div>
      <section className="spr-card spr-chart">
        <div className="spr-card-h">
          <span>Осталось {c.unit === 'points' ? 'очков' : 'задач'} по дням</span>
          <span className="spr-inline">
            {d.space.scrum && d.space.estimateMode !== 'none' && (
              <span className="spr-seg" role="group" aria-label="Очки или задачи">
                <button type="button" aria-pressed={unit === 'points'} onClick={() => setUnit('points')}>очки</button>
                <button type="button" aria-pressed={unit === 'tasks'} onClick={() => setUnit('tasks')}>задачи</button>
              </span>
            )}
            <span className="dim" style={{ fontWeight: 400 }}>серым: идеальный темп · синим: факт</span>
          </span>
        </div>
        {/* #5660 п. 4: то же число, что на доске и в окне завершения */}
        <p className="dim" style={{ margin: '0 0 8px' }}>В спринте {d.tasks.length} {plural(d.tasks.length, 'задача', 'задачи', 'задач')}{c.unit === 'tasks' && c.added > 0 ? `: ${c.planned} к старту и ${c.added} добавлено позже` : ''}</p>
        {svg}
        {c.hint && <p className="dim" style={{ margin: '8px 0 0' }}>{c.hint}</p>}
      </section>
    </div>
  );
}

/**
 * Стендап (п. 12.3): мой черновик от QEVO Bot — «Отправить», «Исправить», «Голосом»;
 * сводка команды (видит вся команда) и препятствия для скрам-мастера.
 */
function StandupPanel({ d, onOpenTask }: { d: SprintDetail; onOpenTask: (projectId: string, taskId: string) => void }) {
  const [mine, setMine] = useState<{ yesterday: string; today: string; blockers: string; status: string } | null>(null);
  const [edit, setEdit] = useState(false);
  const [team, setTeam] = useState<Standup | null>(null);
  const [err, setErr] = useState('');
  const load = () => {
    void sprintsApi.myStandup(d.sprint.id).then((r) => setMine({ yesterday: r.yesterday ?? '', today: r.today ?? '', blockers: r.blockers ?? '', status: r.status })).catch((e) => setErr(e instanceof ApiError ? e.message : ''));
    void sprintsApi.standup(d.space.id).then(setTeam).catch(() => undefined);
  };
  useEffect(load, [d.sprint.id, d.space.id]);
  const voice = useVoiceInput((text) => setMine((m) => (m ? { ...m, today: `${m.today}${m.today ? ' ' : ''}${text}` } : m)));
  const send = async () => {
    if (!mine) return;
    try { await sprintsApi.sendStandup(d.sprint.id, mine); setEdit(false); load(); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не отправилось'); }
  };
  // ссылка из бота «Отправить» — сразу отправляем черновик
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get('standup') === 'send' && mine && mine.status === 'draft') void send();
    if (q.get('standup') === 'voice' && mine && mine.status === 'draft') { setEdit(true); void voice.start(); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mine?.status]);
  const field = (k: 'yesterday' | 'today' | 'blockers', label: string) => (
    <div><b>{label}:</b>{' '}{edit ? <textarea className="input" style={{ width: '100%' }} value={mine?.[k] ?? ''} onChange={(e) => setMine((m) => (m ? { ...m, [k]: e.target.value } : m))} /> : (mine?.[k] || '—')}</div>
  );
  return (
    <div className="spr-grid2" style={{ gridTemplateColumns: 'minmax(0, 0.8fr) minmax(0, 1.2fr)' }}>
      <section className="spr-card">
        <div className="spr-card-h"><span>Стендап · мой черновик</span><span className="dim">{mine?.status === 'sent' ? 'отправлено' : 'поправьте, если нужно'}</span></div>
        {err && <div className="error-text">{err}</div>}
        {mine && (<>
          {field('yesterday', 'Вчера')}{field('today', 'Сегодня')}{field('blockers', 'Мешает')}
          {mine.status !== 'sent' && (
            <div className="spr-inline" style={{ marginTop: 10 }}>
              <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void send()}>Отправить</button>
              <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" aria-pressed={edit} onClick={() => setEdit((x) => !x)}>Исправить</button>
              <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => { setEdit(true); if (voice.recording) voice.stop(); else void voice.start(); }}>{voice.recording ? 'Готово' : 'Голосом'}</button>
            </div>
          )}
        </>)}
      </section>
      <section className="spr-card">
        <div className="spr-card-h"><span>Стендап · {team?.sprint?.name ?? d.sprint.name} · {new Date().toLocaleDateString('ru-RU', { weekday: 'long' })}</span><span className="dim">видит вся команда</span></div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {(team?.rows ?? []).map((r) => (
            <div key={r.userId} className="spr-standup-row">
              <b>{r.name}</b>
              <span className={r.sent ? '' : 'dim'}>{r.sent ? `Сегодня: ${r.today ?? '—'}` : team?.enabled === false ? 'ещё не ответил · стендап выключен в ⚙' : r.remindAt ? `ещё не ответил · напомним в ${r.remindAt}` : 'ещё не ответил'}</span>
              {r.sent && <span className={r.blockers ? 'spr-over' : ''} style={!r.blockers ? { color: 'var(--ok)' } : undefined}>{r.blockers ? '1 препятствие' : 'без препятствий'}</span>}
            </div>
          ))}
        </div>
        {(team?.impediments ?? []).some((i) => i.status === 'open') && (
          <div className="spr-imp" style={{ marginTop: 12 }}>
            <b>Препятствия для скрам-мастера{team?.scrumMaster ? ` (${team.scrumMaster})` : ''}</b>
            {(team?.impediments ?? []).filter((i) => i.status === 'open').map((i) => (
              <div key={i.id} className="spr-row" style={{ marginTop: 8, cursor: 'default' }}>
                <span className="spr-row-t" style={{ cursor: 'default' }}>{i.text}{i.name ? ` · ${i.name}` : ''}</span>
                {i.taskId ? <span className="dim">задача создана</span> : (
                  <button type="button" className="ui-btn ui-btn-primary ui-btn-sm" onClick={() => void sprintsApi.impTask(d.sprint.id, i.id).then((r) => { load(); if (r.projectId) onOpenTask(r.projectId, r.taskId); })}>Создать задачу</button>
                )}
                {i.userId && <button type="button" className="ui-btn ui-btn-outline ui-btn-sm" onClick={() => void api.openDm(i.userId!).then((c) => navigate({ section: 'chat', chatId: String(c.id) }))}>Написать</button>}
                <button type="button" className="ui-btn ui-btn-ghost ui-btn-sm" onClick={() => void sprintsApi.impResolve(d.sprint.id, i.id).then(load)}>Снято</button>
              </div>
            ))}
          </div>
        )}
        <p className="dim" style={{ marginBottom: 0 }}>Сводка стендапа сохраняется в истории спринта и попадает в черновик ретро.</p>
      </section>
    </div>
  );
}
