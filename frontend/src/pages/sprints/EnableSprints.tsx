import { useMemo, useState } from 'react';
import { ApiError } from '../../lib/api';
import { Select } from '../../components/ui/select';
import { sprintNameFrom, sprintsApi } from './sprints-api';
import { IS_EN } from '../../lib/locale';

const DOWS = ['Понедельник', 'Вторник', 'Среда', 'Четверг', 'Пятница', 'Суббота', 'Воскресенье'];
const DOW_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

/** Номер недели ближайшего старта — для «Включить и создать Спринт 48». */
function nextWeekNumber(startDow: number): number {
  const d = new Date();
  const cur = ((d.getDay() + 6) % 7) + 1;
  d.setDate(d.getDate() - ((cur - startDow + 7) % 7));
  const x = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = (x.getUTCDay() + 6) % 7;
  x.setUTCDate(x.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(x.getUTCFullYear(), 0, 4));
  return 1 + Math.round(((x.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
}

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
  const [template, setTemplate] = useState('Спринт {номер недели}');
  const [auto, setAuto] = useState(true);
  const [carry, setCarry] = useState<'next' | 'backlog' | 'ask'>('next');
  // 01.12 (п. 1): по умолчанию — текущий пользователь, иначе напоминания о чужом проекте уходили первому в списке
  const [planner, setPlanner] = useState(me && users.some((u) => u.id === me) ? me : (me ?? users[0]?.id ?? ''));
  // #5078: в полном режиме Scrum настраивается сразу — оценки, роли, стендап
  const [scrumOn, setScrumOn] = useState(false);
  const [estimate, setEstimate] = useState<'points' | 'hours' | 'none'>('points');
  const [po, setPo] = useState('');
  const [sm, setSm] = useState('');
  const [standupTime, setStandupTime] = useState('10:00');
  const [channel, setChannel] = useState<'chat' | 'telegram'>('chat');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = useMemo(() => nextWeekNumber(dow), [dow]);
  const example = sprintNameFrom(template, { week: n, seq: 1 }) || `Спринт ${n}`;
  const remind = (() => { const [h, m] = time.split(':').map(Number); const t = h * 60 + m - 30; return `${DOW_SHORT[dow - 1]} ${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`; })();
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const r = await sprintsApi.enable({
        ...(kind === 'team' ? { team: { title: teamTitle.trim() || 'Команда', projectIds: teamProjects } } : { projectId }),
        durationWeeks: weeks, startDow: dow, startTime: time, nameTemplate: template, autoCreate: auto, carryOver: carry,
        plannerUserId: planner || null, firstGoal: goal.trim() || undefined,
        ...(full && scrumOn ? { scrum: true, estimateMode: estimate, productOwnerId: po || null, scrumMasterId: sm || planner || null, standupTime, standupChannel: channel } : {}),
      });
      onEnabled(r.space.id, r.sprintId);
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось включить'); } finally { setBusy(false); }
  };
  return (
    <section className="spr-card" style={{ maxWidth: 1040 }}>
      <h2 style={{ margin: '0 0 6px' }}>{kind === 'team' ? 'Спринт команды по нескольким проектам' : 'Включить спринты для проекта'}</h2>
      <p className="dim" style={{ marginTop: 0 }}>Доска проекта не меняется. Спринты ведутся здесь, в задаче появится поле «Спринт»{scrumOn && estimate !== 'none' ? ' и «Оценка»' : ''}.</p>
      <div className="spr-form">
        {full && (<>
          <label>Что планируем</label>
          <div className="spr-seg" role="group">
            <button type="button" aria-pressed={kind === 'project'} onClick={() => setKind('project')}>Проект</button>
            <button type="button" aria-pressed={kind === 'team'} onClick={() => setKind('team')}>Команда (несколько проектов)</button>
          </div>
        </>)}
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
        <label>Цель первого спринта</label>
        <input className="input" value={goal} onChange={(e) => setGoal(e.target.value)} maxLength={300} placeholder="Например: запустить лендинг" aria-label="Цель первого спринта" />
        <label>Длительность</label>
        <div className="spr-seg" role="group" aria-label="Длительность">
          <button type="button" aria-pressed={weeks === 1} onClick={() => setWeeks(1)}>1 неделя</button>
          <button type="button" aria-pressed={weeks === 2} onClick={() => setWeeks(2)}>2 недели</button>
        </div>
        <label>Начало спринта</label>
        <div className="spr-inline">
          <Select ariaLabel="День старта" value={String(dow)} onValueChange={(x) => setDow(Number(x))} options={DOWS.map((d, i) => ({ value: String(i + 1), label: d }))} />
          <input className="input" type="time" value={time} onChange={(e) => setTime(e.target.value)} aria-label="Время старта" style={{ width: 110 }} />
        </div>
        <label>Название</label>
        <div className="spr-inline"><input className="input" value={template} onChange={(e) => setTemplate(e.target.value)} maxLength={80} style={{ maxWidth: 260 }} /><span className="dim">пример: {example}</span></div>
        <label>Следующий спринт</label>
        <label className="spr-inline"><input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> создавать автоматически</label>
        <label>Незавершённые задачи</label>
        <div className="spr-seg" role="group" aria-label="Незавершённые задачи">
          <button type="button" aria-pressed={carry === 'next'} onClick={() => setCarry('next')}>В следующий спринт</button>
          <button type="button" aria-pressed={carry === 'backlog'} onClick={() => setCarry('backlog')}>В бэклог</button>
          <button type="button" aria-pressed={carry === 'ask'} onClick={() => setCarry('ask')}>Спрашивать</button>
        </div>
        <label>Планирование</label>
        <div className="spr-inline">
          <Select ariaLabel="Кто отвечает за планирование" value={planner} onValueChange={setPlanner} options={users.map((u) => ({ value: u.id, label: u.name }))} />
          <span className="dim">получит напоминание в {remind}</span>
        </div>
        {full && (<>
          <label>Режим Scrum</label>
          <label className="spr-inline"><input type="checkbox" checked={scrumOn} onChange={(e) => setScrumOn(e.target.checked)} /> <b>{scrumOn ? 'включён' : 'выключен'}</b> <span className="dim">в задаче появится поле «Оценка»; роли, стендап и обзор</span></label>
          {scrumOn && (<>
            <label>Оценка задач</label>
            <div className="spr-seg" role="group" aria-label="Оценка задач">
              {(['points', 'hours', 'none'] as const).map((k) => <button key={k} type="button" aria-pressed={estimate === k} onClick={() => setEstimate(k)}>{{ points: 'Story points', hours: 'Часы', none: 'Без оценки' }[k]}</button>)}
            </div>
            {estimate === 'points' && (<><label>Шкала</label><div className="spr-inline"><span className="spr-pill">1 · 2 · 3 · 5 · 8 · 13</span><span className="dim">меняется в ⚙ настройках</span></div></>)}
            <label>Владелец продукта</label>
            <div className="spr-inline"><Select ariaLabel="Владелец продукта" value={po} onValueChange={setPo} options={[{ value: '', label: 'не выбран' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /><span className="dim">ведёт порядок бэклога</span></div>
            <label>Скрам-мастер</label>
            <div className="spr-inline"><Select ariaLabel="Скрам-мастер" value={sm} onValueChange={setSm} options={[{ value: '', label: 'ответственный за планирование' }, ...users.map((u) => ({ value: u.id, label: u.name }))]} /><span className="dim">видит препятствия со стендапа</span></div>
            <label>Ежедневный стендап</label>
            <div className="spr-inline">
              <input className="input" type="time" value={standupTime} onChange={(e) => setStandupTime(e.target.value)} style={{ width: 110 }} aria-label="Время стендапа" /> <span className="dim">пн–пт</span>
              <div className="spr-seg" role="group"><button type="button" aria-pressed={channel === 'chat'} onClick={() => setChannel('chat')}>Чат проекта</button>{/* #5397: в EN без Telegram — только чат проекта в QEVO */}{!IS_EN && <button type="button" aria-pressed={channel === 'telegram'} onClick={() => setChannel('telegram')}>Telegram</button>}</div>
            </div>
          </>)}
        </>)}
      </div>
      {err && <div className="error-text" style={{ marginTop: 10 }}>{err}</div>}
      <div className="spr-inline" style={{ marginTop: 16 }}>
        <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={busy || (kind === 'project' ? !projectId : teamProjects.length < 1)} onClick={() => void go()}>
          {busy ? 'Включаю…' : `Включить и создать ${example}`}
        </button>
        {onCancel && <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={onCancel}>Отмена</button>}
      </div>
    </section>
  );
}
