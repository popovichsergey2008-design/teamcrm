import { useCallback, useEffect, useMemo, useState } from 'react';
import { Icon } from '../../components/Icon';
import { api, ApiError } from '../../lib/api';
import { navigate } from '../../lib/router';
import { useAuth } from '../../state/auth';
import { Select } from '../../components/ui/select';
import { useIsPhone } from '../../hooks/useMediaQuery';
import { confirmAction } from '../../components/ui/dialog';
import { toastSaved } from '../../lib/notifications';
import { ProjectsSwitch } from '../../components/ProjectsSwitch';
import { TaskCreateModal } from '../../components/TaskCreateModal';
import { Space, SprintDetail, SprintShort, sprintLabel, sprintsApi, plural, sprintTag, sprintWhen } from './sprints-api';
import { EnableSprints } from './EnableSprints';
import { GoalFirst, HowItWorks, Term } from './SprintHelp';
import { CloseDialog, NewSprintDialog, SettingsDialog } from './SprintDialogs';
import { PlanningTab } from './PlanningTab';
import { BoardTab } from './BoardTab';
import { ResultsTab } from './ResultsTab';
import './sprints.css';

type Tab = 'planning' | 'board' | 'results';
const TABS: { key: Tab; label: string }[] = [{ key: 'planning', label: 'Планирование' }, { key: 'board', label: 'Доска' }, { key: 'results', label: 'Итоги' }];
const memKey = (full: boolean) => `qevo.sprints.${full ? 'full' : 'simple'}`;
const readMem = (full: boolean): { space?: string; tab?: Tab } => { try { return JSON.parse(localStorage.getItem(memKey(full)) ?? '{}'); } catch { return {}; } };
const writeMem = (full: boolean, m: { space?: string; tab?: Tab }) => { try { localStorage.setItem(memKey(full), JSON.stringify({ ...readMem(full), ...m })); } catch { /* только до перезагрузки */ } };

/**
 * Страница «Задачи, проекты и спринты → Спринты» (#5079) и «Scrum» (#5078, полный режим: шапка
 * «Scrum», команды из нескольких проектов и проекты со Scrum). Шапка: проект, спринт,
 * «сделано N из M · осталось K дней», «Новый спринт», ⚙ и «+ Задача» (сразу в спринт).
 * Под шапкой три вкладки. Последний проект и вкладка запоминаются.
 */
export function SprintsPage({ onOpenTask }: { onOpenTask: (projectId: string, taskId: string) => void }) {
  const { user } = useAuth();
  const q = useMemo(() => new URLSearchParams(window.location.search), []);
  const [spaces, setSpaces] = useState<Space[] | null>(null);
  const [enableable, setEnableable] = useState<{ id: string; name: string }[]>([]);
  const [projects, setProjects] = useState<{ id: string; name: string }[]>([]);
  const [canManageAll, setCanManageAll] = useState(false);
  const [spaceId, setSpaceId] = useState<string>(() => readMem(false).space ?? '');
  const [sprints, setSprints] = useState<SprintShort[]>([]);
  const [sprintId, setSprintId] = useState<string>(q.get('sprint') ?? '');
  const [tab, setTab] = useState<Tab>(() => (['planning', 'board', 'results'].includes(q.get('tab') ?? '') ? q.get('tab') as Tab : readMem(false).tab ?? 'planning'));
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
      // 30.11 (п. 12): один подпункт «Спринты» — все проекты и команды; режим Scrum — по настройке проекта
      const r = await sprintsApi.spaces('full');
      const list = r.spaces;
      setSpaces(list); setEnableable(r.enableable); setProjects(r.projects); setCanManageAll(r.canManage);
      const want = prefer ?? spaceId;
      const pick = list.find((s) => s.id === want) ?? list[0];
      if (pick) { setSpaceId(pick.id); writeMem(false, { space: pick.id }); }
    } catch (e) { setErr(e instanceof ApiError ? e.message : 'Не загрузилось'); setSpaces([]); }
  }, [spaceId]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void loadSpaces(); }, []);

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

  const phone = useIsPhone();
  const pickTab = (t: Tab) => { setTab(t); writeMem(false, { tab: t }); };
  const space = spaces?.find((s) => s.id === spaceId) ?? null;
  /** Режим страницы — по выбранному проекту: Scrum включён в его ⚙ или нет (баг 11). */
  const full = !!space?.scrum;

  const afterEnable = async (sid: string, sprint: string) => {
    setDialog(null);
    window.dispatchEvent(new Event('teamcrm:sprints-changed'));
    await loadSpaces(sid);
    await loadSprints(sid, sprint);
    pickTab('planning');
    // п. 10: при включении спринтов предложить встречи «Планирование спринта» и «Обзор и ретро»
    if (await confirmAction({ title: 'Создать встречи спринта в Календаре?', description: 'Каждый спринт: в день старта — «Планирование спринта», в последний день — «Обзор и ретро»: показать сделанное и решить, что менять. Для всей команды проекта.', confirmLabel: 'Создать встречи', cancelLabel: 'Не сейчас' })) {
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

  const title = 'Спринты';
  /*
    #5078: «Спринты» и «Scrum» — разные режимы, и это видно сразу: своя шапка, свой цвет и
    строка «что входит», даже пока спринты нигде не включены.
  */
  const modeLine = full
    ? <div className="spr-mode"><span className="spr-mode-badge">Режим Scrum</span> <Term k="points">оценка задач</Term> · <Term k="owner">владелец продукта</Term> · <Term k="master">скрам-мастер</Term>{space?.standupEnabled && <> · <Term k="standup">стендап</Term></>} · <Term k="velocity">скорость команды</Term></div>
    : <HowItWorks />;
  // #5507 п. 5: на телефоне вместо пути — тот же переключатель, иначе к проектам не вернуться
  const crumbs = phone ? (
    <div style={{ margin: '0 -12px' }}><ProjectsSwitch value="sprints" onChange={(v) => { if (v === 'projects') navigate({ section: 'projects' }); }} /></div>
  ) : (
    <div className="spr-crumbs">
      <button type="button" onClick={() => navigate({ section: 'projects' })}>Задачи, проекты и спринты</button> / {title}
    </div>
  );

  if (spaces === null) return <div className={`spr${full ? ' spr-full' : ''}`}>{crumbs}<h1 style={{ margin: 0 }}>{title}</h1>{modeLine}<div className="dim">Загрузка…</div></div>;

  // нет ни одного проекта со спринтами — экран включения (п. 0)
  if (!spaces.length || dialog === 'enable') {
    return (
      <div className={`spr${full ? ' spr-full' : ''}`}>
        {crumbs}
        <div className="spr-head"><h1>{title}</h1>
        </div>
        {err && <div className="error-text">{err}</div>}
        {enableable.length ? (
          <EnableSprints projects={enableable} users={users} me={user?.id ? String(user.id) : undefined} full onEnabled={(s, sp) => void afterEnable(s, sp)}
            onCancel={spaces.length ? () => setDialog(null) : undefined} />
        ) : <div className="spr-card dim">{projects.length === 0 ? 'Проектов пока нет. Создайте проект — и в нём можно начать спринт.' : 'Все проекты уже работают спринтами.'}</div>}
        {!canManageAll && <p className="dim">Спринты для проекта включает руководитель или ответственный за проект.</p>}
      </div>
    );
  }

  const progressPill = d && d.sprint.status !== 'closed'
    ? `${d.progress.done} из ${d.progress.total}${d.progress.unit === 'points' ? ` ${plural(d.progress.total, 'очка', 'очков', 'очков')}` : ''} · ${sprintWhen(d)}`
    : null;

  return (
    <div className={`spr${full ? ' spr-full' : ''}`}>
      {crumbs}
      <div className="spr-head">
        <h1>{title}</h1>
        <Select ariaLabel="Проект" value={spaceId} onValueChange={(v) => { if (v === '__add') { setDialog('enable'); return; } setSpaceId(v); writeMem(full, { space: v }); setSprintId(''); }}
          options={[...spaces.map((s) => ({ value: s.id, label: s.kind === 'team' ? s.title : s.title })), { value: '__add', label: '+ Проект или команда' }]} />
        <Select ariaLabel="Спринт" className="spr-pick" value={sprintId} onValueChange={(v) => { if (v === '__new') { setDialog('new'); return; } setSprintId(v); }}
          options={[...sprints.map((s) => ({ value: s.id, label: `${sprintLabel(s)}${s.status === 'closed' ? ' · завершён' : sprintTag(s.label)}` })), ...(phone ? [{ value: '__new', label: '+ Новый спринт' }] : [])]} placeholder="Спринт" />
        {progressPill && <span className="spr-pill">{progressPill}</span>}
        <div className="spr-head-right">
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md spr-new" onClick={() => setDialog('new')}>Новый спринт</button>
          <button type="button" className="ui-btn ui-btn-outline ui-btn-md spr-gear" aria-label="Настройки спринтов" title="Настройки спринтов" onClick={() => setDialog('settings')}><Icon name="settings" size={15} /> <span className="spr-set-lbl">Настройки спринта</span></button>
          <button type="button" className="ui-btn ui-btn-primary ui-btn-md spr-plus" disabled={!d || d.sprint.status === 'closed'} onClick={() => void plusTask()}>+ Задача</button>
        </div>
      </div>
      {modeLine}
      <div className="spr-tabs" role="tablist" aria-label="Вкладки спринта">
        {TABS.map((t) => <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} onClick={() => pickTab(t.key)}>{t.label}</button>)}
      </div>
      {err && <div className="error-text">{err}</div>}
      {d && tab !== 'results' && <GoalFirst key={d.sprint.id} d={d} onSaved={() => void reload()} />}
      {!d ? <div className="spr-card dim">{sprintId ? 'Загрузка…' : 'Спринтов пока нет — нажмите «Новый спринт».'}</div>
        : tab === 'planning' ? <PlanningTab d={d} users={users} onChanged={() => void reload()} onOpenTask={onOpenTask} />
          : tab === 'board' ? <BoardTab d={d} onChanged={() => void reload()} onOpenTask={onOpenTask} onClose={() => setDialog('close')}
            chartOpen={chartOpen} onChart={setChartOpen} standupOpen={standupOpen} onStandup={setStandupOpen} />
            : <ResultsTab d={d} onChanged={() => void reload()} />}
      {dialog === 'new' && space && (
        <NewSprintDialog space={space} lastEnd={sprints[0]?.endsOn ?? null} count={sprints.length} users={users} onClose={() => setDialog(null)}
          onCreated={(id) => { setDialog(null); void loadSprints(space.id, id); pickTab('planning'); }} />
      )}
      {dialog === 'settings' && space && (
        <SettingsDialog space={space} users={users} projects={projects} current={d?.sprint ? { id: d.sprint.id, name: d.sprint.name } : null} onClose={() => setDialog(null)}
          onSaved={(s) => { setDialog(null); setSpaces((xs) => (xs ?? []).map((x) => (x.id === s.id ? s : x))); void reload(); toastSaved('Настройки спринтов сохранены'); }}
          onDisable={canManageAll ? async () => {
            if (!(await confirmAction({ title: `Выключить спринты для «${space.title}»?`, description: 'Задачи останутся в проекте, история спринтов сохранится.', confirmLabel: 'Выключить', danger: true }))) return;
            await fetchDisable(space.id); setDialog(null); setSpaceId(''); void loadSpaces('');
          } : undefined} />
      )}
      {dialog === 'close' && d?.sprint.started && d.sprint.status !== 'closed' && (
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
