import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../lib/api';
import { navigate } from '../../lib/router';
import { useAuth } from '../../state/auth';
import { Select } from '../../components/ui/select';
import { confirmAction } from '../../components/ui/dialog';
import { toastSaved } from '../../lib/notifications';
import { TaskCreateModal } from '../../components/TaskCreateModal';
import { Space, SprintDetail, SprintShort, sprintLabel, sprintsApi, plural } from './sprints-api';
import { EnableSprints } from './EnableSprints';
import { CloseDialog, NewSprintDialog, SettingsDialog } from './SprintDialogs';
import { PlanningTab } from './PlanningTab';
import { BoardTab } from './BoardTab';
import { ResultsTab } from './ResultsTab';
import './sprints.css';

type Tab = 'planning' | 'board' | 'results';
const TABS: { key: Tab; label: string }[] = [{ key: 'planning', label: 'Планирование' }, { key: 'board', label: 'Доска спринта' }, { key: 'results', label: 'Итоги' }];
const memKey = (full: boolean) => `qevo.sprints.${full ? 'full' : 'simple'}`;
const readMem = (full: boolean): { space?: string; tab?: Tab } => { try { return JSON.parse(localStorage.getItem(memKey(full)) ?? '{}'); } catch { return {}; } };
const writeMem = (full: boolean, m: { space?: string; tab?: Tab }) => { try { localStorage.setItem(memKey(full), JSON.stringify({ ...readMem(full), ...m })); } catch { /* только до перезагрузки */ } };

/**
 * Страница «Проекты и Задачи → Спринты» (#5079) и «Scrum» (#5078, полный режим: шапка
 * «Scrum», команды из нескольких проектов и проекты со Scrum). Шапка: проект, спринт,
 * «сделано N из M · осталось K дней», «Новый спринт», ⚙ и «+ Задача» (сразу в спринт).
 * Под шапкой три вкладки. Последний проект и вкладка запоминаются.
 */
export function SprintsPage({ full, onOpenTask }: { full: boolean; onOpenTask: (projectId: string, taskId: string) => void }) {
  const { user } = useAuth();
  const q = useMemo(() => new URLSearchParams(window.location.search), []);
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [enableable, setEnableable] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [canManageAll, setCanManageAll] = useState(false);
  const [spaceId, setSpaceId] = useState<string>(() => readMem(full).space ?? '');
  const [sprints, setSprints] = useState<SprintShort[]>([]);
  const [sprintId, setSprintId] = useState<string>(q.get('sprint') ?? '');
  const [tab, setTab] = useState<Tab>(() => (['planning', 'board', 'results'].includes(q.get('tab') ?? '') ? q.get('tab') as Tab : readMem(full).tab ?? 'planning'));
  const [d, setD] = useState<SprintDetail | null>(null);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [err, setErr] = useState('');
  const [dialog, setDialog] = useState<null | 'new' | 'settings' | 'close' | 'enable' | 'task'>(q.get('close') === '1' ? 'close' : null);
  const [chartOpen, setChartOpen] = useState(false);
  const [standupOpen, setStandupOpen] = useState(!!q.get('standup'));
  const [taskCtx, setTaskCtx] = useState<{ projectId: string; columnId: string; columnName: string; projectName: string } | null>(null);

  useEffect(() => { void api.listUsers().then((us: { id: string | number; fullName?: string; full_name?: string; isActive?: boolean }[]) => setUsers(us.filter((u) => u.isActive !== false).map((u) => ({ id: String(u.id), name: u.fullName ?? u.full_name ?? '' })))).catch(() => undefined); }, []);

  const loadSpaces = useCallback(async (prefer?: string) => {
    try {
      const r = await sprintsApi.spaces(full ? 'full' : 'simple');
      // полный режим (#5078): команды и проекты со Scrum; простой — проекты без Scrum и со Scrum тоже видны
      const list = full ? r.spaces.filter((s) => s.kind === 'team' || s.scrum) : r.spaces;
      setSpaces(list); setEnableable(r.enableable); setProjects(r.projects); setCanManageAll(r.canManage);
      const want = prefer ?? spaceId;
      const pick = list.find((s) => s.id === want) ?? list[0];
      if (pick) { setSpaceId(pick.id); writeMem(full, { space: pick.id }); }
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не загрузилось'); setSpaces([]); }
  }, [full, spaceId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadSpaces(); }, [full]);

  const loadSprints = useCallback(async (sid: string, prefer?: string) => {
    const r = await sprintsApi.list(sid);
    setSprints(r.sprints);
    const want = prefer ?? sprintId;
    setSprintId(r.sprints.some((s) => s.id === want) ? want : r.currentId ?? r.sprints[0]?.id ?? '');
  }, [sprintId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (spaceId) void loadSprints(spaceId).catch((e) => setErr(e instanceof ApiError ? e.message : '')); }, [spaceId]);

  const reload = useCallback(async () => {
    if (!sprintId) { setD(null); return; }
    try { setD(await sprintsApi.detail(sprintId)); setErr(''); } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не загрузилось'); }
  }, [sprintId]);
  useEffect(() => { void reload(); }, [reload]);
  // доска и бэклог живые: задачу двигают на обычной доске, в карточке, с телефона
  useEffect(() => {
    const on = () => void reload();
    window.addEventListener('teamcrm:tasks-changed', on);
    return () => window.removeEventListener('teamcrm:tasks-changed', on);
  }, [reload]);

  const pickTab = (t: Tab) => { setTab(t); writeMem(full, { tab: t }); };
  const space = spaces?.find((s) => s.id === spaceId) ?? null;

  const afterEnable = async (sid: string, sprint: string) => {
    setDialog(null);
    window.dispatchEvent(new Event('teamcrm:sprints-changed'));
    await loadSpaces(sid);
    await loadSprints(sid, sprint);
    pickTab('planning');
    // п. 10: при включении спринтов предложить встречи «Планирование спринта» и «Обзор и ретро»
    if (await confirmAction({ title: 'Создать встречи спринта в Календаре?', description: 'Повторяющиеся «Планирование спринта» в день старта и «Обзор и ретро» в последний день — для всей команды проекта.', confirmLabel: 'Создать встречи', cancelLabel: 'Не сейчас' })) {
      await sprintsApi.meetings(sid).then((r) => toastSaved('Встречи созданы', r.created.join(', '))).catch((e) => setErr(e instanceof ApiError ? e.message : 'Встречи не создались'));
    }
  };

  const plusTask = async () => {
    if (!space || !d) return;
    const pid = space.projectId ?? space.projectIds[0];
    if (!pid) return;
    try {
      const b = await api.getBoard(pid);
      const col = b.columns[0];
      if (!col) { setErr('В проекте нет колонок'); return; }
      setTaskCtx({ projectId: pid, columnId: String(col.id), columnName: col.name, projectName: b.project.name });
      setDialog('task');
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не получилось'); }
  };

  const title = full ? 'Scrum' : 'Спринты';
  /*
    #5078: «Спринты» и «Scrum» — разные режимы, и это видно сразу: своя шапка, свой цвет и
    строка «что входит», даже пока спринты нигде не включены.
  */
  const modeLine = full
    ? <div className="spr-mode"><span className="spr-mode-badge">Полный режим</span> Оценка задач в очках · владелец продукта и скрам-мастер · ежедневный стендап от QEVO Bot · velocity · спринт команды по нескольким проектам</div>
    : <div className="spr-mode"><span className="spr-mode-badge">Упрощённый режим</span> Неделя, цель, задачи из бэклога, доска спринта и итоги — без оценок и ролей</div>;
  const crumbs = (
    <div className="spr-crumbs">
      <button type="button" onClick={() => navigate({ section: 'projects' })}>Проекты и Задачи</button> / {title}
    </div>
  );

  if (spaces === null) return <div className={`spr${full ? ' spr-full' : ''}`}>{crumbs}<h1 style={{ margin: 0 }}>{title}</h1>{modeLine}<div className="dim">Загрузка…</div></div>;

  // нет ни одного проекта со спринтами — экран включения (п. 0)
  if (!spaces.length || dialog === 'enable') {
    return (
      <div className={`spr${full ? ' spr-full' : ''}`}>
        {crumbs}
        <div className="spr-head"><h1>{title}</h1>
          <div className="spr-head-right">
            {full
              ? <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => navigate({ section: 'projects', view: 'sprints' })}>Упрощённый спринт</button>
              : <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => navigate({ section: 'projects', view: 'scrum' })}>Перейти на полный спринт</button>}
          </div>
        </div>
        {modeLine}
        {err && <div className="error-text">{err}</div>}
        {(full ? projects : enableable).length || full ? (
          <EnableSprints projects={full ? projects : enableable} users={users} full={full} onEnabled={(s, sp) => void afterEnable(s, sp)}
            onCancel={spaces.length ? () => setDialog(null) : undefined} />
        ) : <div className="spr-card dim">Все проекты уже работают спринтами.</div>}
        {!canManageAll && <p className="dim">Спринты для проекта включает руководитель или ответственный за проект.</p>}
      </div>
    );
  }

  const progressPill = d && d.sprint.status !== 'closed'
    ? `${d.progress.done} из ${d.progress.total}${d.progress.unit === 'points' ? ` ${plural(d.progress.total, 'очка', 'очков', 'очков')}` : ''} · осталось ${d.sprint.daysLeft} ${plural(d.sprint.daysLeft, 'день', 'дня', 'дней')}`
    : null;

  return (
    <div className={`spr${full ? ' spr-full' : ''}`}>
      {crumbs}
      <div className="spr-head">
        <h1>{title}</h1>
        <Select ariaLabel="Проект" value={spaceId} onValueChange={(v) => { if (v === '__add') { setDialog('enable'); return; } setSpaceId(v); writeMem(full, { space: v }); setSprintId(''); }}
          options={[...spaces.map((s) => ({ value: s.id, label: s.kind === 'team' ? s.title : s.title })), { value: '__add', label: full ? '+ Команда или проект' : '+ Подключить проект' }]} />
        <Select ariaLabel="Спринт" value={sprintId} onValueChange={setSprintId}
          options={sprints.map((s) => ({ value: s.id, label: `${sprintLabel(s)}${s.status === 'closed' ? ' · завершён' : s.status === 'planned' ? ' · следующий' : ''}` }))} placeholder="Спринт" />
        {progressPill && <span className="spr-pill">{progressPill}</span>}
        <div className="spr-head-right">
          {!full && <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" title="Scrum: оценки, роли, стендап, спринт по нескольким проектам" onClick={() => navigate({ section: 'projects', view: 'scrum' })}>Перейти на полный спринт</button>}
          {full && <button type="button" className="ui-btn ui-btn-ghost ui-btn-md" onClick={() => navigate({ section: 'projects', view: 'sprints' })}>Упрощённый спринт</button>}
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" onClick={() => setDialog('new')}>Новый спринт</button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md" aria-label="Настройки спринтов" title="Настройки спринтов" onClick={() => setDialog('settings')}>⚙</button>
          <button type="button" className="ui-btn ui-btn-primary ui-btn-md" disabled={!d || d.sprint.status === 'closed'} onClick={() => void plusTask()}>+ Задача</button>
        </div>
      </div>
      {modeLine}
      <div className="spr-tabs" role="tablist" aria-label="Вкладки спринта">
        {TABS.map((t) => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => pickTab(t.key)}>{t.label}</button>)}
      </div>
      {err && <div className="error-text">{err}</div>}
      {!d ? <div className="spr-card dim">{sprintId ? 'Загрузка…' : 'Спринтов пока нет — нажмите «Новый спринт».'}</div>
        : tab === 'planning' ? <PlanningTab d={d} users={users} onChanged={() => void reload()} onOpenTask={onOpenTask} />
          : tab === 'board' ? <BoardTab d={d} onChanged={() => void reload()} onOpenTask={onOpenTask} onClose={() => setDialog('close')}
            chartOpen={chartOpen} onChart={setChartOpen} standupOpen={standupOpen} onStandup={setStandupOpen} />
            : <ResultsTab d={d} onChanged={() => void reload()} />}
      {dialog === 'new' && space && (
        <NewSprintDialog space={space} lastEnd={sprints[0]?.endsOn ?? null} users={users} onClose={() => setDialog(null)}
          onCreated={(id) => { setDialog(null); void loadSprints(space.id, id); pickTab('planning'); }} />
      )}
      {dialog === 'settings' && space && (
        <SettingsDialog space={space} users={users} projects={projects} onClose={() => setDialog(null)}
          onSaved={(s) => { setDialog(null); setSpaces((xs) => (xs ?? []).map((x) => (x.id === s.id ? s : x))); void reload(); toastSaved('Настройки спринтов сохранены'); if (s.scrum && !full) navigate({ section: 'projects', view: 'scrum' }); }}
          onDisable={canManageAll ? async () => {
            if (!(await confirmAction({ title: `Выключить спринты для «${space.title}»?`, description: 'Задачи останутся в проекте, история спринтов сохранится.', confirmLabel: 'Выключить', danger: true }))) return;
            await fetchDisable(space.id); setDialog(null); setSpaceId(''); void loadSpaces('');
          } : undefined} />
      )}
      {dialog === 'close' && d && (
        <CloseDialog detail={d} onClose={() => setDialog(null)} onClosed={(nextId) => { setDialog(null); if (space) void loadSprints(space.id, nextId ?? undefined); pickTab('results'); toastSaved(`${d.sprint.name} завершён`); }} />
      )}
      {dialog === 'task' && taskCtx && (
        <TaskCreateModal projectId={taskCtx.projectId} columnId={taskCtx.columnId} columnName={taskCtx.columnName} projectName={taskCtx.projectName}
          users={users.map((u) => ({ id: u.id, fullName: u.name })) as never} defaultManagerId={user?.id} sprintId={sprintId}
          onClose={() => { setDialog(null); setTaskCtx(null); }} onCreated={() => void reload()} />
      )}
    </div>
  );
}

async function fetchDisable(spaceId: string) {
  const { request } = await import('../../lib/api');
  await request('DELETE', `/sprints/spaces/${spaceId}`);
}
