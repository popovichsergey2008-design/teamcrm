import type { Board, Task, User } from '../types';
import { plainClick, taskHref } from '../lib/task-link';
import { Icon } from './Icon';
import { MONETIZATION_ENABLED } from '../config';
import { deadlineBadge, labelTextColor, priorityBadge } from '../lib/labels';
import { nextStep } from '../lib/board-card';
import { useAuth } from '../state/auth';

interface Props {
  board: Board;
  users: User[];
  activeTimerTask: string | null;
  onOpenTask: (task: Task) => void;
  /** #5079: спринты проекта — колонка «Спринт» в списке (нет спринтов — нет колонки). */
  sprints?: { id: string; name: string }[];
}

/** Этапы, на которых работа сдана: срок прошёл — но это не просрочка исполнителя (ТЗ-30). */
const PAUSED_STAGES = ['testing', 'review', 'approval', 'waiting_external'];

/** Списочный вид доски: задачи сгруппированы по колонкам, компактные строки. */
export function TaskListView({ board, users, activeTimerTask, onOpenTask, sprints }: Props) {
  // #4799 BOARD01: в списке тот же «чей ход», что на доске
  const me = String(useAuth().user?.id ?? '');
  const nameOf = (t: Task) => t.assignee_name ?? users.find((u) => u.id === t.assignee_id)?.fullName ?? null;
  /** Постановщик: в списке он нужен ровно затем же, зачем на доске — знать, с кого спросят. */
  const managerOf = (t: Task) => t.manager_name ?? users.find((u) => u.id === t.created_by)?.fullName ?? null;

  return (
    <div className="task-list">
      {board.columns.map((col) => (
        <div key={col.id} className="list-group">
          <div className="list-group-head">
            <span>{col.name}</span>
            <span className="ui-badge ui-badge-neutral">{col.tasks.length}</span>
          </div>
          {col.tasks.map((t) => {
            const assignee = nameOf(t);
            const manager = managerOf(t);
            const cost = t.cost_current !== undefined ? Number(t.cost_current) : null;
            const prio = priorityBadge(t.priority);
            const paused = PAUSED_STAGES.includes(col.stage_type ?? 'work') || t.approval_state === 'pending';
            // в «Готово» задача сделана, даже если её ещё не закрыли — срок не подсвечиваем
            const due = deadlineBadge(t.deadline_at, !!t.closed_at || col.stage_type === 'done', paused);
            return (
              <div key={t.id} className={`list-row ${activeTimerTask === t.id ? 'task-tracking' : ''}`}
                   role="button" tabIndex={0}
                   onClick={() => onOpenTask(t)}
                   onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpenTask(t); } }}>
                <div className="list-main">
                  {t.risk_level && !paused && col.stage_type !== 'done' && <span className={`risk-dot risk-${t.risk_level}`} title={`Риск срока: ${t.risk_level}`} />}
                  {/* Номер — как в реестре: задачу называют цифрой, а не заголовком */}
                  <span className="registry-id" title="Номер задачи">#{t.id}</span>
                  {/* #5202: название — ссылка (Ctrl/Cmd/колесо — новая вкладка), обычный клик — карточка здесь */}
                  <a className="list-title task-link" href={taskHref(t.project_id, t.id)} draggable={false} style={{ color: 'inherit', textDecoration: 'none' }}
                    onClick={(e) => { if (plainClick(e)) e.preventDefault(); else e.stopPropagation(); }}>{t.title}</a>
                  {!!t.unread && (
                    <span className="task-unread" title={`${t.unread} новых изменений с вашего последнего просмотра`}>
                      {t.unread > 99 ? '99+' : t.unread}
                    </span>
                  )}
                  {t.labels?.map((l) => <span key={l.id} className="label-chip" style={{ background: l.color, color: labelTextColor(l.color) }}>{l.name}</span>)}
                </div>
                <div className="list-side">
                  {t.approval_state === 'pending' && (
                    <span className="ui-badge ui-badge-warn" title="Работа сдана, ждёт решения постановщика">На согласовании</span>
                  )}
                  {t.is_blocked && <span className="ui-badge ui-badge-neutral badge-blocked" title={t.blocker?.need ?? undefined}>Остановлено</span>}
                  {(() => { const st = nextStep(t, col.stage_type, me); return st && !t.is_blocked ? <span className="ui-badge ui-badge-neutral" title={st.title}>{st.text}</span> : null; })()}
                  {sprints && sprints.length > 0 && (
                    <span className="ui-badge ui-badge-neutral" title="Спринт">{t.sprint_id ? sprints.find((s) => s.id === String(t.sprint_id))?.name ?? 'спринт' : 'бэклог'}</span>
                  )}
                  {prio && <span className={prio.cls} title="Приоритет">{prio.text}</span>}
                  {due && <span className={due.cls} title={due.title}>{due.text}</span>}
                  {!!t.commentsCount && <span className="ui-badge ui-badge-neutral" title="комментарии"><Icon name="chat" size={12} /> {t.commentsCount}</span>}
                  {!!t.attachmentsCount && <span className="ui-badge ui-badge-neutral" title="вложения"><Icon name="paperclip" size={12} /> {t.attachmentsCount}</span>}
                  {!!t.checklistTotal && <span className="ui-badge ui-badge-neutral" title="чек-лист"><Icon name="check" size={12} /> {t.checklistDone}/{t.checklistTotal}</span>}
                  {MONETIZATION_ENABLED && cost !== null && (
                    <span className="ui-badge ui-badge-neutral" title="Себестоимость">₽ {cost.toLocaleString('ru-RU', { maximumFractionDigits: 0 })}</span>
                  )}
                  {assignee ? (
                    <span className="assignee-chip" title={`Исполнитель: ${assignee}`}>
                      <span className="avatar-xs avatar-ph">{assignee[0]?.toUpperCase()}</span>
                      {assignee}
                    </span>
                  ) : (
                    <span className="dim list-noassignee">— не назначен —</span>
                  )}
                  {manager && (
                    <span className="manager-chip" title={`Постановщик: ${manager}`}>
                      <Icon name="send" size={11} /> от {manager}
                    </span>
                  )}
                </div>
              </div>
            );
          })}
          {col.tasks.length === 0 && <div className="muted list-empty">Нет задач</div>}
        </div>
      ))}
    </div>
  );
}
