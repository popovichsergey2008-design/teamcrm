import { useState } from 'react';
import { ApiError } from '../../lib/api';
import { Select } from '../../components/ui/select';
import { firstSprint, rangeWords, sprintNameFrom, sprintsApi } from './sprints-api';
import { en } from '../../lib/locale';
import { HowItWorks, NamePick } from './SprintHelp';

const DOWS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DOW_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

/**
 * Экран «Включить спринты для проекта» (п. 0). В полном режиме (#5078) — ещё «Команда»:
 * один спринт из задач нескольких проектов (п. 11).
 */
export function EnableSprints({ projects, users, me, full, onEnabled, onCancel }: {
  projects: { id: string; name: string }[]; users: { id: string; name: string }[]; full: boolean;
  /** кто включает — он и отвечает за планирование по умолчанию (01.12, п. 1) */
  me?: string;
  onEnabled: (spaceId: string, sprintId: string) => void; onCancel?: () => void;
}) {
  const [kind, setKind] = useState<'project' | 'team'>('project');
  // п. 0: проект не выбран заранее — иначе включали спринты в чужом проекте
  const [projectId, setProjectId] = useState('');
  const [goal, setGoal] = useState('');
  const [teamTitle, setTeamTitle] = useState('Команда: ');
  const [teamProjects, setTeamProjects] = useState<string[]>([]);
  const [weeks, setWeeks] = useState<1 | 2>(1);
  const [dow, setDow] = useState(1);
  const [time, setTime] = useState('10:00');
  const [template, setTemplate] = useState(() => en('Спринт {номер недели}', 'Sprint {week}'));
  const [auto, setAuto] = useState(true);
  const [carry, setCarry] = useState<'next' | 'backlog' | 'ask'>('next');
  // 01.12 (п. 1): по умолчанию — текущий пользователь, иначе напоминания о чужом проекте уходили первому в списке
  const [planner, setPlanner] = useState(me && users.some((u) => u.id === me) ? me : (me ?? users[0]?.id ?? ''));
  const [more, setMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const first = firstSprint(dow, weeks);
  const name = sprintNameFrom(template, { week: first.week, seq: 1, start: first.start, end: first.end });
  const remind = (() => { const [h, m] = time.split(':').map(Number); const t = h * 60 + m - 30; return `${DOW_SHORT[dow - 1]} ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; })();
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await sprintsApi.enable({
        ...(kind === 'team' ? { team: { title: teamTitle.trim() || 'Команда', projectIds: teamProjects } } : { projectId }),
        durationWeeks: weeks, startDow: dow, startTime: time, nameTemplate: template, autoCreate: auto, carryOver: carry,
        plannerUserId: planner || null, firstGoal: goal.trim() || undefined,
      });
      onEnabled(r.space.id, r.sprintId);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось включить'); } finally { setBusy(false); }
  };
  return (
    <section className="spr-card" style={{ maxWidth: 760 }}>
      <h2 style={{ margin: '0 0 6px' }}>{kind === 'team' ? 'Спринт команды по нескольким проектам' : 'Первый спринт'}</h2>
      <HowItWorks />
      <div className="spr-form" style={{ marginTop: 14 }}>
        {kind === 'project' ? (<>
          <label>Проект</label>
          <div><Select ariaLabel="Проект" value={projectId} onValueChange={setProjectId} options={projects.map((p) => ({ value: p.id, label: p.name }))} placeholder="Выберите проект" /></div>
        </>) : (<>
          <label>Название команды</label>
          <input className="input" value={teamTitle} onChange={(e) => setTeamTitle(e.target.value)} maxLength={160} />
          <label>Проекты команды</label>
          <div className="spr-inline">
            {projects.map((p) => (
              <label key={p.id} className="spr-inline" style={{ gap: 4 }}>
                <input type="checkbox" checked={teamProjects.includes(p.id)} onChange={(e) => setTeamProjects((xs) => (e.target.checked ? [...xs, p.id] : xs.filter((x) => x !== p.id)))} /> {p.name}
              </label>
            ))}
          </div>
        </>)}
        <label>{en('Цель', 'Goal')}</label>
        <input className="input" value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={300} placeholder="Например: запустить лендинг" aria-label="Цель первого спринта" />
        <label>Длительность</label>
        <div className="spr-seg" role="group" aria-label="Длительность">
          <button type="button" aria-pressed={weeks === 1} onClick={() => setWeeks(1)}>1 неделя</button>
          <button type="button" aria-pressed={weeks === 2} onClick={() => setWeeks(2)}>2 недели</button>
        </div>
      </div>
      <p className="spr-first" role="status">Получится: <b>{name}, {rangeWords(first.start, first.end)}</b></p>
      <button type="button" className="spr-link" aria-expanded={more} onClick={() => setMore((x) => !x)}>{more ? 'Скрыть настройки' : 'Ещё настройки'}</button>
      {more && (
        <div className="spr-form" style={{ marginTop: 10 }}>
          {full && (<>
            <label>Что планируем</label>
            <div className="spr-seg" role="group" aria-label="Что планируем">
              <button type="button" aria-pressed={kind === 'project'} onClick={() => setKind('project')}>Проект</button>
              <button type="button" aria-pressed={kind === 'team'} onClick={() => setKind('team')}>Команда (несколько проектов)</button>
            </div>
          </>)}
          <label>Начало спринта</label>
          <div className="spr-inline">
            <Select ariaLabel="День старта" value={String(dow)} onValueChange={(x) => setDow(Number(x))} options={DOWS.map((d, i) => ({ value: String(i + 1), label: d }))} />
            <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Время старта" style={{ width: 110 }} />
          </div>
          <label>Как называть спринты</label>
          <div className="spr-inline"><NamePick value={template} onChange={setTemplate} /></div>
          <label>Следующий спринт</label>
          <label className="spr-inline"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> создавать автоматически</label>
          <label>Незавершённые задачи</label>
          <div className="spr-seg" role="group" aria-label="Незавершённые задачи">
            <button type="button" aria-pressed={carry === 'next'} onClick={() => setCarry('next')}>В следующий спринт</button>
            <button type="button" aria-pressed={carry === 'backlog'} onClick={() => setCarry('backlog')}>Убрать из спринта</button>
            <button type="button" aria-pressed={carry === 'ask'} onClick={() => setCarry('ask')}>Спрашивать</button>
          </div>
          <label>Кто планирует</label>
          <div className="spr-inline">
            <Select ariaLabel="Кто отвечает за планирование" value={planner} onValueChange={setPlanner} options={users.map((u) => ({ value: u.id, label: u.name }))} />
            <span className="dim">получит напоминание в {remind}</span>
          </div>
        </div>
      )}
      {err && <div className="error-text" style={{ marginTop: 10 }}>{err}</div>}
      <div className="spr-inline" style={{ marginTop: 16 }}>
        <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || (kind === 'project' ? !projectId : teamProjects.length < 1)} onClick={() => void go()}>
          {busy ? 'Создаю…' : 'Начать спринт'}
        </button>
        {onCancel && <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onCancel}>Отмена</button>}
      </div>
    </section>
  );
}
