import { Injectable } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { ProjectsRepository } from '../projects/projects.repository';
import { TasksRepository, TaskRow } from '../tasks/tasks.repository';
import { TaskReadsRepository } from '../tasks/task-reads.repository';
import { TaskCardRepository } from '../taskcard/taskcard.repository';
import { UsersRepository } from '../users/users.repository';
import { FlowRepository } from '../flow/flow.repository';

/** client-представление задачи — без финансов и внутренних метрик (фичи №9/№8).
 *  Дата прогноза и цвет светофора клиенту видны; cost_current и risk_pct — нет. */
function toClientTask(t: TaskRow & { risk_pct?: unknown }) {
  const { cost_current, risk_pct, ...rest } = t;
  void cost_current;
  void risk_pct;
  return rest;
}

/** Столько дней завершённые видны в «Готово» сразу — как RECENT_DONE_DAYS на экране, с запасом в день. */
const RECENT_DAYS = 15;

@Injectable()
export class BoardService {
  constructor(
    private readonly projects: ProjectsRepository,
    private readonly tasks: TasksRepository,
    private readonly card: TaskCardRepository,
    private readonly users: UsersRepository,
    private readonly reads: TaskReadsRepository,
    private readonly flow: FlowRepository,
  ) {}

  async getBoard(tenantId: string, projectId: string, role: string, userId: string, onlyTask?: string, recent = false) {
    const project = await this.projects.findById(tenantId, projectId);
    if (!project) throw AppException.notFound('Project not found');
    /*
      Закрытый проект не открывается по прямой ссылке.

      Список он уже не показывает, но адрес доски знают все, кому его хоть раз
      прислали, — и без этой проверки «видно только своим» держалось бы на том, что
      ссылку никто не сохранил.
    */
    if (!(await this.projects.canSee(tenantId, projectId, { userId, role }))) {
      throw AppException.forbidden('Этот проект доступен только его участникам');
    }

    // #5492: запросы доски независимы — ждём их вместе, а не друг за другом
    // #5435: одна карточка и «недавнее» — сначала какие задачи, потом подробности только по ним
    const picked = onlyTask || recent
      ? await this.tasks.listByProject(tenantId, projectId, onlyTask ? { only: onlyTask } : { recentDays: RECENT_DAYS }) : null;
    const ids = picked ? picked.map((t) => String(t.id)) : null;
    const [columns, tasks, people, meta, parts, unread, blockers, links, timing] = await Promise.all([
      this.projects.listColumns(tenantId, projectId),
      picked ?? this.tasks.listByProject(tenantId, projectId),
      this.users.listByTenant(tenantId),
      this.card.boardMeta(tenantId, projectId, ids),
      // соисполнители и наблюдатели — одним запросом на доску, а не по запросу на карточку
      this.tasks.participantsByProject(tenantId, projectId, ids),
      this.reads.byProject(tenantId, userId, projectId, ids),
      /*
        #4798 / #4799: чей сейчас ход и почему задача стоит — препятствие, ожидание другой
        задачи, сколько она на этапе и когда по ней было хоть что-то.
      */
      this.flow.blockersByProject(tenantId, projectId),
      this.flow.linksByProject(tenantId, projectId),
      this.flow.timingByProject(tenantId, projectId, ids),
    ]);
    const older = new Map(recent && !onlyTask
      ? (await this.tasks.olderByColumn(tenantId, projectId, RECENT_DAYS)).map((x) => [String(x.column_id), x.n]) : []);
    const isClient = role === 'client';

    // карта id → имя для подписи исполнителя/руководителя на карточках
    const nameById = new Map<string, string>();
    for (const u of people) nameById.set(String(u.id), u.full_name);
    const nameOf = (id: string | null | undefined) => (id ? nameById.get(String(id)) ?? null : null);

    // обогащение карточек: метки + счётчики (комментарии/вложения/чеклист)
    const { labels, counts } = meta;
    const partsByTask = new Map<string, { userId: string; role: string; fullName: string }[]>();
    for (const p of parts) {
      const arr = partsByTask.get(p.task_id) ?? [];
      arr.push({ userId: p.user_id, role: p.role, fullName: p.full_name });
      partsByTask.set(p.task_id, arr);
    }
    const labelsByTask = new Map<string, any[]>();
    for (const l of labels) {
      const arr = labelsByTask.get(l.task_id) ?? [];
      arr.push({ id: l.id, name: l.name, color: l.color });
      labelsByTask.set(l.task_id, arr);
    }
    const countsByTask = new Map<string, any>();
    for (const c of counts) countsByTask.set(c.task_id, c);
    // Сколько на карточке НОВОГО лично для смотрящего. Значки «💬 3» и «📎 2» рядом
    // показывают, сколько всего, — и задача с тремя вчерашними комментариями выглядела
    // так же, как задача с тремя сегодняшними.
    const unreadByTask = new Map<string, number>();
    for (const u of unread) {
      unreadByTask.set(String(u.task_id), Number(u.n));
    }

    const blockerByTask = new Map(blockers.map((b) => [String(b.task_id), {
      reason: b.reason, need: b.need, helper_id: b.helper_id, helper_name: b.helper_name,
      next_step: b.next_step, due_on: b.due_on, since: b.created_at,
    }]));
    const waitsByTask = new Map<string, { id: string; title: string; closed: boolean; deadline_at: Date | null }[]>();
    for (const l of links) {
      const arr = waitsByTask.get(String(l.task_id)) ?? [];
      arr.push({ id: l.depends_on_id, title: l.title, closed: l.closed, deadline_at: l.deadline_at });
      waitsByTask.set(String(l.task_id), arr);
    }
    const timingByTask = new Map(timing.map((x) => [String(x.task_id), x]));

    const enrich = (t: any) => {
      const c = countsByTask.get(t.id);
      const tm = timingByTask.get(String(t.id));
      return {
        ...t,
        assignee_name: nameOf(t.assignee_id),
        manager_name: nameOf(t.created_by),
        // Фильтр «Мне» обязан учитывать соисполнителей — иначе человек не найдёт
        // работу, которую фактически делает.
        co_assignees: (partsByTask.get(String(t.id)) ?? []).filter((p) => p.role === 'co_assignee'),
        watchers: (partsByTask.get(String(t.id)) ?? []).filter((p) => p.role === 'watcher'),
        labels: labelsByTask.get(t.id) ?? [],
        commentsCount: c ? Number(c.comments) : 0,
        attachmentsCount: c ? Number(c.attachments) : 0,
        checklistTotal: c ? Number(c.cl_total) : 0,
        checklistDone: c ? Number(c.cl_done) : 0,
        subtasksTotal: c ? Number(c.sub_total) : 0,
        subtasksDone: c ? Number(c.sub_done) : 0,
        parent_task_id: t.parent_task_id ?? null,
        unread: unreadByTask.get(String(t.id)) ?? 0,
        reviewer_name: nameOf(t.reviewer_id ?? t.created_by),
        blocker: blockerByTask.get(String(t.id)) ?? null,
        waits_for: waitsByTask.get(String(t.id)) ?? [],
        stage_since: tm?.stage_since ?? null,
        last_activity_at: tm?.last_activity_at ?? null,
        handoff_version: tm?.handoff_version ?? null,
      };
    };

    const tasksByColumn = new Map<string, any[]>();
    for (const col of columns) tasksByColumn.set(col.id, []);
    for (const t of tasks) {
      const view = enrich(isClient ? toClientTask(t) : t);
      tasksByColumn.get(t.column_id)?.push(view);
    }

    const projectView = isClient
      ? (({ budget, ...rest }) => {
          void budget;
          return rest;
        })(project)
      : project;

    return {
      project: projectView,
      columns: columns.map((c) => ({
        id: c.id,
        name: c.name,
        position: c.position,
        // ТЗ-30: тип этапа — для меню колонки и значка «на проверке» вместо «просрочен»
        stage_type: c.stage_type ?? 'work',
        stage_type_manual: !!c.stage_type_manual,
        tasks: tasksByColumn.get(c.id) ?? [],
        ...(recent && !onlyTask ? { older_count: older.get(String(c.id)) ?? 0 } : {}),
      })),
    };
  }
}
