import { plural } from '../lib/locale';
import { fromWall, sameAppDay, wall } from '../lib/app-tz';
import { useCallback, useEffect, useState, Suspense, lazy } from 'react';
import { Icon } from '../components/Icon';
import { BottomSheet, SheetAction } from '../components/BottomSheet';
import { EmptyState } from '../components/EmptyState';
import { SkeletonList } from '../components/Skeleton';
import { api, ApiError } from '../lib/api';
import { cached, dropCache } from '../lib/cache';
import { deadlineBadge, priorityBadge } from '../lib/labels';
import { useAuth } from '../state/auth';
import { helloName } from '../lib/hello-name';
import type { Approval, Task } from '../types';
import { ApprovalCard } from '../components/ApprovalCard';
import { LeftoversDialog, leftoversSeenToday } from '../components/LeftoversDialog';
import { OnboardingCard } from '../components/OnboardingCard';
import { AssistantPings } from '../components/AssistantPings';
import { MeetingAgenda } from '../components/MeetingAgenda';
import { Avatar } from '../components/ui/avatar';
import { Badge } from '../components/ui/badge';
import { Button } from '../components/ui/button';
import { Toggle } from '../components/ui/toggle';
import { lazyComponent } from '../lib/lazy';
import { MyStatusBar } from '../components/MyStatusBar';
import type { FocusToday } from '../lib/api';
// приглашение на демо ИИ-созвона (ТЗ-24) — отдельным куском, не в стартовой сборке
const AiDemoInvite = lazy(() => import('../components/AiDemoInvite'));

/*
  Новый «Фокус дня» (ТЗ-16) — отдельным куском сборки: пока организации его не
  включили, первый экран не платит за него ни байтом.
*/
const FocusDayPage = lazyComponent(
  () => import('./FocusDayPage').then((m) => m.FocusDayPage),
  <div className="focus-page"><SkeletonList rows={4} /></div>,
);

/** Задача из сквозной выборки — с именем проекта и колонки (доска не одна). */
type CrossTask = Task & { project_name: string; column_name: string };

/**
 * «Фокус дня» — экран, с которого начинается рабочий день.
 *
 * Три колонки из ТЗ, собранные на уже существующих данных:
 *   1. Требует моего решения — сдали и ждут приёмки;
 *   2. Что делать сегодня — сроки на сегодня, просрочка и срочное;
 *   3. Поручено мной — что я отдал другим и как оно движется.
 *
 * Порядок колонок не случаен: сначала разблокируй коллег, потом делай своё.
 * Ровно этому правилу учат команду при внедрении.
 *
 * Чего здесь пока нет и что честнее не изображать: сортировки «по важности» силами
 * ИИ, оценки «5 часов 30 минут» и утреннего брифинга. Для первого нужны оценки
 * времени, которых в задачах почти нет, для второго — согласования как сущность.
 */

const isOverdue = (t: CrossTask) => !!t.deadline_at && !t.closed_at && new Date(t.deadline_at) < new Date();

/** Дата в формате ГГГГ-ММ-ДД по местным часам: сервер живёт в UTC, а день — у человека. */
function localDay(offsetDays = 0): string {
  const d = wall();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function endOfToday(): number {
  const d = wall();
  d.setHours(23, 59, 59, 999);
  return fromWall(d).getTime();
}

function greeting(): string {
  const h = wall().getHours();
  if (h < 5) return 'Доброй ночи';
  if (h < 12) return 'Доброе утро';
  if (h < 18) return 'Добрый день';
  return 'Добрый вечер';
}

const DATE_FMT = { format: (d: Date) => d.toLocaleDateString('ru-RU', { weekday: 'long', day: 'numeric', month: 'long' }) }; // #5424

function FocusCard({ task, side, onOpen, onPlan }: {
  task: CrossTask;
  /** что показать справа: кто поручил или кому поручено */
  side: 'manager' | 'assignee' | null;
  onOpen: () => void;
  /** планирование дня: доступно только по своим задачам */
  onPlan?: (date: string | null) => void;
}) {
  const prio = priorityBadge(task.priority);
  const stage = (task as { stage?: string }).stage;
  const due = deadlineBadge(task.deadline_at, !!task.closed_at || stage === 'done', !!stage && stage !== 'work' && stage !== 'done');
  const who = side === 'manager' ? task.manager_name : side === 'assignee' ? task.assignee_name : null;
  const checklist = task.checklistTotal
    ? `${task.checklistDone ?? 0} из ${task.checklistTotal}`
    : null;

  /*
    Быстрые действия — нижним листом (ТЗ-9, волна 5).

    Мелкие кнопки «В сегодня / На завтра» на телефоне — цель для мыши, не для пальца.
    Кнопка «⋯» открывает лист с теми же действиями крупно; на компьютере она тоже есть,
    а мелкие кнопки остаются — они быстрее одним щелчком.
  */
  const [sheet, setSheet] = useState(false);
  const planToday = task.focus_date === localDay();
  return (
    <div
      className={`focus-card${isOverdue(task) ? ' focus-card-late' : ''}`}
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
    >
      {onPlan && (
        <button
          className="focus-card-more"
          onClick={(e) => { e.stopPropagation(); setSheet(true); }}
          title="Действия"
          aria-label="Действия с задачей"
          aria-haspopup="dialog"
        >
          <Icon name="more" size={16} />
        </button>
      )}
      {sheet && onPlan && (
        <BottomSheet title={task.title} onClose={() => setSheet(false)}>
          <SheetAction icon={<Icon name="board" size={18} />} label="Открыть карточку" hint={task.project_name} onClick={() => { setSheet(false); onOpen(); }} />
          {planToday
            ? <SheetAction icon={<Icon name="close" size={18} />} label="Убрать из плана на сегодня" onClick={() => { setSheet(false); onPlan(null); }} />
            : <SheetAction icon={<Icon name="target" size={18} />} label="В план на сегодня" hint="личный план, не срок" onClick={() => { setSheet(false); onPlan(localDay()); }} />}
          <SheetAction icon={<Icon name="calendar" size={18} />} label="На завтра" onClick={() => { setSheet(false); onPlan(localDay(1)); }} />
        </BottomSheet>
      )}
      <span className="focus-card-title">{task.title}</span>
      <span className="focus-card-meta">
        <Badge tone="outline" title="Проект">{task.project_name}</Badge>
        {prio && (
          <Badge tone={prio.tone} title="Приоритет">
            <Icon name={prio.tone === 'danger' ? 'zap' : prio.tone === 'warn' ? 'arrow-up' : 'arrow-down'} size={11} />{prio.label}
          </Badge>
        )}
        {due && <Badge tone={due.tone} title={due.title}><Icon name="clock" size={11} />{due.label}</Badge>}
        {checklist && <span className="focus-check"><Icon name="check-circle" size={13} /> {checklist}</span>}
      </span>
      {onPlan && (
        // Планирование — отдельной строкой и явными словами: «сегодня» это личный план,
        // а не срок. Кнопка не должна читаться как перенос обязательства перед другими.
        <span className="focus-plan" onClick={(e) => e.stopPropagation()}>
          {planToday
            ? <Toggle pressed onPressedChange={() => onPlan(null)} title="Убрать из личного плана на сегодня"><Icon name="target" size={13} /> В плане на сегодня</Toggle>
            : <Toggle pressed={false} onPressedChange={() => onPlan(localDay())} title="Личный план, не срок"><Icon name="target" size={13} /> В сегодня</Toggle>}
          <Toggle pressed={false} onPressedChange={() => onPlan(localDay(1))}><Icon name="calendar" size={13} /> На завтра</Toggle>
        </span>
      )}
      {who && (
        <span className="focus-card-who">
          <Avatar name={who} size={18} />
          {who}
          {task.risk_level && task.risk_level !== 'green' && (
            <span className={`risk-dot risk-${task.risk_level}`} title="Риск срока" />
          )}
        </span>
      )}
    </div>
  );
}

/** Прогрев по наведению на пункт меню: к клику данные уже здесь. */
export function prefetchFocus() {
  // новый «Фокус дня» включён (флаг с прошлого входа) — греем его данные, а не прежнего экрана
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i) ?? '';
      if (k.startsWith('teamcrm.focusV2.') && localStorage.getItem(k) === '1') { FocusDayPage.preload(); void api.focusToday().catch(() => undefined); return; }
    }
  } catch { /* приватное окно */ }
  cached('focus:all', () => api.mobileFocus());
}

type FocusProps = {
  onOpenTask: (projectId: string, taskId: string) => void;
  /** войти в созвон встречи прямо из повестки */
  onJoinCall: (roomId: string) => void;
  /** экран остаётся смонтированным в фоне — в это время он не ходит в сеть */
  active?: boolean;
};

/** Включён ли у организации новый фокус — помним, чтобы не мелькал старый экран. */
const flagKey = (tenantId?: string) => `teamcrm.focusV2.${tenantId ?? ''}`;
function writeFlag(tenantId: string | undefined, on: boolean) {
  try { if (on) localStorage.setItem(flagKey(tenantId), '1'); else localStorage.removeItem(flagKey(tenantId)); } catch { /* приватное окно */ }
}

/**
 * «Фокус дня»: новый экран (ТЗ-16), если организация его включила, иначе прежний.
 * Сервер на выключенном флаге отвечает коротким `{ enabled: false }` и ничего не собирает.
 */
export function FocusPage(props: FocusProps) {
  const { user } = useAuth();
  const [day, setDay] = useState<FocusToday | null>(null);

  useEffect(() => {
    if (!props.active) return;
    let alive = true;
    // #5496 п. 5: код экрана грузим вместе с данными, а не после них
    try { if (localStorage.getItem(flagKey(user?.tenantId)) === '1') FocusDayPage.preload(); } catch { /* приватное окно */ }
    api.focusToday()
      .then((d) => { if (!alive) return; setDay(d); writeFlag(user?.tenantId, d.enabled); })
      .catch(() => { if (alive) setDay({ enabled: false }); });
    return () => { alive = false; };
  }, [props.active, user?.tenantId]);

  if (day?.enabled) return <FocusDayPage initial={day} {...props} />;
  // #5435: пока не знаем, какой экран, — заготовка. Раньше на первом входе успевал
  // смонтироваться прежний экран и тянул свои 700 КБ задач, которые новому не нужны.
  if (!day) return <div className="focus-page"><SkeletonList rows={4} /></div>;
  return <LegacyFocusPage {...props} />;
}

function LegacyFocusPage({ onOpenTask, onJoinCall, active = true }: FocusProps) {
  const { user } = useAuth();
  // План дня — личный план исполнителя; соисполнителю сервер отказывает (403), и
  // кнопка молча откатывалась. Ему показываем задачу без кнопок плана.
  const canPlan = (t: Task) => String(t.assignee_id) === String(user?.id);
  const [mine, setMine] = useState<CrossTask[]>([]);
  const [delegated, setDelegated] = useState<CrossTask[]>([]);
  const [review, setReview] = useState<CrossTask[]>([]);
  const [approvals, setApprovals] = useState<Approval[]>([]);
  // вчерашние хвосты: спрашиваем один раз в день и только если они есть
  const [tails, setTails] = useState<(CrossTask)[] | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState('');
  const [showRest, setShowRest] = useState(false);

  const load = useCallback(async (fresh = false) => {
    setErr('');
    if (fresh) dropCache('focus:');
    try {
      // Одним запросом (ТЗ-9): четыре отдельных на телефоне — четыре шанса поймать
      // таймаут в лифте. Закрытые в «моих» нужны для полосы прогресса дня.
      const all = await cached('focus:all', () => api.mobileFocus());
      setMine(all.mine); setDelegated(all.delegated); setReview(all.review); setApprovals(all.approvals);
    } catch (e) {
      setErr(e instanceof ApiError ? e.message : 'Не удалось загрузить задачи');
    } finally {
      setLoading(false);
    }
  }, []);

  // Разбор хвостов — при первом за день открытии экрана. Не при каждом заходе:
  // вопрос, который задают по десять раз, перестают читать.
  useEffect(() => {
    if (!active || leftoversSeenToday(localDay())) return;
    api.leftovers(localDay())
      .then((rows) => { if (rows.length) setTails(rows as CrossTask[]); })
      .catch(() => undefined);
  }, [active]);

  useEffect(() => {
    if (!active) return;
    load();
    // Задачу могли закрыть из карточки или доски — экран не должен врать.
    // В фоне не обновляемся: незачем ходить в сеть ради невидимого экрана,
    // всё равно перечитаем при возврате.
    const refresh = () => load(true);
    window.addEventListener('teamcrm:tasks-changed', refresh);
    return () => window.removeEventListener('teamcrm:tasks-changed', refresh);
  }, [load, active]);

  const till = endOfToday();
  const day = localDay();
  const open = mine.filter((t) => !t.closed_at);
  // День — это срок на сегодня, личный план на сегодня и срочное. Задача без срока
  // раньше не попадала в день вовсе, и её приходилось помнить в голове.
  const today = open.filter((t) =>
    (t.deadline_at && new Date(t.deadline_at).getTime() <= till)
    || t.focus_date === day
    || t.priority === 'urgent');
  const rest = open.filter((t) => !today.includes(t));
  const doneToday = mine.filter((t) => t.closed_at && sameAppDay(t.closed_at));
  const planned = today.length + doneToday.length;
  const donePct = planned ? Math.round((doneToday.length / planned) * 100) : 0;

  const openTask = (t: CrossTask) => onOpenTask(t.project_id, t.id);

  /**
   * Планирование дня. Список правим сразу, не дожидаясь сети: человек нажал «в сегодня»
   * и должен увидеть перемещение, а не задержку. Ошибка вернёт всё назад перезагрузкой.
   */
  const plan = async (task: CrossTask, date: string | null) => {
    setMine((prev) => prev.map((t) => (t.id === task.id ? { ...t, focus_date: date } : t)));
    try {
      await api.setFocusDate(task.id, date);
    } catch {
      load(true);
    }
  };

  return (
    <div className="focus-page focus-v2">
      <div className="focus-head">
        <div>
          {/* ТЗ 10.11: пока имя не введено в «Давайте познакомимся», — без имени (не начало почты) */}
          <div className="focus-hello">{greeting()}{helloName(user) ? `, ${helloName(user)}` : ''}!</div>
          <div className="dim">{DATE_FMT.format(new Date())}</div>
        </div>
        <div className="focus-progress-box">
          <div className="focus-progress-line">
            <span>{doneToday.length} из {planned} на сегодня</span>
            <span className="dim">{donePct}%</span>
            {planned === 0 && rest.length > 0 && (
              <button type="button" className="bb-link" onClick={() => { setShowRest(true); window.setTimeout(() => document.querySelector('.focus-more')?.scrollIntoView({ behavior: 'smooth' }), 60); }}>
                Ещё {rest.length} {plural(rest.length, 'задача', 'задачи', 'задач')}
              </button>
            )}
          </div>
          <div
            className="focus-progress"
            role="progressbar"
            aria-valuenow={donePct}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-label={`Закрыто ${doneToday.length} из ${planned} задач на сегодня`}
          >
            <span style={{ width: `${donePct}%` }} />
          </div>
        </div>
      </div>

      {/* Свой статус — там, где начинают день (#1535): раньше он жил только в меню профиля. */}
      <MyStatusBar userId={user?.id} />

      {err && <div className="tv2-callout tv2-callout-danger" role="alert"><Icon name="alert" size={15} /> {err}</div>}

      {/*
        Путь владельца — над всем остальным и только пока он не пройден (ТЗ-11).

        Выше повестки и напоминаний: у того, кто вошёл впервые, ни встреч, ни
        напоминаний ещё нет, а колонки пусты — и без подсказки экран отвечает
        «у вас ничего нет» вместо «начните отсюда».
      */}
      <Suspense fallback={null}><AiDemoInvite /></Suspense>
      <OnboardingCard />

      {/* Повестка — первой: встреча начнётся через пять минут, а списки подождут */}
      <MeetingAgenda onJoin={onJoinCall} />

      {/* Напоминания ассистента выше списков: это то, что уже просрочено или зависло,
          и смотреть на них после плана на день поздно. */}
      <AssistantPings
        today={day}
        onOpenTask={onOpenTask}
        onPlanned={() => load(true)}
      />

      {tails && tails.length > 0 && (
        <LeftoversDialog
          tasks={tails}
          today={localDay()}
          onClose={() => setTails(null)}
          onDone={() => { setTails(null); load(true); }}
        />
      )}

      <div className="focus-columns">
        <section className="focus-col">
          <h3 className="focus-col-head">
            <Icon name="alert" size={15} /> Требует моего решения
            {review.length + approvals.length > 0 && (
              <span className="focus-col-count">{review.length + approvals.length}</span>
            )}
          </h3>
          {loading && <SkeletonList rows={3} />}
          {!loading && review.length + approvals.length === 0 && (
            <EmptyState
              icon="check-circle"
              compact
              title="Ничего не ждёт вас"
              hint="Сюда попадают сданные на проверку задачи и вопросы, на которые нужен ваш ответ."
            />
          )}

          {/* Согласования выше сданных работ: это чистое «да/нет» на минуту,
              а проверка результата требует времени и внимания. */}
          {approvals.map((a) => (
            <ApprovalCard
              key={a.id}
              approval={a}
              onOpenTask={onOpenTask}
              onDecided={(id) => {
                setApprovals((prev) => prev.filter((x) => x.id !== id));
                dropCache('focus:');
                // счётчик раздела считает согласования — он обязан обновиться сразу
                window.dispatchEvent(new Event('teamcrm:tasks-changed'));
              }}
            />
          ))}
          {review.map((t) => <FocusCard key={t.id} task={t} side="assignee" onOpen={() => openTask(t)} />)}
        </section>

        <section className="focus-col">
          <h3 className="focus-col-head">
            <Icon name="target" size={15} /> Что делать сегодня
            {today.length > 0 && <span className="focus-col-count">{today.length}</span>}
          </h3>
          {loading && <SkeletonList rows={4} />}
          {!loading && today.length === 0 && (
            <EmptyState
              icon="target"
              compact
              title="На сегодня сроков нет"
              hint="Здесь собираются задачи со сроком на сегодня, просроченные и срочные."
            />
          )}
          {today.map((t) => (
            <FocusCard key={t.id} task={t} side="manager" onOpen={() => openTask(t)} onPlan={canPlan(t) ? (d) => plan(t, d) : undefined} />
          ))}

          {rest.length > 0 && (
            <>
              <Button variant="ghost" size="sm" className="focus-more" onClick={() => setShowRest((v) => !v)}>
                <Icon name={showRest ? 'chevron-up' : 'chevron-down'} size={14} />
                {showRest ? 'Скрыть' : `Ещё ${rest.length} моих задач без срока на сегодня`}
              </Button>
              {showRest && rest.map((t) => (
                <FocusCard key={t.id} task={t} side="manager" onOpen={() => openTask(t)} onPlan={canPlan(t) ? (d) => plan(t, d) : undefined} />
              ))}
            </>
          )}
        </section>

        <section className="focus-col">
          <h3 className="focus-col-head">
            <Icon name="send" size={15} /> Поручено мной
            {delegated.length > 0 && <span className="focus-col-count">{delegated.length}</span>}
          </h3>
          {loading && <SkeletonList rows={3} />}
          {!loading && delegated.length === 0 && (
            <EmptyState
              icon="send"
              compact
              title="Вы никому не поручали задач"
              hint="Назначьте исполнителя в карточке — задача появится здесь вместе со сроком и риском."
            />
          )}
          {delegated.map((t) => <FocusCard key={t.id} task={t} side="assignee" onOpen={() => openTask(t)} />)}
        </section>
      </div>
    </div>
  );
}
