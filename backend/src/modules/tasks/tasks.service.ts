import { emitTaskChanged, emitTaskCreated } from './task-hooks';
import { stripPasteJunk } from '../../common/text/paste-junk';
import { withShotsItem } from './checklist-shots';
import { WorkloadGuardService } from '../workload/workload.service';
import { ConfirmSource } from '../nl/auto-task';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { TagsService } from '../tags/tags.service';
import { SecurityService } from '../security/security.service';
import { inScope, scopeOf } from '../security/permissions';
import { ProjectsRepository } from '../projects/projects.repository';
import { RealtimeService } from '../realtime/realtime.service';
import { DecisionSnapshot, TaskRow, TasksRepository, TransitionSource } from './tasks.repository';
import { TaskActivityRepository } from './task-activity.repository';
import { ruleOf, TaskRecurrenceRepository } from './task-recurrence.repository';
import { describeRule, nextRun, normalizeRule } from './recurrence';
import { TaskReadsRepository } from './task-reads.repository';
import { CreateTaskDto, MoveTaskDto, UpdateTaskDto } from './tasks.dto';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { IntegrationOutboxService } from '../integrations/outbox/integration-outbox.service';
import { isDoneColumn, isReviewColumn } from './task-columns';
import { PushService } from '../notifications/push.service';
import { handoffGate } from './handoff-gate';
import { REGISTRY_PAGE_SIZE, RegistryFilters } from './task-registry';
import { NotificationsService } from '../notifications/notifications.service';
import { NotificationCenter } from '../notifications/center.service';
import { nextWednesday } from './deadline-shift';
import { effectsOf, FollowupAnswer, shiftTarget } from './followup-rules';
import { FollowupsRepository } from './followups.repository';
import { OrgService } from '../org/org.service';
import { BeforeAfterService, HANDOFF_STAGES } from '../before-after/before-after.service';
import { pickParticipants } from './participants';

@Injectable()
export class TasksService {
  /**
   * Кому рассказать о закрытой задаче.
   *
   * Подписка, а не прямой вызов: службе заботы нужно знать, что исправление вышло
   * («мы выпустили фикс, проверьте»), но задачи о её существовании знать не должны.
   * Прямой вызов дал бы кольцо зависимостей между модулями.
   */
  private readonly closedSinks: ((e: { tenantId: string; taskId: string; title: string }) => Promise<void>)[] = [];

  onTaskClosed(fn: (e: { tenantId: string; taskId: string; title: string }) => Promise<void>): void {
    this.closedSinks.push(fn);
  }

  private async announceClosed(tenantId: string, taskId: string, title: string): Promise<void> {
    for (const sink of this.closedSinks) {
      await sink({ tenantId, taskId, title }).catch(() => undefined);
    }
  }

  private readonly log = new Logger('Tasks');

  constructor(
    private readonly repo: TasksRepository,
    private readonly projects: ProjectsRepository,
    private readonly realtime: RealtimeService,
    private readonly activity: TaskActivityRepository,
    private readonly reads: TaskReadsRepository,
    private readonly knowledge: KnowledgeService,
    private readonly outbox: IntegrationOutboxService,
    private readonly notify: NotificationsService,
    private readonly recurrence: TaskRecurrenceRepository,
    /** Теги: плашки в реестре и проверка «подтвердил ли постановщик» при создании. */
    private readonly tags: TagsService,
    /** Права, политика и журнал: удаление задачи — действие из слоя безопасности. */
    private readonly security: SecurityService,
    /** Догоняющий вопрос «как идёт работа»: открытый вопрос и ответ на него. */
    private readonly followups: FollowupsRepository,
    /** Страж нагрузки (ТЗ-21): глобальный, без встречной зависимости от задач. */
    private readonly workload: WorkloadGuardService,
    /** Ящик уведомлений: увиденное и неактуальное гасится и в шторке (#1531). */
    private readonly push: PushService,
    /** Центр уведомлений (#4655): смена исполнителя, постановщика, приоритета — в историю участникам. */
    private readonly center: NotificationCenter,
    /** #4615, 23.10: структура компании — обучение на переназначениях постановщика. */
    @Optional() private readonly org?: OrgService,
    /** #4657: отчёт «было/стало» сам после сдачи — глобальный, без встречной зависимости. */
    @Optional() private readonly beforeAfter?: BeforeAfterService,
  ) {}

  /**
   * «Я это видел».
   *
   * Ставится по открытию карточки: увидеть изменение можно, только открыв задачу.
   * Гасить счётчик прокруткой доски нельзя — он погас бы сам собой, ничего не показав.
   */
  /** Всё новое по моим задачам — прочитано (#4691). projectId — только в одном проекте. */
  async markAllRead(tenantId: string, userId: string, projectId: string | null): Promise<{ read: number }> {
    return { read: await this.reads.markAllRead(tenantId, userId, projectId) };
  }

  async markRead(tenantId: string, taskId: string, userId: string): Promise<void> {
    await this.reads.markRead(tenantId, taskId, userId);
    void this.push.taskSeen(tenantId, taskId, userId);
  }

  /**
   * Реестр задач: всё по всем проектам одним списком.
   *
   * «Фокус дня» отвечает, что делать сегодня, и потому показывает только открытое и
   * только со сроком. Реестр отвечает на другой вопрос — «покажи ВСЁ, что я поставил» и
   * «всё, что на мне», — с историей, отбором и постраничностью.
   *
   * Общее число строк приходит окном в том же запросе: держать отдельный COUNT в
   * согласии с фильтрами не получится, он разъедется на первой правке.
   */
  async registry(tenantId: string, userId: string, filters: RegistryFilters) {
    const rows = await this.repo.registry(tenantId, userId, filters);
    const total = Number(rows[0]?.total ?? 0);
    // Красные счётчики — только по показанной странице: считать непрочитанное по всем
    // задачам организации ради пятидесяти строк незачем.
    const unread = new Map<string, number>();
    for (const u of await this.reads.byIds(tenantId, userId, rows.map((r) => String(r.id)))) {
      unread.set(String(u.task_id), Number(u.n));
    }
    /*
      Теги строк — одним запросом на страницу, а не по запросу на задачу.

      Их рисуют плашками прямо в списке, и без этого пятьдесят строк означали бы
      пятьдесят обращений в базу ради пяти слов в каждой.
    */
    const tagsByTask = new Map<string, { id: string; name: string; color: string }[]>();
    for (const t of await this.tags.ofTasks(tenantId, rows.map((r) => String(r.id)))) {
      const arr = tagsByTask.get(String(t.task_id)) ?? [];
      arr.push({ id: String(t.id), name: t.name, color: t.color });
      tagsByTask.set(String(t.task_id), arr);
    }
    const page = Math.max(1, Math.trunc(Number(filters.page) || 1));
    return {
      // total из строки убираем: он одинаков во всех и относится к выборке, а не к задаче
      items: rows.map((r) => ({
        ...r, total: undefined, unread: unread.get(String(r.id)) ?? 0,
        tags: tagsByTask.get(String(r.id)) ?? [],
      })),
      total,
      page,
      pageSize: REGISTRY_PAGE_SIZE,
      pages: Math.max(1, Math.ceil(total / REGISTRY_PAGE_SIZE)),
    };
  }

  /** Исполнители, встречающиеся в задачах, — для выпадающего фильтра реестра. */
  registryAssignees(tenantId: string) {
    return this.repo.registryAssignees(tenantId);
  }

  /** Вкладки «Мои задачи» / «Порученные»: задачи по всем проектам, а не по одной доске. */
  listForUser(tenantId: string, userId: string, scope: 'mine' | 'delegated' | 'review', includeClosed: boolean) {
    return this.repo.listForUser(tenantId, userId, scope, includeClosed);
  }

  /**
   * Запланировать задачу на день (или снять план).
   *
   * Планирует только исполнитель: это личный план, а не поручение. Руководитель
   * распоряжается сроком и приоритетом — тем, что видно всем, — а не чужим днём;
   * иначе «фокус дня» превращается в ещё один канал раздачи указаний.
   */
  /** Задача коротко: шапка окна чата задачи. Участники — те же, что в карточке. */
  async brief(tenantId: string, taskId: string) {
    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    const project = await this.projects.findById(tenantId, String(task.project_id));
    const columns = await this.projects.listColumns(tenantId, String(task.project_id));
    return {
      id: String(task.id), title: task.title, projectId: String(task.project_id), projectName: project?.name ?? null,
      status: columns.find((c) => String(c.id) === String(task.column_id))?.name ?? task.status,
      closed: !!task.closed_at, assigneeId: task.assignee_id ? String(task.assignee_id) : null,
      createdBy: task.created_by ? String(task.created_by) : null,
      participants: await this.listParticipants(tenantId, taskId),
    };
  }

  async setFocusDate(tenantId: string, taskId: string, userId: string, date: string | null) {
    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    if (String(task.assignee_id ?? '') !== String(userId)) {
      throw AppException.forbidden('Планировать день может только исполнитель задачи');
    }
    if (task.closed_at) throw AppException.conflict('Задача уже завершена');
    return this.repo.setFocusDate(tenantId, taskId, date);
  }

  /**
   * Хвосты: незакрытое, запланированное на прошедшие дни.
   * `today` приходит с клиента — «сегодня» у человека и на сервере разные дни.
   */
  leftovers(tenantId: string, userId: string, today: string) {
    return this.repo.leftovers(tenantId, userId, today);
  }

  /** #4720: «Последние задачи» в «Избранном» сайдбара — шесть, над которыми работал человек. */
  async recent(tenantId: string, userId: string, limit = 6) {
    const rows = await this.repo.recent(tenantId, userId, Math.min(Math.max(limit, 1), 20));
    return rows.map((r) => ({
      id: String(r.id), title: r.title, projectId: String(r.project_id), projectName: r.project_name,
      status: r.column_name, stage: r.closed ? 'done' : (r.stage_type ?? 'work'), overdue: r.overdue,
      priority: r.priority, at: r.at,
    }));
  }

  /**
   * Задача, которую заводит ЧЕЛОВЕК из формы.
   *
   * Отличается от `create` одним: проверкой тегов. Импорты, повторяющиеся задачи,
   * разбор встреч и служба заботы создают задачи тем же `create`, и требовать от них
   * подтверждения тегов нельзя — подтверждать там некому, а работа встанет.
   */
  async createByPerson(tenantId: string, dto: CreateTaskDto, user: { userId: string; role: string }): Promise<TaskRow> {
    // проект — первым: без него остальное не важно, а ошибка должна указать на поле (ТЗ-31)
    await this.assertProject(tenantId, dto.projectId, user);
    await this.tags.assertGate(tenantId, {
      tagIds: dto.labelIds, tagsConfirmed: dto.tagsConfirmed, confirmedWithoutTags: dto.confirmedWithoutTags,
    });
    if (dto.assigneeId) await this.assertAssignable(tenantId, String(dto.assigneeId));
    // страж нагрузки — ДО создания (ТЗ-21 §28): перегруз → предупреждение с вариантами
    if (dto.assigneeId) {
      await this.workload.guard({ tenantId, userId: user.userId }, {
        assigneeId: String(dto.assigneeId), projectId: String(dto.projectId), priority: dto.priority ?? null,
        deadlineAt: dto.deadlineAt ?? null, directions: dto.directions ?? [], title: dto.title,
      }, dto.confirmWorkload === true);
    }
    const task = await this.create(tenantId, dto, user.userId, { workloadChecked: true });
    // Источник тега и поправки человека — сразу после создания: через месяц по задаче
    // видно, поставил тег человек или предложил ИИ.
    await this.tags.applyToNewTask(tenantId, user, String(task.id), String(task.project_id), {
      tagIds: dto.labelIds, suggestedTagIds: dto.suggestedTagIds,
    });
    // #4615, 23.10: тегов не выбрали и «без тегов» не сказали — ИИ ставит сам (если компания не требует подтверждения)
    if (!dto.labelIds?.length && dto.confirmedWithoutTags !== true) {
      void this.tags.autoTagNew(tenantId, user, String(task.id), String(task.project_id), {
        title: task.title, description: task.description ?? null,
      });
    }
    return task;
  }

  /**
   * Инвариант ТЗ-31: задачи без проекта не бывает. ОДНА проверка на все пути создания —
   * форма, быстрая команда, голос, бот, итоги встречи, палочка в чате, обещания, API.
   *
   * - нет проекта — 422 PROJECT_REQUIRED (поле подсвечивается, остальное не теряется);
   * - нет такого — 404 PROJECT_NOT_FOUND;
   * - в архиве — 422 PROJECT_ARCHIVED: в закрытый проект задачи не ставят;
   * - человек его не видит — 403 PROJECT_FORBIDDEN (только когда ставит человек:
   *   системные пути — служба заботы, повторы — идут от имени компании).
   */
  async assertProject(tenantId: string, projectId: string | null | undefined, viewer?: { userId: string; role?: string | null }) {
    const id = String(projectId ?? '').trim();
    if (!id) {
      throw new AppException('UNPROCESSABLE', 'Выберите проект — без проекта задачу создать нельзя', { code: 'PROJECT_REQUIRED', field: 'project_id' });
    }
    const project = /^\d+$/.test(id) ? await this.projects.findById(tenantId, id) : null;
    if (!project) throw new AppException('NOT_FOUND', 'Проект не найден', { code: 'PROJECT_NOT_FOUND', field: 'project_id' });
    if (project.status === 'archived') {
      throw new AppException('UNPROCESSABLE', `Проект «${project.name}» в архиве — выберите другой`, { code: 'PROJECT_ARCHIVED', field: 'project_id' });
    }
    if (viewer?.userId) {
      const role = viewer.role ?? (await this.repo.userRole(tenantId, viewer.userId));
      if (!role || !(await this.projects.canSee(tenantId, id, { userId: String(viewer.userId), role }))) {
        throw new AppException('FORBIDDEN', 'Этот проект вам недоступен — выберите другой', { code: 'PROJECT_FORBIDDEN', field: 'project_id' });
      }
    }
    return project;
  }

  /**
   * `origin` — откуда задача, если не из формы. Отдельным параметром, а не полем DTO:
   * пометку «завёл ИИ» клиент ставить себе не должен. Записывается в той же вставке,
   * потому что письмо о задаче уходит сразу и должно уже знать, откуда она.
   */
  async create(
    tenantId: string, dto: CreateTaskDto, actorId: string | null = null,
    origin: {
      sourceChatMessageId?: string | null; createdByAi?: boolean; workloadChecked?: boolean;
      /**
       * #4665: задачу разобрала модель, человек подтвердил — через 30 секунд ему
       * «Задача поставлена от вас: тег, проект, исполнитель». `source` — откуда.
       */
      aiConfirm?: { userId: string | null | undefined; source: ConfirmSource };
      /** Копия регулярной задачи: чек-лист переносится как в образце, без добавок (#4889). */
      exactChecklist?: boolean;
    } = {},
  ): Promise<TaskRow> {
    await this.assertProject(tenantId, dto.projectId);

    const columns = await this.projects.listColumns(tenantId, dto.projectId);
    if (columns.length === 0) throw AppException.conflict('Project has no columns');
    const column = dto.columnId
      ? columns.find((c) => c.id === dto.columnId)
      : columns[0];
    if (!column) throw AppException.notFound('Column not found');

    if (dto.clientId && !(await this.repo.clientExists(tenantId, dto.clientId))) {
      throw AppException.validation('Клиент не найден');
    }
    const task = await this.repo.create({
      tenantId,
      projectId: dto.projectId,
      clientId: dto.clientId ?? null,
      columnId: column.id,
      status: column.name,
      title: dto.title,
      description: stripPasteJunk(dto.description ?? null),
      assigneeId: dto.assigneeId ?? null,
      createdBy: dto.managerId ?? actorId, // руководитель: явный из формы либо создатель
      priority: dto.priority ?? null,
      deadlineAt: dto.deadlineAt ?? null,
      estimateHours: dto.estimateHours ?? null,
      labelIds: dto.labelIds,
      // умолчание — «с согласованием»: явно снять его должен человек, а не забывчивость
      requiresApproval: dto.requiresApproval !== false,
      sourceChatMessageId: origin.sourceChatMessageId ?? null,
      createdByAi: origin.createdByAi === true,
      directions: [...new Set(dto.directions ?? [])],
    });
    // Чек-лист, если задачу собрали заранее — голосом или из встречи.
    // #4889: к проверкам — обязательный пункт про скриншоты «было» и «стало»
    if (dto.checklist?.length) await this.repo.addChecklist(tenantId, task.id, origin.exactChecklist ? dto.checklist : withShotsItem(dto.checklist));

    // Соисполнители и наблюдатели — с первой минуты: дописывать их потом руками
    // значит забыть половину.
    // #4661: их теперь выбирают в окне постановки — берём только живых людей этой компании
    const named = [...new Set([...(dto.coAssigneeIds ?? []), ...(dto.watcherIds ?? [])].map(String))];
    const people = pickParticipants(dto, await this.repo.activeUserIds(tenantId, named), task.assignee_id);
    for (const id of people.coAssigneeIds) {
      await this.repo.addParticipant(tenantId, task.id, id, 'co_assignee', actorId);
      void this.notify.participantAdded(tenantId, task.id, actorId, id, 'co_assignee');
    }
    for (const id of people.watcherIds) {
      await this.repo.addParticipant(tenantId, task.id, id, 'watcher', actorId);
      void this.notify.participantAdded(tenantId, task.id, actorId, id, 'watcher');
    }

    // #5079: спринты дополняют новую задачу (из чата и голосом — в текущий спринт проекта)
    await emitTaskCreated({
      tenantId, taskId: String(task.id), projectId: String(task.project_id), actorId,
      origin: origin.sourceChatMessageId ? 'chat' : origin.createdByAi || origin.aiConfirm ? 'voice' : origin.exactChecklist ? 'other' : 'form',
      text: `${dto.title ?? ''}
${dto.description ?? ''}`,
    });
    this.realtime.emit(tenantId, task.project_id, 'task.created', task as any);
    /*
      Персональный сигнал «это для тебя».

      `task.created` уходит в комнату проекта, а в ней сидит только тот, у кого
      сейчас открыта эта доска. Человек, работающий в другом разделе или в другой
      вкладке браузера, о новой задаче узнавал лишь из письма или из счётчика
      через минуту. Этим событием мигает заголовок вкладки — как в YouGile.

      Себе не шлём: собственное действие новостью не является.
    */
    const forYou = [
      task.assignee_id,
      ...people.coAssigneeIds,
      ...people.watcherIds,
    ].map((x) => String(x ?? '')).filter((id) => id && id !== String(actorId));
    if (forYou.length) {
      this.realtime.emitToUsers(tenantId, [...new Set(forYou)], 'task.for_you', {
        taskId: String(task.id),
        projectId: String(task.project_id),
        title: task.title,
      });
    }
    await this.activity.log(tenantId, task.id, actorId, 'created', { title: task.title });
    // фоновые пути (разбор переписки, встречи, пакет): спросить некого — карточка в ящик (ТЗ-21)
    if (!origin.workloadChecked && actorId) {
      void this.workload.afterCreate({ tenantId, userId: String(actorId) }, { ...task, directions: dto.directions ?? [] } as any);
    }
    this.knowledge.enqueue(tenantId, 'task', task.id); // в базу знаний (открытые проекты тоже)
    await this.outbox.enqueue(tenantId, task.project_id, 'task.create', task.id); // выгрузка во внешнюю систему
    void this.notify.taskCreated(tenantId, task.id, actorId); // письмо исполнителю; ответа не ждём
    if (/https?:/i.test(`${task.title} ${task.description ?? ''}`)) this.beforeAfter?.snapshotLinks(tenantId, String(task.id)); // #5758: исходный вид по ссылкам
    if (origin.aiConfirm?.userId) {
      await this.repo.scheduleAutoConfirm(tenantId, String(origin.aiConfirm.userId), String(task.id), origin.aiConfirm.source)
        .catch(() => null); // сообщение — не повод сорвать постановку
    }
    return task;
  }

  /**
   * Расписание повтора задачи.
   *
   * Живёт при задаче-образце: правят его там же, где завели, а копии узнаются по
   * значку. Возвращаем и человеческую подпись — на клиенте она нужна ровно та же,
   * и считать её дважды значит однажды разойтись в словах.
   */
  async getRecurrence(tenantId: string, taskId: string) {
    const row = await this.recurrence.forTask(tenantId, taskId);
    if (!row) return null;
    const rule = ruleOf(row);
    return {
      ...rule,
      id: String(row.id),
      taskId: String(row.task_id),
      nextRunAt: row.next_run_at,
      lastRunAt: row.last_run_at,
      active: row.active,
      runs: Number(row.runs_count ?? 0),
      description: describeRule(rule),
    };
  }

  async setRecurrence(tenantId: string, taskId: string, input: unknown, actorId: string | null) {
    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    const rule = normalizeRule(input as never);
    // Отказ, а не молчаливая починка: повтор, который сработает не тогда, хуже
    // отсутствующего — о нём уже перестали думать.
    if (!rule) throw AppException.validation('Расписание повтора задано неверно');

    // из копии правят то же расписание, что и из образца, — второго не заводим (#5603)
    const source = String((await this.recurrence.forTask(tenantId, taskId))?.task_id ?? taskId);
    const row = await this.recurrence.upsert(tenantId, source, rule, nextRun(rule, new Date()), actorId);
    await this.activity.log(tenantId, taskId, actorId, 'recurrence_set', { rule: describeRule(rule) });
    this.realtime.emit(tenantId, String(task.project_id), 'task.updated', { ...task, recurrence_id: row.id } as never);
    return this.getRecurrence(tenantId, taskId);
  }

  async clearRecurrence(tenantId: string, taskId: string, actorId: string | null) {
    const existing = await this.recurrence.forTask(tenantId, taskId);
    if (!existing) return { cleared: false };
    await this.recurrence.remove(tenantId, String(existing.task_id));
    await this.activity.log(tenantId, taskId, actorId, 'recurrence_cleared', {});
    return { cleared: true };
  }

  /**
   * 27.11.2026, Tokenalphabet: двух «Никит» не различить, отключённый оставался в списке
   * выбора — на него ушли четыре задачи. На отключённого сотрудника задачу не ставим.
   */
  async assertAssignable(tenantId: string, userId: string): Promise<void> {
    const u = await this.repo.userActive(tenantId, userId);
    if (!u) throw AppException.validation('Исполнитель не найден в организации');
    if (!u.active) throw AppException.validation(`${u.name} отключён(а) в команде — выберите другого исполнителя`);
  }

  async update(
    tenantId: string,
    id: string,
    dto: UpdateTaskDto,
    actorId: string | null = null,
    expectedVersion: number | null = null,
  ): Promise<TaskRow> {
    const existing = await this.repo.findById(tenantId, id);
    if (!existing) throw AppException.notFound('Task not found');
    this.assertVersion(existing, expectedVersion, dto);
    if (dto.clientId && !(await this.repo.clientExists(tenantId, dto.clientId))) {
      throw AppException.validation('Клиент не найден');
    }
    if (dto.assigneeId && String(dto.assigneeId) !== String(existing.assignee_id ?? '')) {
      await this.assertAssignable(tenantId, String(dto.assigneeId));
    }

    const updated = await this.repo.update(tenantId, id, {
      client_id: dto.clientId === '' ? null : dto.clientId,
      title: dto.title,
      description: stripPasteJunk(dto.description),
      assignee_id: dto.assigneeId,
      created_by: dto.managerId,
      is_blocked: dto.isBlocked,
      priority: dto.priority,
    });
    this.realtime.emit(tenantId, existing.project_id, 'task.updated', updated as any);
    /*
      Задачу переназначили на другого — для него это ТАКАЯ ЖЕ новая задача.

      Событие то же, что и при создании: у нового исполнителя мигает вкладка и
      звучит сигнал. Себе не шлём и повторно тому же человеку тоже: перевесили с
      Пети на Петю — новостью это не является.
    */
    const newAssignee = String(updated?.assignee_id ?? '');
    // #4615, 23.10: постановщик переназначил задачу направления — учимся, кто за него отвечает
    if (newAssignee && actorId && existing.assignee_id && newAssignee !== String(existing.assignee_id)) {
      void this.org?.noteReassign(tenantId, { taskId: String(id), actorId: String(actorId), assigneeId: newAssignee });
    }
    if (newAssignee && newAssignee !== String(existing.assignee_id ?? '') && newAssignee !== String(actorId ?? '')) {
      this.realtime.emitToUsers(tenantId, [newAssignee], 'task.for_you', {
        taskId: String(id),
        projectId: String(existing.project_id),
        title: updated?.title ?? existing.title,
      });
    }
    const changed = Object.keys(dto).filter((k) => (dto as any)[k] !== undefined);
    const logId = await this.activity.log(tenantId, id, actorId, 'updated', { fields: changed });
    // #5176: фоновый помощник — смена исполнителя или описания может оставить человека без шага
    {
      const fields: ('assignee' | 'description' | 'title')[] = [];
      if (dto.assigneeId !== undefined && newAssignee !== String(existing.assignee_id ?? '')) fields.push('assignee');
      if (dto.description !== undefined && (dto.description ?? '') !== (existing.description ?? '')) fields.push('description');
      if (dto.title !== undefined && dto.title !== existing.title) fields.push('title');
      const who = fields.includes('assignee') ? `исполнитель → ${updated?.assignee_id ? 'другой человек' : 'снят'}` : '';
      emitTaskChanged({ tenantId, taskId: String(id), projectId: String(existing.project_id), actorId: actorId ? String(actorId) : null, fields, summary: [who, fields.includes('description') ? 'описание изменено' : '', fields.includes('title') ? `название → «${updated?.title ?? ''}»` : ''].filter(Boolean).join('; ') });
    }
    void this.historyOfUpdate(tenantId, existing, updated, actorId, logId);
    if (actorId) await this.repo.stampTransition(tenantId, id, actorId, 'MANUAL').catch(() => undefined);
    if (dto.title !== undefined || dto.description !== undefined) this.knowledge.enqueue(tenantId, 'task', id); // переиндексация при смене текста
    if (dto.description !== undefined && /https?:/i.test(dto.description ?? '') && (dto.description ?? '') !== (existing.description ?? '')) this.beforeAfter?.snapshotLinks(tenantId, String(id));
    await this.outbox.enqueue(tenantId, existing.project_id, 'task.update', id);
    return updated as TaskRow;
  }

  /**
   * Что из правки карточки стоит истории уведомлений (#4655): новый исполнитель,
   * новый постановщик, другой приоритет. Название и описание не в счёт — правку текста
   * участники увидят в задаче, а уведомление о каждой запятой превратило бы центр в шум.
   * Номер записи журнала — ключ повтора: одна правка — одна строка каждому.
   */
  private async historyOfUpdate(
    tenantId: string, before: TaskRow, after: TaskRow | null, actorId: string | null, logId: string,
  ): Promise<void> {
    if (!after) return;
    const was = (v: unknown) => String(v ?? '');
    if (was(after.assignee_id) !== was(before.assignee_id)) {
      await this.center.task({
        tenantId, taskId: String(before.id), kind: 'assignee', actorId,
        targets: after.assignee_id ? [String(after.assignee_id)] : [],
        previous: before.assignee_id ? String(before.assignee_id) : null,
        suffix: `u${logId}`,
      });
    }
    if (after.created_by && was(after.created_by) !== was(before.created_by)) {
      await this.center.task({
        tenantId, taskId: String(before.id), kind: 'manager', actorId, targets: [String(after.created_by)], suffix: `u${logId}`,
      });
    }
    if (was(after.priority) !== was(before.priority)) {
      await this.center.task({
        tenantId, taskId: String(before.id), kind: 'priority', actorId, suffix: `u${logId}`, details: { priority: after.priority ?? null },
      });
    }
  }

  /**
   * Удаление задачи.
   *
   * Задача с учтённым временем — особый случай. Раньше её нельзя было удалить вовсе:
   * часы попали в себестоимость проекта, и стереть их значит изменить P&L задним числом.
   * Но в тот же запрет попадали и явные ошибки — случайный запуск таймера на две секунды
   * запирал задачу навсегда, а убрать лишнюю запись из интерфейса нельзя.
   *
   * Теперь такую задачу удаляет ВЛАДЕЛЕЦ и только осознанно: сначала он видит, сколько
   * по ней учтено, и подтверждает. Часы и стоимость при удалении не пропадают —
   * они переезжают в архив и продолжают считаться в себестоимости проекта.
   */
  /**
   * Удаление задачи человеком: право, корзина и запись в журнал безопасности.
   *
   * Раньше задача исчезала навсегда у любого сотрудника. Теперь у неё два пути:
   * обычное удаление кладёт её в корзину (восстановить может тот, кому это
   * разрешено), а стереть насовсем вправе только тот, у кого есть отдельное право —
   * по умолчанию владелец. Причина простая: восстановить удалённое можно, а вернуть
   * стёртое нельзя, и цена ошибки здесь несимметрична.
   */
  async removeByPerson(
    tenantId: string, id: string, user: { userId: string; role: string },
    actor?: { confirmTimeLoss?: boolean; permanent?: boolean; reason?: string },
  ): Promise<{ deleted: true; trashed?: boolean }> {
    // Стереть насовсем можно и то, что уже в корзине, — поэтому ищем везде.
    const task = await this.repo.findAny(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (task.deleted_at && actor?.permanent !== true) throw AppException.notFound('Task not found');

    const policy = await this.security.policyOf(tenantId);
    if (policy.tasks.deleteMode === 'owner_only' && user.role !== 'owner') {
      throw AppException.forbidden('В этой компании задачи удаляет только владелец');
    }
    if (policy.tasks.protectClosed && task.closed_at) {
      throw AppException.forbidden('Завершённые задачи в этой компании не удаляют — они уходят в архив');
    }

    const perms = await this.security.require(tenantId, user.userId, 'task.delete', 'Удалять задачи вам не разрешено');
    // Область права: «только свои» значит свои — и по постановщику, и по исполнителю.
    const scope = scopeOf(perms, 'task.delete');
    const mine = inScope(scope, {
      isCreator: String(task.created_by ?? '') === String(user.userId),
      isAssignee: String(task.assignee_id ?? '') === String(user.userId),
    });
    if (!mine) throw AppException.forbidden('Эту задачу удалять вам не разрешено — она не ваша');

    /*
      Предупреждение об учтённом времени — только для окончательного удаления.
      Раньше оно останавливало любое удаление, потому что задача исчезала навсегда.
      Теперь обычное удаление кладёт её в корзину: ничего не теряется, и спрашивать
      не о чем. А вот стирая насовсем, человек по-прежнему должен знать, что часы и
      деньги останутся в себестоимости проекта.
    */
    const permanent = actor?.permanent === true;
    if (permanent) {
      await this.security.require(tenantId, user.userId, 'task.delete_permanently',
        'Стереть задачу насовсем может только владелец — обычное удаление кладёт её в корзину');
    } else {
      await this.repo.trash(tenantId, id, user.userId, actor?.reason ?? null);
      await this.security.record({
        tenantId, actorId: user.userId, event: 'task.deleted', resourceType: 'task', resourceId: id,
        metadata: { title: task.title, projectId: String(task.project_id), reason: actor?.reason ?? null },
      });
      this.realtime.emit(tenantId, task.project_id, 'task.deleted', { id, project_id: task.project_id } as any);
      void this.push.taskSeen(tenantId, id, null);
      return { deleted: true, trashed: true };
    }

    await this.security.record({
      tenantId, actorId: user.userId, event: 'task.permanently_deleted', resourceType: 'task', resourceId: id,
      metadata: { title: task.title, projectId: String(task.project_id) },
    });
    return this.remove(tenantId, id, user.userId, actor);
  }

  /** Вернуть задачу из корзины. */
  async restore(tenantId: string, id: string, user: { userId: string; role: string }) {
    await this.security.require(tenantId, user.userId, 'task.restore', 'Восстанавливать задачи вам не разрешено');
    const task = await this.repo.findTrashed(tenantId, id);
    if (!task) throw AppException.notFound('Задача не найдена в корзине');
    await this.repo.restore(tenantId, id);
    await this.security.record({
      tenantId, actorId: user.userId, event: 'task.restored', resourceType: 'task', resourceId: id,
      metadata: { title: task.title },
    });
    this.realtime.emit(tenantId, task.project_id, 'task.updated', { id } as any);
    return { restored: true };
  }

  /** Корзина: что удалено и кем. Видит тот, кому разрешено восстанавливать. */
  async trashList(tenantId: string, user: { userId: string; role: string }) {
    await this.security.require(tenantId, user.userId, 'task.restore', 'Корзина открыта тем, кто может восстанавливать');
    return { items: await this.repo.trashList(tenantId) };
  }

  async remove(
    tenantId: string, id: string, actorId: string | null = null,
    actor?: { confirmTimeLoss?: boolean },
  ): Promise<{ deleted: true }> {
    // `findAny`: стирают насовсем и то, что уже лежит в корзине.
    const task = await this.repo.findAny(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');

    // Учтённое время больше не запрещает удаление никому: заказчик решил, что задачи
    // удаляют все сотрудники. Осталось предупреждение в два шага — оно не про права,
    // а про то, что задача исчезнет навсегда, тогда как часы останутся в себестоимости.
    const hours = await this.repo.loggedHours(tenantId, id);
    if (hours > 0) {
      if (!actor?.confirmTimeLoss) {
        throw AppException.conflict(
          `По задаче учтено ${formatHours(hours)} рабочего времени. Задача исчезнет с доски, `
          + 'но часы и их стоимость останутся в себестоимости проекта.',
          // секунды, а не часы: полторы секунды случайного таймера в часах округляются
          // в ноль, и деталь отказа переставала что-либо значить
          {
            timeLoss: { seconds: Math.round(hours * 3600), text: formatHours(hours) },
            hint: 'передайте confirmTimeLoss=true',
          },
        );
      }
    }

    await this.repo.remove(tenantId, id, actorId);
    this.realtime.emit(tenantId, task.project_id, 'task.deleted', { id, project_id: task.project_id } as any);
    void this.push.taskSeen(tenantId, id, null);
    void actorId; // историю задачи удалили вместе с ней — писать в неё запись не во что
    return { deleted: true };
  }

  /**
   * Сверка версии перед записью (ТЗ-9, волна 9 — offline).
   *
   * Телефон привёз правку, сделанную без сети «на версию 7», а задача уже на 9-й:
   * пока человек был в метро, коллега переписал описание. Молча затереть — потерять
   * чужую работу; молча выбросить — потерять свою. Отвечаем 409 и отдаём ТЕКУЩУЮ
   * задачу и поля, по которым разошлись: клиент показывает оба варианта, решает человек.
   *
   * Без заголовка (веб, старые клиенты) — как раньше, последний пишущий побеждает.
   */
  private assertVersion(existing: TaskRow, expected: number | null, dto: Partial<UpdateTaskDto> = {}): void {
    if (expected === null || Number(existing.version) === expected) return;
    const fields = Object.keys(dto).filter((k) => (dto as Record<string, unknown>)[k] !== undefined);
    throw AppException.conflict('Задачу уже изменили — сверьте версии', {
      reason: 'version',
      expected,
      current: Number(existing.version),
      task: existing,
      fields,
    });
  }

  async move(
    tenantId: string,
    id: string,
    dto: MoveTaskDto,
    actorId: string | null = null,
    expectedVersion: number | null = null,
    /** ТЗ-32: кто двигал — человек, ИИ-агент, автоматика. По умолчанию — человек, если он есть. */
    source?: TransitionSource,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    this.assertVersion(task, expectedVersion);

    const column = await this.projects.findColumn(tenantId, task.project_id, dto.columnId);
    if (!column) throw AppException.notFound('Target column not found');

    const missing = await this.handoffMissing(tenantId, task, column, actorId);
    /*
      Обязательный чек-лист не обходится «сдать всё равно» (задача #1386): постановщик
      сказал, что без него задачу не примет, и исполнитель должен это видеть сразу,
      а не узнавать из возврата.
    */
    const blocking = missing.filter((m) => m.blocking);
    if (blocking.length) {
      // #4952: текст — по тому, чего на самом деле не хватает (раньше всегда «чек-лист»)
      throw AppException.conflict(`Задачу нельзя сдать: ${blocking.map((m) => m.text.toLowerCase()).join('; ')}`, {
        gate: { column: column.name, missing, blocking: true },
        hint: 'отметьте все пункты чек-листа — постановщик не принимает задачу без него',
      });
    }
    /*
      #4748: снимки «было» есть, «после» нет — сдать можно, но с причиной. «Сдать всё
      равно» её не заменяет: постановщику иначе непонятно, не смог исполнитель, не стал
      или снимок тут не нужен. Только для ручной сдачи исполнителем — машинные переносы
      (агент, автоматика) этот вопрос не задают.
    */
    const afterReason = dto.noAfterReason?.replace(/\s+/g, ' ').trim() ?? '';
    const afterGap = (!source || source === 'MANUAL') && String(task.column_id) !== String(dto.columnId)
      ? await this.afterReasonNeeded(tenantId, task, column, actorId)
      : false;
    const gateMissing = afterGap && !afterReason
      ? [...missing, { code: 'after_reason' as const, text: 'Нет снимков «после» — напишите, почему' }]
      : missing;
    if (gateMissing.length && (!dto.confirmGate || (afterGap && !afterReason))) {
      throw AppException.conflict('Работа сдаётся не полностью', {
        gate: { column: column.name, missing: gateMissing },
        hint: afterGap && !afterReason
          ? 'передайте noAfterReason — почему нет снимков «после»'
          : 'передайте confirmGate=true, чтобы сдать всё равно',
      });
    }

    const moved = await this.repo.move(tenantId, id, dto.columnId, dto.position, column.name);

    /*
     * Перенос в Done закрывает задачу — но только если её некому принимать.
     *
     * «Сделал» и «принято» — разные события. Когда у задачи включено согласование,
     * а двигает её не постановщик, работа СДАЁТСЯ: карточка встаёт в «Готово», но
     * задача не закрывается и ждёт ответа. Иначе исполнитель закрывал бы задачу сам,
     * а постановщик узнавал об этом из отчётов — если вообще узнавал.
     */
    const needsApproval = isDoneColumn(column.name)
      && task.requires_approval
      && !!task.created_by
      && String(task.created_by) !== String(actorId ?? '');

    if (isDoneColumn(column.name) && !needsApproval) {
      await this.repo.closeTask(tenantId, id);
      if (!task.closed_at && (await this.stopRepeatOnClose(tenantId, task, actorId))) (moved as { recurrence_id?: string | null }).recurrence_id = null;
      if (task.approval_state === 'pending') await this.repo.clearApproval(tenantId, id);
      this.knowledge.enqueue(tenantId, 'task', id); // закрытая задача → в базу знаний
      void this.announceClosed(tenantId, id, task.title);
    } else if (needsApproval) {
      await this.repo.requestApproval(tenantId, id, actorId);
      await this.activity.log(tenantId, id, actorId, 'approval_requested', { to: column.name });
      void this.notify.approvalRequested(tenantId, id, actorId);
    } else if (task.closed_at) {
      await this.repo.reopenTask(tenantId, id);
      if (task.approval_state === 'pending') await this.repo.clearApproval(tenantId, id);
    }
    this.realtime.emit(tenantId, moved.project_id, 'task.moved', moved as any);
    const moveId = await this.activity.log(tenantId, id, actorId, 'moved', { to: column.name });
    if (String(task.column_id) !== String(dto.columnId)) emitTaskChanged({ tenantId, taskId: String(id), projectId: String(moved.project_id), actorId: actorId ? String(actorId) : null, fields: ['status'], summary: `колонка → «${column.name}»${needsApproval ? ' (сдана, ждёт приёмки)' : ''}` });
    // Обход гейта — не молчаливый: проверяющий должен видеть, чего в работе не хватало.
    if (missing.length) {
      await this.activity.log(tenantId, id, actorId, 'handoff_forced', {
        to: column.name, missing: missing.map((m) => m.text),
      });
    }
    await this.outbox.enqueue(tenantId, moved.project_id, 'task.move', id);
    // Смена статуса = перенос именно В ДРУГУЮ колонку: перетаскивание внутри одной
    // меняет порядок, а не статус, и уведомлять о нём не о чем.
    //
    // Номер записи в ленте идёт в ключ повтора: без него задача, возвращённая в работу
    // и закрытая снова, второго уведомления не давала — ключ «эта задача, эта колонка»
    // уже был занят первым закрытием, и человек о повторной сдаче не узнавал.
    if (String(task.column_id) !== String(dto.columnId)) {
      // Сдача на проверку уже ушла письмом «сдана на проверку» (и в Telegram — с кнопками
      // «Принять / Вернуть», #4619) тем же людям; второе «статус изменён» было дублем.
      if (!needsApproval) {
        void this.notify.taskStatusChanged(tenantId, id, actorId, column.name, isDoneColumn(column.name), moveId);
      }
      // задача закрыта — напоминания о ней в шторке больше не нужны никому
      if (isDoneColumn(column.name)) void this.push.taskSeen(tenantId, id, null);
    }
    await this.repo.stampTransition(tenantId, id, actorId, source ?? (actorId ? 'MANUAL' : 'AUTOMATION')).catch(() => undefined);
    /*
      Сдали работу — проверка «было/стало» сама (#4657).

      Только при переходе В этап сдачи (проверка, тестирование, согласование, готово), а
      не при каждом перетаскивании: пересортировка внутри «Готово» новых материалов не
      приносит. Запуск отложен и сам решает, есть ли что сравнивать.
    */
    const stage = column.stage_type ?? (isReviewColumn(column.name) ? 'review' : isDoneColumn(column.name) ? 'done' : 'work');
    // причина без снимков «после» — до автопроверки: отчёт её покажет и в блоке, и в сообщении
    if (afterGap && afterReason && actorId) {
      await this.beforeAfter?.recordNoAfterReason(tenantId, id, actorId, afterReason)
        .catch((e) => this.log.warn(`причина без снимков «после», задача ${id}: ${(e as Error).message}`));
    }
    if (String(task.column_id) !== String(dto.columnId) && HANDOFF_STAGES.has(stage)) {
      this.beforeAfter?.scheduleAuto(tenantId, id, actorId);
    }
    return moved;
  }

  // ── соисполнители и наблюдатели ──

  listParticipants(tenantId: string, taskId: string) {
    return this.repo.participants(tenantId, taskId);
  }

  /**
   * Добавить человека к задаче.
   *
   * Соисполнитель делает работу вместе с исполнителем и видит задачу в «Моих».
   * Наблюдатель следит и получает уведомления, но исполнителем не считается: в отчётах
   * и загрузке он не участвует, иначе цифры по команде поехали бы.
   *
   * Уведомляем добавленного: узнать, что тебя записали в задачу, из ленты изменений —
   * не лучший способ, а для наблюдателя это вообще единственный сигнал.
   */
  async addParticipant(
    tenantId: string, taskId: string, actorId: string, userId: string, role: 'co_assignee' | 'watcher',
  ) {
    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    if (String(task.assignee_id ?? '') === String(userId) && role === 'co_assignee') {
      throw AppException.validation('Этот человек и так исполнитель задачи');
    }

    const added = await this.repo.addParticipant(tenantId, taskId, userId, role, actorId);
    if (!added) return this.repo.participants(tenantId, taskId); // уже был — молча

    await this.activity.log(tenantId, taskId, actorId, 'participant_added', { userId, role });
    void this.notify.participantAdded(tenantId, taskId, actorId, userId, role);
    const updated = (await this.repo.findById(tenantId, taskId))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return this.repo.participants(tenantId, taskId);
  }

  async removeParticipant(
    tenantId: string, taskId: string, actorId: string, userId: string, role: 'co_assignee' | 'watcher',
  ) {
    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');
    await this.repo.removeParticipant(tenantId, taskId, userId, role);
    await this.activity.log(tenantId, taskId, actorId, 'participant_removed', { userId, role });
    this.realtime.emit(tenantId, task.project_id, 'task.updated', task as any);
    return this.repo.participants(tenantId, taskId);
  }

  /**
   * Постановщик принял работу.
   *
   * Только он: подтвердить свою же сдачу исполнитель не должен — иначе согласование
   * превращается в лишний клик. Владельцу разрешаем как последней инстанции: он
   * отвечает за компанию, и заблокированная задача уволившегося постановщика не должна
   * висеть вечно.
   */
  async approve(tenantId: string, id: string, actor: { userId: string; role: string }): Promise<TaskRow> {
    const task = await this.gateApproval(tenantId, id, actor);
    return this.closeAccepted(tenantId, task, actor);
  }

  /**
   * #4799 BOARD02: проверяющий принял результат — из согласования или из этапа проверки
   * («На тестировании»). Закрывает задачу так же, как «Принять работу».
   */
  async acceptReview(tenantId: string, id: string, actor: { userId: string; role: string }): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (task.closed_at) throw AppException.conflict('Результат уже принят', { reason: 'decided' });
    this.assertCanDecide(task, actor);
    return this.closeAccepted(tenantId, task, actor);
  }

  /** #4799 BOARD02: вернуть на доработку из этапа проверки — причина обязательна. */
  async returnReview(tenantId: string, id: string, actor: { userId: string; role: string }, reason: string): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (task.closed_at) throw AppException.conflict('Результат уже принят', { reason: 'decided' });
    this.assertCanDecide(task, actor);
    return this.sendBack(tenantId, task, actor, reason);
  }

  /**
   * #5603: постановщик закрыл задачу, которую ему никто не сдавал, — она больше не нужна, и повтор
   * заканчивается вместе с ней. Раньше она возвращалась каждую неделю, сколько ни закрывай.
   *
   * Не останавливаем, когда закрытие — это сделанная работа: закрыл исполнитель, постановщик принял
   * сданное (этап проверки или ждёт приёмки) или человек ведёт повтор сам себе.
   */
  private async stopRepeatOnClose(tenantId: string, task: TaskRow, actorId: string | null): Promise<boolean> {
    if (!task.recurrence_id || !actorId || String(task.created_by ?? '') !== String(actorId)) return false;
    if (!task.assignee_id || String(task.assignee_id) === String(actorId) || task.approval_state === 'pending') return false;
    const from = await this.projects.findColumn(tenantId, task.project_id, String(task.column_id)) as { stage_type?: string | null } | null;
    if (['review', 'testing', 'approval', 'done'].includes(from?.stage_type ?? '')) return false;
    return this.stopRepeat(tenantId, String(task.id), actorId);
  }

  private async stopRepeat(tenantId: string, taskId: string, actorId: string): Promise<boolean> {
    const row = await this.recurrence.forTask(tenantId, taskId);
    if (!row) return false;
    await this.recurrence.remove(tenantId, String(row.task_id));
    await this.activity.log(tenantId, taskId, actorId, 'recurrence_cleared', { rule: describeRule(ruleOf(row)), byClose: true });
    return true;
  }

  /**
   * #4890, п. 4: «Неактуально — закрыть» в разборе решений. Закрывает задачу так же,
   * как приёмка (в «Готово» и closed_at), но в истории — «закрыта как неактуальная»,
   * а не «работа принята». Решает тот же человек, что и приёмку.
   */
  async closeIrrelevant(tenantId: string, id: string, actor: { userId: string; role: string }, note?: string | null): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (task.closed_at) throw AppException.conflict('Задача уже закрыта', { reason: 'decided' });
    this.assertCanDecide(task, actor);
    const columns = await this.projects.listColumns(tenantId, task.project_id);
    const done = columns.find((c) => isDoneColumn(c.name));
    if (done && task.column_id !== done.id) await this.repo.move(tenantId, String(task.id), done.id, 0, done.name);
    await this.repo.closeTask(tenantId, String(task.id));
    await this.repo.clearApproval(tenantId, String(task.id));
    await this.repo.stampTransition(tenantId, String(task.id), actor.userId, 'MANUAL').catch(() => undefined);
    const logId = await this.activity.log(tenantId, String(task.id), actor.userId, 'closed_irrelevant', { note: note?.slice(0, 300) ?? null });
    await this.stopRepeat(tenantId, String(task.id), actor.userId);
    const updated = (await this.repo.findById(tenantId, String(task.id)))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    void this.notify.taskStatusChanged(tenantId, String(task.id), actor.userId, done?.name ?? 'Готово', true, logId);
    return updated;
  }

  /**
   * #4890, п. 6: «Отменить» после решения в разборе — задача возвращается ровно туда,
   * где была: колонка и место в ней, этап приёмки, отметки «сдал / вернули / окно
   * доработки» (их ставит триггер ТЗ-30 — поэтому восстанавливаем вторым запросом).
   */
  async restoreDecision(tenantId: string, id: string, actor: { userId: string; role: string }, snap: DecisionSnapshot, action: string): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Задача не найдена — возможно, её удалили');
    this.assertCanDecide(task, actor);
    if (snap.column_id && String(task.column_id) !== String(snap.column_id)) {
      await this.repo.move(tenantId, id, String(snap.column_id), Number(snap.position ?? 0), String(snap.status ?? ''));
    }
    await this.repo.restoreDecisionMarks(tenantId, id, snap);
    await this.repo.stampTransition(tenantId, id, actor.userId, 'MANUAL').catch(() => undefined);
    await this.activity.log(tenantId, id, actor.userId, 'decision_undone', { action });
    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return updated;
  }

  private async closeAccepted(tenantId: string, task: TaskRow, actor: { userId: string; role: string }): Promise<TaskRow> {
    const id = String(task.id);
    const columns = await this.projects.listColumns(tenantId, task.project_id);
    const done = columns.find((c) => isDoneColumn(c.name));

    if (done && task.column_id !== done.id) {
      await this.repo.move(tenantId, id, done.id, 0, done.name);
    }
    await this.repo.closeTask(tenantId, id);
    await this.repo.clearApproval(tenantId, id);
    await this.repo.stampTransition(tenantId, id, actor.userId, 'MANUAL').catch(() => undefined);
    await this.activity.log(tenantId, id, actor.userId, 'approval_confirmed', {});
    this.knowledge.enqueue(tenantId, 'task', id);
    void this.announceClosed(tenantId, id, task.title);

    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    void this.notify.taskStatusChanged(
      tenantId, id, actor.userId, done?.name ?? 'Готово', true,
      await this.activity.log(tenantId, id, actor.userId, 'moved', { to: done?.name ?? 'Готово' }),
    );
    return updated;
  }

  /**
   * Постановщик вернул работу в дело.
   *
   * Причина обязательна не из вредности: «верните и переделайте» без объяснения —
   * самый частый способ поссорить команду, а исполнителю всё равно придётся идти
   * и спрашивать, что не так.
   */
  async returnForRework(
    tenantId: string, id: string, actor: { userId: string; role: string }, reason: string,
  ): Promise<TaskRow> {
    const task = await this.gateApproval(tenantId, id, actor);
    return this.sendBack(tenantId, task, actor, reason);
  }

  private async sendBack(tenantId: string, task: TaskRow, actor: { userId: string; role: string }, reason: string): Promise<TaskRow> {
    const id = String(task.id);
    const note = String(reason ?? '').trim();
    if (!note) throw AppException.validation('Напишите, что доработать');

    const columns = await this.projects.listColumns(tenantId, task.project_id);
    // возвращаем в первую рабочую колонку — не в «Готово» и не в «Проверку»
    const back = columns.find((c) => !isDoneColumn(c.name)) ?? columns[0];
    if (back && task.column_id !== back.id) {
      await this.repo.move(tenantId, id, back.id, 0, back.name);
    }
    if (task.closed_at) await this.repo.reopenTask(tenantId, id);
    await this.repo.clearApproval(tenantId, id);
    await this.repo.stampTransition(tenantId, id, actor.userId, 'MANUAL').catch(() => undefined);
    // Причина живёт в истории задачи: там её видно рядом с самим возвратом,
    // а не отдельным комментарием, который потеряется в переписке.
    await this.activity.log(tenantId, id, actor.userId, 'approval_returned', { reason: note.slice(0, 300) });

    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    void this.notify.approvalReturned(tenantId, id, actor.userId, note);
    return updated;
  }

  /**
   * «Сделал» — попросить перенос срока на следующую среду 17:00.
   *
   * Зачем кнопка: у регулярных дел («сводка каждую неделю») человек, закончив работу,
   * каждый раз лез в срок и ставил дату руками. Одно нажатие вместо календаря.
   *
   * Почему через подтверждение: иначе это кнопка «продлить себе срок», и сроки
   * перестают что-либо значить. Пока постановщик не ответил, deadline_at прежний —
   * задача не перестаёт быть просроченной от одного лишь желания исполнителя.
   *
   * Повторяющиеся задачи: у них после подтверждения уезжает и расписание (см. decide),
   * иначе планировщик тут же вернёт прежний срок и нажатие окажется бессмысленным.
   */
  async askDeadlineShift(
    tenantId: string, id: string, actor: { userId: string; role: string },
    /**
     * Куда двигать срок.
     *
     * Без даты это кнопка «Сделал — срок на среду» у повторяющихся дел: она сама
     * считает следующую среду. С датой — просьба перенести от ответа на догоняющий
     * вопрос: там срок называет исполнитель, и задача может быть любой.
     */
    to?: Date,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    /*
      Кнопка «Сделал — срок на среду» — только для повторяющихся дел.

      Она и задумана под них: закончил круг — следующий срок сам встаёт на среду. У
      разовой задачи «следующей среды» не существует, и кнопка там читалась как
      «продлить себе срок» — заказчик попросил убрать её со всех прочих задач.
      Просьба с ЯВНОЙ датой этим правилом не связана: там человек называет срок сам.
    */
    if (!to && !task.recurrence_id) {
      throw AppException.validation('«Сделал — срок на среду» работает только у повторяющихся задач. У разовой задачи срок меняется полем «Срок» в карточке.');
    }
    const mine = String(task.assignee_id ?? '') === String(actor.userId)
      || String(task.created_by ?? '') === String(actor.userId);
    if (!mine && actor.role !== 'owner') {
      throw AppException.forbidden('Перенести срок может исполнитель или постановщик задачи');
    }
    const tz = (await this.repo.userTimezone(tenantId, actor.userId))
      || (await this.repo.tenantTimezone(tenantId)) || 'Europe/Moscow';
    const target = to ?? nextWednesday(new Date(), tz);

    /*
      Постановщик сам себе подтверждение не шлёт.

      Он и есть тот, кто решает; отправить себе письмо «подтвердите» и нажать вторую
      кнопку — обряд ради обряда.
    */
    const decidesHimself = String(task.created_by ?? '') === String(actor.userId) || actor.role === 'owner';
    if (decidesHimself) {
      await this.repo.setDeadline(tenantId, id, target);
      emitTaskChanged({ tenantId, taskId: String(id), projectId: String(task.project_id), actorId: String(actor.userId), fields: ['deadline'], summary: `срок → ${target.toISOString().slice(0, 10)}` });
      // чужая просьба о переносе этим решением исчерпана — висеть ей незачем
      if (task.deadline_shift_to) await this.repo.clearDeadlineShift(tenantId, id);
      await this.shiftRecurrence(tenantId, task, target);
      await this.pushDeadlineOut(tenantId, task);
      const logId = await this.activity.log(tenantId, id, actor.userId, 'deadline_shifted', { to: target.toISOString() });
      void this.center.task({
        tenantId, taskId: String(id), kind: 'deadline', actorId: actor.userId, suffix: `s${logId}`,
        details: { deadline: target.toISOString() },
      });
    } else {
      await this.repo.askDeadlineShift(tenantId, id, target, actor.userId);
      await this.activity.log(tenantId, id, actor.userId, 'deadline_shift_asked', { to: target.toISOString() });
      void this.notify.deadlineShiftAsked(tenantId, id, actor.userId, target);
    }
    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return updated;
  }

  /**
   * Ответ на догоняющий вопрос «как идёт работа» (ТЗ-11, разд. 50).
   *
   * Отвечает исполнитель, и каждый ответ что-то меняет:
   *   успеваю   — только запись ответа. Это и есть обещание «спросим один раз»;
   *   блокер    — задача помечается BLOCKED и постановщик узнаёт об этом сейчас,
   *               а не из просроченной задачи завтра;
   *   перенос   — просьба сдвинуть срок обычным путём, с подтверждением постановщика.
   *               Срок при этом НЕ уезжает сам: иначе это кнопка «продлить себе срок».
   */
  async answerFollowup(
    tenantId: string, taskId: string, actor: { userId: string; role: string },
    answer: FollowupAnswer, shiftTo?: Date | null,
  ): Promise<{ answered: FollowupAnswer }> {
    const open = await this.followups.open(tenantId, taskId, actor.userId);
    if (!open) throw AppException.notFound('Вопрос по этой задаче уже закрыт');

    const task = await this.repo.findById(tenantId, taskId);
    if (!task) throw AppException.notFound('Task not found');

    const effects = effectsOf(answer);
    await this.followups.saveAnswer(open.id, answer);
    await this.followups.resolvePing(open.ping_id);
    await this.activity.log(tenantId, taskId, actor.userId, `followup_${answer}`, {});

    if (effects.markBlocked) {
      await this.repo.update(tenantId, taskId, { is_blocked: true });
    }
    /*
      Блокер — постановщику СРАЗУ (ТЗ-18 §10.2, эскалация). Правило «постановщик узнаёт»
      было записано в effectsOf, но никем не выполнялось: задача молча краснела флажком,
      а постановщик узнавал о срыве из просрочки. Про перенос он и так узнаёт — письмом
      из askDeadlineShift.
    */
    if (effects.notifyManager && effects.markBlocked && task.created_by && String(task.created_by) !== String(actor.userId)) {
      void this.notify.followupBlocked(tenantId, taskId, actor.userId).catch(() => undefined);
    }
    if (effects.askShift) {
      const to = shiftTarget(shiftTo ?? null, new Date(open.deadline_at), new Date());
      await this.askDeadlineShift(tenantId, taskId, actor, to);
    }

    const updated = (await this.repo.findById(tenantId, taskId))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return { answered: answer };
  }

  /** Решение постановщика по переносу: согласиться или отказать. */
  async decideDeadlineShift(
    tenantId: string, id: string, actor: { userId: string; role: string }, approve: boolean,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    this.assertCanDecide(task, actor);
    /*
      #4695: просьбу уже решили (второе нажатие, вторая вкладка, «Сделал — срок на среду»
      самого постановщика) — это не ошибка: результат тот, которого человек и хотел.
      Раньше здесь был отказ 409, и под красной плашкой приходила служба заботы.
    */
    if (!task.deadline_shift_to) return task;

    const to = new Date(task.deadline_shift_to as unknown as string);
    const asked = task.deadline_shift_by ? String(task.deadline_shift_by) : null;
    if (approve) {
      await this.repo.setDeadline(tenantId, id, to);
      emitTaskChanged({ tenantId, taskId: String(id), projectId: String(task.project_id), actorId: String(actor.userId), fields: ['deadline'], summary: `срок → ${to.toISOString().slice(0, 10)} (перенос согласован)` });
      await this.shiftRecurrence(tenantId, task, to);
      await this.pushDeadlineOut(tenantId, task);
    }
    await this.repo.clearDeadlineShift(tenantId, id);
    await this.repo.stampTransition(tenantId, id, actor.userId, 'MANUAL').catch(() => undefined);
    await this.activity.log(
      tenantId, id, actor.userId,
      approve ? 'deadline_shifted' : 'deadline_shift_declined', { to: to.toISOString() },
    );
    void this.notify.deadlineShiftDecided(tenantId, id, actor.userId, to, approve, asked);

    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return updated;
  }

  /**
   * Перенести срок решением постановщика, без просьбы исполнителя.
   *
   * Нужен разбору переписки (ТЗ-12, этап 7): «давайте лучше до понедельника» прозвучало
   * в чате уже после того, как задачу завели, и постановщик подтвердил перенос. Права и
   * журнал — те же, что у решения по просьбе о переносе: решает постановщик или владелец.
   */
  async setDeadlineByDecision(
    tenantId: string, id: string, actor: { userId: string; role: string }, to: Date,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    this.assertCanDecide(task, actor);
    await this.repo.setDeadline(tenantId, id, to);
    emitTaskChanged({ tenantId, taskId: String(id), projectId: String(task.project_id), actorId: String(actor.userId), fields: ['deadline'], summary: `срок → ${to.toISOString().slice(0, 10)}` });
    await this.shiftRecurrence(tenantId, task, to);
    await this.pushDeadlineOut(tenantId, task);
    const logId = await this.activity.log(tenantId, id, actor.userId, 'deadline_shifted', { to: to.toISOString(), source: 'chat' });
    void this.center.task({
      tenantId, taskId: String(id), kind: 'deadline', actorId: actor.userId, suffix: `s${logId}`, details: { deadline: to.toISOString() },
    });
    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return updated;
  }

  /**
   * У повторяющейся задачи вместе со сроком уезжает и расписание.
   *
   * Иначе выходит так: человек перенёс срок на следующую среду, а планировщик той же
   * ночью «замечает», что срок этого повтора наступил, и возвращает старую дату (по
   * правилу «не плодить, а переносить»). Нажатие оказалось бы бессмысленным.
   * Двигаем только вперёд: расписание, ушедшее дальше переноса, трогать незачем.
   *
   * Следующее срабатывание — ближайшее ПО ПРАВИЛУ после нового срока, а не сам срок
   * (#1585). Раньше ставили ровно новый срок: в этот миг повтор срабатывал, «переносил»
   * срок на ту же дату и писал это в журнал — у людей загоралась красная единица на
   * задаче, в которой ничего не изменилось, а просроченная задача так и висела.
   */
  /**
   * Новый срок — и во внешнюю систему, откуда пришёл проект (#4652).
   *
   * Поле «Срок» в карточке (/plan) выгрузку ставило, а перенос «Сделал — срок на
   * среду», решение по просьбе о переносе и перенос из переписки — нет. У проекта из
   * YouGile/Битрикс24 там оставалась прежняя дата, и встречная синхронизация при
   * следующей правке задачи на той стороне могла вернуть её сюда.
   */
  private async pushDeadlineOut(tenantId: string, task: TaskRow): Promise<void> {
    await this.outbox.enqueue(tenantId, String(task.project_id), 'task.update', String(task.id));
  }

  private async shiftRecurrence(tenantId: string, task: TaskRow, to: Date): Promise<void> {
    if (!task.recurrence_id) return;
    const rule = await this.recurrence.byTask(tenantId, String(task.id));
    if (!rule || new Date(rule.next_run_at).getTime() > to.getTime()) return;
    await this.recurrence.markRun(String(rule.id), new Date(rule.last_run_at ?? new Date()), nextRun(ruleOf(rule), to));
  }

  /**
   * Перенести задачу в другой проект.
   *
   * Живой случай заказчика: «поставил не туда и не могу перенести». Раньше это
   * лечилось только пересозданием задачи — с потерей переписки, вложений и времени.
   *
   * Колонку в целевом проекте подбираем по названию («В работе» → «В работе»), а не
   * ставим всегда первую: задача в работе не должна возвращаться в «Новые» просто
   * потому, что переехала. Нет такой колонки — берём первую.
   */
  async moveToProject(
    tenantId: string, id: string, actor: { userId: string; role: string }, projectId: string,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (String(task.project_id) === String(projectId)) return task;

    const target = await this.projects.findById(tenantId, projectId);
    if (!target) throw AppException.notFound('Проект не найден');
    // в закрытый проект переносить нельзя тому, кто его не видит: так задачу можно
    // было бы «спрятать» от себя же — и потерять
    if (!(await this.projects.canSee(tenantId, projectId, actor))) {
      throw AppException.forbidden('Этот проект доступен только его участникам');
    }

    const from = await this.projects.findById(tenantId, String(task.project_id));
    const columns = await this.projects.listColumns(tenantId, projectId);
    if (!columns.length) throw AppException.conflict('В целевом проекте нет ни одной колонки');
    const current = (await this.projects.listColumns(tenantId, String(task.project_id)))
      .find((c) => String(c.id) === String(task.column_id));
    const same = current && columns.find((c) => c.name.trim().toLowerCase() === current.name.trim().toLowerCase());
    const column = same ?? columns[0];

    const moved = await this.repo.moveToProject(tenantId, id, projectId, String(column.id), column.name);
    await this.repo.stampTransition(tenantId, id, actor.userId, 'MANUAL').catch(() => undefined);
    await this.activity.log(tenantId, id, actor.userId, 'project_moved', {
      from: from?.name ?? null, to: target.name, column: column.name,
    });
    // обе доски перерисовываются: на одной задача исчезла, на другой появилась
    this.realtime.emit(tenantId, String(task.project_id), 'task.deleted', { id } as any);
    this.realtime.emit(tenantId, projectId, 'task.updated', moved as any);
    return moved;
  }

  /** Включить или снять согласование — право постановщика (и владельца). */
  async setApprovalRequired(
    tenantId: string, id: string, actor: { userId: string; role: string }, value: boolean,
  ): Promise<TaskRow> {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    this.assertCanDecide(task, actor);
    await this.repo.setRequiresApproval(tenantId, id, value);
    // снятое согласование освобождает уже сданную работу: держать её в ожидании
    // после «согласование больше не нужно» было бы издевательством
    if (!value && task.approval_state === 'pending') await this.repo.clearApproval(tenantId, id);
    await this.activity.log(tenantId, id, actor.userId, 'approval_setting', { requiresApproval: value });
    const updated = (await this.repo.findById(tenantId, id))!;
    this.realtime.emit(tenantId, updated.project_id, 'task.updated', updated as any);
    return updated;
  }

  private async gateApproval(tenantId: string, id: string, actor: { userId: string; role: string }) {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    if (task.approval_state !== 'pending') throw AppException.conflict('Эта задача не ждёт подтверждения');
    this.assertCanDecide(task, actor);
    return task;
  }

  private assertCanDecide(task: TaskRow, actor: { userId: string; role: string }): void {
    const isManager = task.created_by && String(task.created_by) === String(actor.userId);
    // #4799: назначенный проверяющий решает наравне с постановщиком
    const isReviewer = task.reviewer_id && String(task.reviewer_id) === String(actor.userId);
    if (!isManager && !isReviewer && actor.role !== 'owner') {
      throw AppException.forbidden('Решение принимает постановщик задачи');
    }
  }

  /**
   * Приёмка работы: чего не хватает, чтобы сдавать.
   *
   * Спрашиваем только того, кто СДАЁТ свою работу, — исполнителя. Постановщик,
   * двигающий задачу в «Готово», как раз и есть проверяющий: ему этот диалог
   * показывал бы список претензий к чужой работе в момент, когда он её принимает.
   * Машинные переносы (агент, разбор дейлика) сюда не попадают: они идут без актора
   * или с confirmGate — диалог показывать некому.
   */
  private async handoffMissing(tenantId: string, task: TaskRow, column: { name: string; stage_type?: string | null }, actorId: string | null) {
    // сдача работы — в колонку проверки, согласования, «ждём клиента» или «готово» (тип этапа, ТЗ-30)
    const stage = column.stage_type ?? (isReviewColumn(column.name) ? 'review' : isDoneColumn(column.name) ? 'done' : 'work');
    const handingOver = stage !== 'work';
    if (!handingOver || !actorId || String(task.assignee_id ?? '') !== String(actorId)) return [];
    const [req, facts] = await Promise.all([
      this.repo.gateSettings(tenantId),
      this.repo.handoffFacts(tenantId, task.id, actorId),
    ]);
    /*
      Запрет — это «постановщик не примет без чек-листа». Своя собственная задача
      (сам поставил, сам делаешь) — решение самого человека: там проверка мягкая.
    */
    const notOwn = String(task.created_by ?? '') !== String(actorId);
    const strict = task.checklist_required !== false && notOwn;
    // #4763: скриншоты результата — то же правило: своя задача — решение самого человека
    // и только если компания вообще требует результат-файл при сдаче (Настройки → приёмка)
    const shots = req.attachment && task.shots_required !== false && notOwn;
    return handoffGate(req, facts, strict, shots);
  }

  /** #4748: тот же круг, что у приёмки (сдаёт исполнитель чужую задачу), и снимки «было» без «после». */
  private async afterReasonNeeded(tenantId: string, task: TaskRow, column: { name: string; stage_type?: string | null }, actorId: string | null): Promise<boolean> {
    const stage = column.stage_type ?? (isReviewColumn(column.name) ? 'review' : isDoneColumn(column.name) ? 'done' : 'work');
    if (stage === 'work' || !actorId || !this.beforeAfter) return false;
    if (String(task.assignee_id ?? '') !== String(actorId) || String(task.created_by ?? '') === String(actorId)) return false;
    return this.beforeAfter.needsAfterReason(tenantId, task.id);
  }

  /**
   * Направления задачи (задача #1295). Меняют те, кто с задачей работает: постановщик,
   * исполнитель и руководство, — как и остальные поля карточки.
   */
  async setDirections(tenantId: string, id: string, actor: { userId: string; role: string }, directions: string[]) {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    const me = String(actor.userId);
    const involved = String(task.created_by ?? '') === me || String(task.assignee_id ?? '') === me;
    if (!involved && actor.role !== 'owner' && actor.role !== 'manager') {
      throw AppException.forbidden('Направления меняют постановщик, исполнитель или руководитель');
    }
    const updated = await this.repo.setDirections(tenantId, id, [...new Set(directions)]);
    await this.activity.log(tenantId, id, actor.userId, 'directions', { directions });
    this.realtime.emit(tenantId, task.project_id, 'task.updated', updated as any);
    return updated;
  }

  /** #4763: «Не принимать без скриншотов результата» — решает постановщик или руководство. */
  async setShotsRequired(tenantId: string, id: string, actor: { userId: string; role: string }, required: boolean) {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    const isSetter = task.created_by && String(task.created_by) === String(actor.userId);
    if (!isSetter && actor.role !== 'owner' && actor.role !== 'manager') throw AppException.forbidden('Это решает постановщик задачи');
    const updated = await this.repo.setShotsRequired(tenantId, id, required);
    await this.activity.log(tenantId, id, actor.userId, 'shots_required', { required });
    this.realtime.emit(tenantId, task.project_id, 'task.updated', updated as any);
    return updated;
  }

  /**
   * «Не принимать без выполненного чек-листа» (задача #1386). Решает тот, кто задачу
   * ставил, или руководство — исполнитель сам себе проверку не снимает.
   */
  async setChecklistRequired(tenantId: string, id: string, actor: { userId: string; role: string }, required: boolean) {
    const task = await this.repo.findById(tenantId, id);
    if (!task) throw AppException.notFound('Task not found');
    const isSetter = task.created_by && String(task.created_by) === String(actor.userId);
    if (!isSetter && actor.role !== 'owner' && actor.role !== 'manager') {
      throw AppException.forbidden('Это решает постановщик задачи');
    }
    const updated = await this.repo.setChecklistRequired(tenantId, id, required);
    await this.activity.log(tenantId, id, actor.userId, 'checklist_required', { required });
    this.realtime.emit(tenantId, task.project_id, 'task.updated', updated as any);
    return updated;
  }

  /** Условия приёмки компании: читают все, меняет владелец. */
  gateSettings(tenantId: string) {
    return this.repo.gateSettings(tenantId);
  }

  saveGateSettings(tenantId: string, role: string, req: { checklist: boolean; comment: boolean; attachment: boolean; autoCheck?: boolean }) {
    if (role !== 'owner') throw AppException.forbidden('Условия приёмки задаёт владелец');
    return this.repo.saveGateSettings(tenantId, req);
  }
}

/** «2 ч 15 мин» / «40 сек» — человек должен сразу понять, о каком объёме речь. */
function formatHours(hours: number): string {
  const minutes = Math.round(hours * 60);
  if (minutes < 1) return `${Math.max(1, Math.round(hours * 3600))} сек`;
  if (minutes < 60) return `${minutes} мин`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? `${h} ч ${m} мин` : `${h} ч`;
}
