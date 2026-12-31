import { stampTaskChanges, TransitionSource } from '../../common/task-changes/stamp';
import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { ConfirmSource } from '../nl/auto-task';
import { scheduleAutoConfirm } from '../nl/auto-confirm.schedule';
import { personalOverdueSql, stageSql } from './responsibility';
import { GateFacts, GateRequirements } from './handoff-gate';
import { buildRegistry, RegistryFilters } from './task-registry';

export interface TaskRow {
  id: string;
  tenant_id: string;
  /** Задача в корзине: для человека она удалена, вернуть её можно оттуда (0129). */
  deleted_at?: string | null;
  deleted_by?: string | null;
  delete_reason?: string | null;
  project_id: string;
  column_id: string;
  position: number;
  title: string;
  description: string | null;
  assignee_id: string | null;
  created_by: string | null;
  status: string;
  is_blocked: boolean;
  cost_current: string;
  priority: string;
  created_at: Date;
  /** личный план: на какой день человек взял задачу (не срок) */
  focus_date: string | null;
  updated_at: Date;
  /** Растёт на каждом содержательном изменении (триггер); телефон сверяет через If-Match. */
  version: number;
  closed_at: Date | null;
  /** Нужно ли подтверждение постановщика, чтобы задача считалась завершённой. */
  requires_approval: boolean;
  /** Задачу завёл разбор переписки, а не человек (0137). */
  created_by_ai?: boolean;
  /** Без выполненного чек-листа задачу не сдать (0142, по умолчанию да). */
  checklist_required?: boolean;
  /** #4763: не принимать без скриншотов результата */
  shots_required?: boolean;
  /** Направления задачи (0143): бэкенд, фронтенд, контент… */
  directions?: string[];
  /** none | pending — работа сдана и ждёт ответа постановщика. */
  approval_state: string;
  /** #4799: кто проверяет результат; пусто — постановщик (0243). */
  reviewer_id?: string | null;
  /** #4846: родительская задача — эта задача её подзадача (0248). */
  parent_task_id?: string | null;
  /** ТЗ-30: когда сдал на проверку и когда вернули (ставит триггер). */
  submitted_at?: Date | null;
  returned_at?: Date | null;
  approval_requested_at: Date | null;
  approval_requested_by: string | null;
  /** Задачу объединили с этой: она остаётся в списках, но помечена и закрыта. */
  merged_into_id?: string | null;
  merged_at?: Date | null;
  /** Срок задачи. */
  deadline_at?: Date | null;
  /** Предложенный перенос срока («Сделал») — ждёт слова постановщика. */
  deadline_shift_to?: Date | null;
  deadline_shift_by?: string | null;
  deadline_shift_at?: Date | null;
  /** Повтор, из которого выросла задача: у него после переноса уезжает расписание. */
  recurrence_id?: string | null;
}

export type { TransitionSource } from '../../common/task-changes/stamp';

/**
 * #4890, п. 6: состояние задачи до решения в разборе — чтобы «Отменить» вернуло её
 * ровно туда, где она была (колонка, место, приёмка, отметки ответственности ТЗ-30).
 */
export interface DecisionSnapshot {
  column_id: string | null; position: number | null; status: string | null;
  closed_at: string | null; approval_state: string | null;
  approval_requested_at: string | null; approval_requested_by: string | null;
  submitted_at: string | null; first_submitted_at: string | null; returned_at: string | null; fix_deadline_at: string | null;
}

@Injectable()
export class TasksRepository {
  constructor(private readonly db: DbService) {}

  /** #4665: «Задача поставлена от вас» через 30 секунд (отправляет тик AutoConfirmService). */
  scheduleAutoConfirm(tenantId: string, userId: string, taskId: string, source: ConfirmSource): Promise<string | null> {
    return scheduleAutoConfirm(this.db, tenantId, userId, taskId, { projectWhy: null, assigneeWhy: null, source });
  }

  /**
   * Кто и откуда перенёс задачу (ТЗ-32). Сам переход пишет триггер базы — автора он не
   * знает; дописываем в свежие записи этой задачи, ещё не помеченные. Действие ИИ —
   * actor_type SYSTEM_AGENT, автор — человек, который его запустил.
   */
  async stampTransition(tenantId: string, taskId: string, actorId: string | null, source: TransitionSource): Promise<void> {
    await stampTaskChanges(this.db, tenantId, taskId, actorId, source);
  }

  /** Роль человека — для проверки «видит ли проект» там, где роли под рукой нет. */
  async userRole(tenantId: string, userId: string): Promise<string | null> {
    const r = await this.db.one<{ role: string }>(`SELECT r.code AS role FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND u.id = $2`, [tenantId, userId]);
    return r?.role ?? null;
  }

  /**
   * Задача по номеру.
   *
   * Удалённая в корзину считается отсутствующей: её нельзя открыть, двигать,
   * комментировать и удалить второй раз. Так и должно быть — для человека она
   * удалена; вернуть её можно только через корзину.
   */
  findById(tenantId: string, id: string): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `SELECT * FROM tasks WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`,
      [tenantId, id],
    );
  }

  /** Та же задача, но включая корзину — для восстановления и окончательного удаления. */
  findAny(tenantId: string, id: string): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `SELECT * FROM tasks WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
  }

  /*
    ───── Корзина (ТЗ «Central Security System», п. 22) ─────

    Удалённая задача не исчезает: она получает `deleted_at` и пропадает из всех
    человеческих списков — доска, реестр, фокус, поиск, счётчики. По номеру она
    по-прежнему доступна: иначе её нельзя будет вернуть, а ссылки в переписке
    («задача #1234») перестанут открываться.

    Стереть насовсем — отдельное право и прежний, физический путь.
  */
  async trash(tenantId: string, taskId: string, actorId: string, reason: string | null): Promise<void> {
    const row = await this.db.one<{ project_id: string }>(
      `UPDATE tasks SET deleted_at = now(), deleted_by = $3::bigint, delete_reason = $4
        WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL
        RETURNING project_id::text`,
      [tenantId, taskId, actorId, reason],
    );
    if (!row) return;
    /*
      Журнал изменений: для базы это обычная правка, а для телефона — исчезновение.
      Без этой записи задача осталась бы на экране приложения до полной перезагрузки.
    */
    await this.db.query(
      `INSERT INTO change_log (tenant_id, entity_type, entity_id, parent_id, op)
       VALUES ($1, 'task', $2::bigint, $3::bigint, 'delete')`,
      [tenantId, taskId, row.project_id],
    );
  }

  async restore(tenantId: string, taskId: string): Promise<void> {
    const row = await this.db.one<{ project_id: string }>(
      `UPDATE tasks SET deleted_at = NULL, deleted_by = NULL, delete_reason = NULL
        WHERE tenant_id = $1 AND id = $2
        RETURNING project_id::text`,
      [tenantId, taskId],
    );
    if (!row) return;
    await this.db.query(
      `INSERT INTO change_log (tenant_id, entity_type, entity_id, parent_id, op)
       VALUES ($1, 'task', $2::bigint, $3::bigint, 'insert')`,
      [tenantId, taskId, row.project_id],
    );
  }

  findTrashed(tenantId: string, taskId: string): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `SELECT * FROM tasks WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NOT NULL`,
      [tenantId, taskId],
    );
  }

  trashList(tenantId: string) {
    return this.db.many<{ id: string; title: string; project_id: string; project_name: string; deleted_at: string; deleted_by_name: string | null; delete_reason: string | null }>(
      `SELECT t.id::text, t.title, t.project_id::text, p.name AS project_name, t.deleted_at, u.full_name AS deleted_by_name, t.delete_reason
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         LEFT JOIN users u ON u.id = t.deleted_by
        WHERE t.tenant_id = $1 AND t.deleted_at IS NOT NULL
        ORDER BY t.deleted_at DESC
        LIMIT 200`,
      [tenantId],
    );
  }

  // ---- перенос срока «Сделал» ----
  /** Предложить новый срок: сам deadline_at не трогаем, пока постановщик не ответил. */
  askDeadlineShift(tenantId: string, id: string, to: Date, byUserId: string): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks
          SET deadline_shift_to = $3, deadline_shift_by = $4, deadline_shift_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, to, byUserId],
    );
  }

  /** Решение принято — предложение убираем в любом случае, принято оно или нет. */
  clearDeadlineShift(tenantId: string, id: string): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks
          SET deadline_shift_to = NULL, deadline_shift_by = NULL, deadline_shift_at = NULL, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id],
    );
  }

  /** Направления задачи — отметками в карточке (задача #1295). */
  setDirections(tenantId: string, id: string, directions: string[]): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET directions = $3::text[], updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, directions],
    );
  }

  /** #4763: «Не принимать без скриншотов результата» — решение постановщика в карточке. */
  setShotsRequired(tenantId: string, id: string, required: boolean): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET shots_required = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, required],
    );
  }

  /** «Не принимать без выполненного чек-листа» — решение постановщика в карточке. */
  setChecklistRequired(tenantId: string, id: string, required: boolean): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET checklist_required = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, required],
    );
  }

  /**
   * Поставить срок ровным значением.
   *
   * Не через общий setEstimateDeadline: тот собран на COALESCE и умеет только
   * «оставить как было», а здесь срок задаётся точно и безусловно.
   */
  setDeadline(tenantId: string, id: string, at: Date | null): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET deadline_at = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, at],
    );
  }

  /** Пояс исполнителя: «следующая среда 17:00» считается по его календарю, не по серверному. */
  /** Пояс компании: запасной, когда у человека своего нет. */
  async tenantTimezone(tenantId: string): Promise<string | null> {
    const row = await this.db.one<{ timezone: string | null }>(
      `SELECT timezone FROM tenants WHERE id=$1`, [tenantId],
    );
    return row?.timezone ?? null;
  }

  async userTimezone(tenantId: string, userId: string): Promise<string | null> {
    const row = await this.db.one<{ timezone: string | null }>(
      `SELECT timezone FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, userId],
    );
    return row?.timezone ?? null;
  }

  /**
   * `only` — одна задача (карточка по ссылке); `recentDays` — без завершённых раньше этого срока:
   * на них приходилось 80% веса доски, а на экране они свёрнуты (#5435).
   */
  listByProject(tenantId: string, projectId: string, pick: { only?: string; recentDays?: number } = {}): Promise<TaskRow[]> {
    return this.db.many<TaskRow>(
      // Удалённые в корзину на доске не показываем — см. `trash`.
      // длина фрагмента созвона (ТЗ-25) — значок «🎙 15 сек» на карточке доски
      `SELECT tasks.*,
              (SELECT round((a.end_ms - a.start_ms) / 1000.0)::int FROM task_audio_proofs a
                WHERE a.task_id = tasks.id AND a.status = 'ready') AS audio_proof_sec
         FROM tasks WHERE tenant_id = $1 AND project_id = $2 AND deleted_at IS NULL
          AND ($3::bigint IS NULL OR id = $3::bigint)
          AND ($4::int IS NULL OR closed_at IS NULL OR closed_at > now() - make_interval(days => $4::int))
        ORDER BY column_id, position ASC`,
      [tenantId, projectId, pick.only ?? null, pick.recentDays ?? null],
    );
  }

  /** Сколько задач не вошло в «недавнее» — по колонкам: счётчик колонки остаётся полным. */
  olderByColumn(tenantId: string, projectId: string, recentDays: number): Promise<{ column_id: string; n: number }[]> {
    return this.db.many(
      `SELECT column_id::text, count(*)::int AS n FROM tasks
        WHERE tenant_id = $1 AND project_id = $2 AND deleted_at IS NULL AND closed_at <= now() - make_interval(days => $3::int)
        GROUP BY column_id`, [tenantId, projectId, recentDays]);
  }

  /**
   * Сквозная выборка задач по всем проектам организации — для вкладок «Мои» и «Порученные».
   * scope=mine — я исполнитель; scope=delegated — я руководитель, а исполнитель кто-то другой
   * (свои же задачи не дублируются между вкладками). Архивные проекты не показываем.
   */
  listForUser(
    tenantId: string,
    userId: string,
    scope: 'mine' | 'delegated' | 'review',
    includeClosed: boolean,
    /**
     * Закрытые — только не старше стольких часов. «Фокусу дня» нужны закрытые СЕГОДНЯ
     * (полоса «X из Y»), а без границы приезжали все закрытые задачи человека за всё
     * время — сотни строк ради одного счётчика. null — без границы (поиск по своим).
     */
    closedWithinHours: number | null = null,
  ): Promise<(TaskRow & {
    project_name: string; column_name: string; assignee_name: string | null; manager_name: string | null;
    checklistTotal: number; checklistDone: number;
  })[]> {
    // review — то, что уже сдали и ждут от меня решения: я постановщик, работал кто-то
    // другой, и задача стоит в колонке проверки. Именно это считает бейдж «Фокуса дня».
    // «Мои» — это и то, что делаю сам, и то, где я соисполнитель: человек, который
    // фактически делает работу, должен видеть её у себя, а не искать по чужим доскам.
    const scopeSql = scope === 'mine'
      ? `(t.assignee_id = $2 OR EXISTS (
            SELECT 1 FROM task_participants tp
             WHERE tp.tenant_id = t.tenant_id AND tp.task_id = t.id
               AND tp.user_id = $2 AND tp.role = 'co_assignee'))`
      : scope === 'review'
        ? `t.created_by = $2 AND (t.assignee_id IS NULL OR t.assignee_id <> $2)
           AND t.closed_at IS NULL AND ${stageSql('t')} IN ('testing', 'review', 'approval')`
        : `t.created_by = $2 AND (t.assignee_id IS NULL OR t.assignee_id <> $2)`;
    const params: unknown[] = [tenantId, userId, includeClosed];
    // Граница для закрытых — параметром, только когда задана: лишний параметр Postgres
    // не прощает (грабли реестра).
    let closedBound = '';
    if (includeClosed && closedWithinHours != null) {
      params.push(closedWithinHours);
      closedBound = `AND (t.closed_at IS NULL OR t.closed_at >= now() - make_interval(hours => $${params.length}::int))`;
    }
    // Корзина в списки не попадает (слой безопасности, 0129): раньше удалённые всплывали
    // в «Фокусе дня». Счётчик чек-листа — сразу здесь: карточка фокуса его показывает,
    // а приходил он только с доски.
    return this.db.many(
      `SELECT t.*, p.name AS project_name, bc.name AS column_name,
              ua.full_name AS assignee_name, um.full_name AS manager_name,
              -- ТЗ-30: этап и личная просрочка — экрану не нужно гадать по названию колонки
              ${stageSql('t')} AS stage, ${personalOverdueSql('t')} AS personal_overdue,
              (SELECT count(*)::int FROM task_checklist_items ci WHERE ci.task_id = t.id) AS "checklistTotal",
              (SELECT count(*)::int FROM task_checklist_items ci WHERE ci.task_id = t.id AND ci.is_done) AS "checklistDone"
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN board_columns bc ON bc.id = t.column_id
         LEFT JOIN users ua ON ua.id = t.assignee_id
         LEFT JOIN users um ON um.id = t.created_by
        WHERE t.tenant_id = $1 AND ${scopeSql}
          AND t.deleted_at IS NULL
          AND p.status <> 'archived'
          AND ($3::boolean OR t.closed_at IS NULL)
          ${closedBound}
        ORDER BY t.closed_at IS NOT NULL,
                 t.deadline_at IS NULL, t.deadline_at ASC,
                 CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END,
                 t.created_at DESC`,
      params,
    );
  }

  /**
   * Поставить или снять дату фокуса.
   *
   * Планировать может только тот, кто задачу делает: это личный план, а не поручение.
   * Проверка исполнителя — в сервисе, здесь только запись.
   */
  async setFocusDate(tenantId: string, taskId: string, date: string | null): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET focus_date = $3::date, updated_at = now()
        WHERE tenant_id = $1 AND id = $2
        RETURNING *`,
      [tenantId, taskId, date],
    );
  }

  /**
   * #4720: последние задачи, над которыми человек работал сам — создал, написал,
   * перенёс, приложил файл (журнал task_activity). Свежая — первой.
   */
  recent(tenantId: string, userId: string, limit: number) {
    return this.db.many<{
      id: string; title: string; project_id: string; project_name: string; column_name: string | null;
      stage_type: string | null; closed: boolean; overdue: boolean; priority: string; at: string;
    }>(
      `SELECT t.id, t.title, t.project_id, p.name AS project_name, c.name AS column_name, c.stage_type,
              t.closed_at IS NOT NULL AS closed,
              (t.closed_at IS NULL AND t.deadline_at IS NOT NULL AND t.deadline_at < now()) AS overdue,
              t.priority, a.at
         FROM (SELECT task_id, max(created_at) AS at FROM task_activity
                WHERE tenant_id = $1 AND actor_id = $2 GROUP BY task_id
                ORDER BY at DESC LIMIT 40) a
         JOIN tasks t ON t.id = a.task_id AND t.tenant_id = $1 AND t.deleted_at IS NULL
         JOIN projects p ON p.id = t.project_id AND p.status <> 'archived'
         LEFT JOIN board_columns c ON c.id = t.column_id
        ORDER BY a.at DESC
        LIMIT $3`,
      [tenantId, userId, limit],
    );
  }

  /** Незакрытые задачи, запланированные на прошедшие дни, — «хвосты» для разбора. */
  leftovers(tenantId: string, userId: string, today: string): Promise<(TaskRow & { project_name: string })[]> {
    return this.db.many(
      `SELECT t.*, p.name AS project_name
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND t.assignee_id = $2 AND t.deleted_at IS NULL
          AND t.closed_at IS NULL
          AND t.focus_date IS NOT NULL AND t.focus_date < $3::date
          AND p.status <> 'archived'
        ORDER BY t.focus_date, t.id`,
      [tenantId, userId, today],
    );
  }

  /** Флаг «задача передана ИИ-агенту» (виртуальный исполнитель). */
  async setAgentAssigned(tenantId: string, taskId: string, value: boolean): Promise<void> {
    await this.db.query(`UPDATE tasks SET agent_assigned=$3 WHERE tenant_id=$1 AND id=$2`, [tenantId, taskId, value]);
  }

  async create(input: {
    tenantId: string;
    projectId: string;
    columnId: string;
    status: string;
    title: string;
    description?: string | null;
    assigneeId?: string | null;
    createdBy?: string | null;
    priority?: string | null;
    deadlineAt?: string | null;
    estimateHours?: number | null;
    labelIds?: string[];
    /** Нужно ли подтверждение постановщика при завершении. Умолчание — да. */
    requiresApproval?: boolean;
    /** Сообщение чата, из которого выросла задача: по нему карточка открывает разговор. */
    sourceChatMessageId?: string | null;
    /** Задачу завёл ИИ (разбор переписки), а не человек из формы. */
    createdByAi?: boolean;
    directions?: string[];
    clientId?: string | null;
  }): Promise<TaskRow> {
    return this.db.withTransaction(async (client) => {
      const posRes = await client.query<{ next: number }>(
        `SELECT COALESCE(MAX(position) + 1, 0) AS next FROM tasks
          WHERE tenant_id = $1 AND column_id = $2`,
        [input.tenantId, input.columnId],
      );
      const position = posRes.rows[0].next;
      const res = await client.query<TaskRow>(
        `INSERT INTO tasks
           (tenant_id, project_id, column_id, position, title, description, assignee_id, status, created_by,
            priority, deadline_at, estimate_hours, requires_approval,
            source_chat_message_id, created_by_ai, directions, client_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,
                 COALESCE($10::varchar, 'normal'), $11::timestamptz, $12::numeric,
                 COALESCE($13::boolean, TRUE), $14::bigint, $15, $16::text[], $17::bigint) RETURNING *`,
        [
          input.tenantId,
          input.projectId,
          input.columnId,
          position,
          input.title,
          input.description ?? null,
          input.assigneeId ?? null,
          input.status,
          input.createdBy ?? null,
          input.priority ?? null,
          input.deadlineAt ?? null,
          input.estimateHours ?? null,
          input.requiresApproval ?? null,
          input.sourceChatMessageId ?? null,
          input.createdByAi === true,
          input.directions ?? [],
          input.clientId ?? null,
        ],
      );
      const task = res.rows[0];

      // Метки вешаем в той же транзакции: задача с половиной заданных полей хуже,
      // чем неудача целиком. Принадлежность метки арендатору проверяет сам запрос.
      if (input.labelIds?.length) {
        await client.query(
          `INSERT INTO task_labels (tenant_id, task_id, label_id)
           SELECT $1::bigint, $2::bigint, l.id FROM labels l
            WHERE l.tenant_id = $1::bigint AND l.id = ANY($3::bigint[])
           ON CONFLICT DO NOTHING`,
          [input.tenantId, task.id, input.labelIds],
        );
      }
      return task;
    });
  }

  /** Учтённое время по задаче: удалять такую нельзя — это финансовая история проекта. */
  /**
   * Сколько по задаче реально наработано, в часах.
   *
   * Считаем время, а не количество записей: раньше здесь стоял COUNT, и случайный
   * запуск таймера на две секунды выглядел так же, как три дня работы.
   * Незакрытая запись (таймер идёт прямо сейчас) считается до текущего момента —
   * она тоже станет часами, как только человек нажмёт «стоп».
   */
  async loggedHours(tenantId: string, taskId: string): Promise<number> {
    const row = await this.db.one<{ hours: string }>(
      `SELECT COALESCE(SUM(EXTRACT(EPOCH FROM (COALESCE(timestamp_end, now()) - timestamp_start))), 0) / 3600.0 AS hours
         FROM time_logs WHERE tenant_id=$1 AND task_id=$2`,
      [tenantId, taskId],
    );
    return Number(row?.hours ?? 0);
  }

  /**
   * Полное удаление задачи вместе с её спутниками.
   *
   * Внешние ключи на tasks почти нигде не каскадные, поэтому строки-спутники
   * (комментарии, чек-лист, метки, вложения, история) убираем явно и в одной
   * транзакции. Ссылки, где задача необязательна (алерты, рекомендации,
   * черновики со встреч, разборы стендапов), обнуляем: сами записи осмысленны
   * и без задачи, терять их незачем.
   *
   * Учтённое время НЕ УДАЛЯЕТСЯ, а переезжает в архив вместе со стоимостью задачи:
   * часы уже оплачены людям и посчитаны в себестоимости проекта, и стереть их значило
   * бы изменить P&L задним числом. Задача уходит с доски, деньги остаются на месте.
   */
  async remove(tenantId: string, taskId: string, actorId: string | null = null): Promise<void> {
    await this.db.withTransaction(async (client) => {
      await client.query(
        `INSERT INTO deleted_task_costs (tenant_id, project_id, task_id, task_title, cost, deleted_by)
         SELECT t.tenant_id, t.project_id, t.id, t.title, t.cost_current, $3
           FROM tasks t WHERE t.tenant_id=$2 AND t.id=$1`,
        [taskId, tenantId, actorId],
      );
      await client.query(
        `INSERT INTO deleted_time_logs (tenant_id, project_id, task_id, user_id, timestamp_start, timestamp_end)
         SELECT tl.tenant_id, t.project_id, tl.task_id, tl.user_id, tl.timestamp_start, tl.timestamp_end
           FROM time_logs tl JOIN tasks t ON t.id = tl.task_id
          WHERE tl.tenant_id=$2 AND tl.task_id=$1`,
        [taskId, tenantId],
      );
      await client.query(`DELETE FROM time_logs WHERE tenant_id=$2 AND task_id=$1`, [taskId, tenantId]);

      for (const sql of [
        `DELETE FROM task_labels WHERE task_id=$1`,
        `DELETE FROM task_watchers WHERE task_id=$1`,
        `DELETE FROM task_checklist_items WHERE task_id=$1`,
        `DELETE FROM task_comments WHERE task_id=$1`,
        `DELETE FROM task_attachments WHERE task_id=$1`,
        `DELETE FROM task_activity WHERE task_id=$1`,
        `DELETE FROM task_reads WHERE task_id=$1`,
        `DELETE FROM task_embeddings WHERE task_id=$1`,
        `DELETE FROM assignment_audit WHERE task_id=$1`,
      ]) {
        await client.query(sql, [taskId]);
      }
      for (const sql of [
        `UPDATE alerts SET task_id=NULL WHERE task_id=$1`,
        `UPDATE standup_actions SET task_id=NULL WHERE task_id=$1`,
        `UPDATE recommendations SET task_id=NULL WHERE task_id=$1`,
        `UPDATE meeting_task_drafts SET task_id=NULL WHERE task_id=$1`,
      ]) {
        await client.query(sql, [taskId]);
      }
      // след во внешних системах и в базе знаний: иначе задача «воскреснет» при
      // следующем импорте или останется цитироваться в ответах ИИ
      await client.query(
        `DELETE FROM external_refs WHERE tenant_id=$1 AND entity_type='task' AND local_id=$2`,
        [tenantId, taskId],
      );
      await client.query(
        `DELETE FROM knowledge_chunks WHERE tenant_id=$1 AND source_type='task' AND source_id=$2`,
        [tenantId, taskId],
      );
      await client.query(`DELETE FROM tasks WHERE tenant_id=$1 AND id=$2`, [tenantId, taskId]);
    });
  }

  async update(
    tenantId: string,
    id: string,
    patch: Partial<{
      title: string;
      description: string | null;
      assignee_id: string | null;
      created_by: string | null;
      is_blocked: boolean;
      priority: string;
      client_id: string | null;
    }>,
  ): Promise<TaskRow | null> {
    const fields: string[] = [];
    const values: any[] = [];
    let i = 1;
    for (const [key, value] of Object.entries(patch)) {
      if (value === undefined) continue;
      fields.push(`${key} = $${i++}`);
      values.push(value);
    }
    if (fields.length === 0) return this.findById(tenantId, id);
    fields.push(`updated_at = now()`);
    values.push(tenantId, id);
    const res = await this.db.one<TaskRow>(
      `UPDATE tasks SET ${fields.join(', ')}
        WHERE tenant_id = $${i++} AND id = $${i} RETURNING *`,
      values,
    );
    return res;
  }

  /** Клиент из этой организации — чужого к задаче не привязать. */
  /** Кто из названных — живые сотрудники этой компании (#4661: чужой id участником не станет). */
  async activeUserIds(tenantId: string, ids: string[]): Promise<Set<string>> {
    if (!ids.length) return new Set();
    const rows = await this.db.many<{ id: string }>(
      `SELECT id::text AS id FROM users WHERE tenant_id = $1 AND is_active = TRUE AND id::text = ANY($2::text[])`,
      [tenantId, ids],
    );
    return new Set(rows.map((r) => String(r.id)));
  }

  /** Отключённый сотрудник (или чужой): задачу на него не ставим. null — такого нет. */
  async userActive(tenantId: string, userId: string): Promise<{ active: boolean; name: string } | null> {
    const r = await this.db.one<{ is_active: boolean; full_name: string }>(
      `SELECT is_active, full_name FROM users WHERE tenant_id = $1 AND id = $2`, [tenantId, userId],
    );
    return r ? { active: r.is_active, name: r.full_name } : null;
  }

  async clientExists(tenantId: string, clientId: string): Promise<boolean> {
    const r = await this.db.one(`SELECT 1 FROM clients WHERE tenant_id = $1 AND id = $2`, [tenantId, clientId]);
    return !!r;
  }

  /**
   * Пункты чек-листа пачкой — при создании задачи.
   *
   * Голосовая постановка и разбор встречи приносят задачу уже с шагами: заводить их
   * по одному запросу значит превратить одно действие человека в десять походов в сеть.
   */
  async addChecklist(tenantId: string, taskId: string, items: string[]): Promise<void> {
    const clean = items.map((t) => String(t ?? '').trim()).filter(Boolean).slice(0, 30);
    if (!clean.length) return;
    const values = clean.map((_, i) => `($1,$2,$${i + 3},${i})`).join(',');
    await this.db.query(
      `INSERT INTO task_checklist_items (tenant_id, task_id, text, position) VALUES ${values}`,
      [tenantId, taskId, ...clean.map((t) => t.slice(0, 500))],
    );
  }

  // ── соисполнители и наблюдатели ──

  /**
   * Кто ещё в задаче.
   *
   * Роль хранится строкой, а не двумя таблицами: это один и тот же вопрос — «кто рядом
   * с задачей», и разводить его по разным местам значит дублировать всю обвязку.
   */
  participants(tenantId: string, taskId: string): Promise<{
    user_id: string; role: string; full_name: string; avatar_file_id: string | null;
  }[]> {
    return this.db.many(
      // аватар лежит идентификатором файла, а не ссылкой: колонки avatar_url нет
      `SELECT tp.user_id::text, tp.role, u.full_name, u.avatar_file_id::text
         FROM task_participants tp
         JOIN users u ON u.id = tp.user_id
        WHERE tp.tenant_id = $1 AND tp.task_id = $2
        ORDER BY tp.role, u.full_name`,
      [tenantId, taskId],
    );
  }

  /** Повторное добавление того же человека — не ошибка, а просто ничего. */
  async addParticipant(
    tenantId: string, taskId: string, userId: string, role: string, addedBy: string | null,
  ): Promise<boolean> {
    const row = await this.db.one<{ user_id: string }>(
      `INSERT INTO task_participants (tenant_id, task_id, user_id, role, added_by)
       VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING user_id::text`,
      [tenantId, taskId, userId, role, addedBy],
    );
    return !!row;
  }

  async removeParticipant(tenantId: string, taskId: string, userId: string, role: string): Promise<void> {
    await this.db.query(
      `DELETE FROM task_participants
        WHERE tenant_id=$1 AND task_id=$2 AND user_id=$3 AND role=$4`,
      [tenantId, taskId, userId, role],
    );
  }

  /**
   * Участники всех задач проекта — одним запросом для доски.
   *
   * По одному запросу на карточку доска бы легла: на большом проекте это сотни
   * обращений ради подписи «+2».
   */
  participantsByProject(tenantId: string, projectId: string, ids: string[] | null = null): Promise<{
    task_id: string; user_id: string; role: string; full_name: string;
  }[]> {
    return this.db.many(
      `SELECT tp.task_id::text, tp.user_id::text, tp.role, u.full_name
         FROM task_participants tp
         JOIN tasks t ON t.id = tp.task_id
         JOIN users u ON u.id = tp.user_id
        WHERE tp.tenant_id = $1 AND t.project_id = $2 AND ($3::bigint[] IS NULL OR t.id = ANY($3::bigint[]))`,
      [tenantId, projectId, ids],
    );
  }

  async closeTask(tenantId: string, id: string): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET closed_at = now(), updated_at = now()
        WHERE tenant_id = $1 AND id = $2 AND closed_at IS NULL`,
      [tenantId, id],
    );
  }

  /**
   * Работа сдана и ждёт постановщика.
   *
   * Задача НЕ закрывается: «сделал» и «принято» — разные события, и пока второго нет,
   * задача не должна попадать в отчёты как завершённая.
   */
  async requestApproval(tenantId: string, id: string, actorId: string | null): Promise<void> {
    await this.db.query(
      `UPDATE tasks
          SET approval_state='pending', approval_requested_at=now(), approval_requested_by=$3,
              updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, actorId],
    );
  }

  /** Ответ постановщика получен — снимаем ожидание (принял он или вернул). */
  async clearApproval(tenantId: string, id: string): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET approval_state='none', approval_requested_at=NULL,
              approval_requested_by=NULL, updated_at=now()
        WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id],
    );
  }

  /** Переключатель согласования — им управляет постановщик, пока задача жива. */
  async setRequiresApproval(tenantId: string, id: string, value: boolean): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET requires_approval=$3, updated_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, value],
    );
  }

  /** Снимок для отмены решения (#4890, п. 6). */
  async decisionSnapshot(tenantId: string, id: string): Promise<DecisionSnapshot | null> {
    return this.db.one<DecisionSnapshot>(
      `SELECT column_id::text, position, status, closed_at, approval_state, approval_requested_at, approval_requested_by::text,
              submitted_at, first_submitted_at, returned_at, fix_deadline_at
         FROM tasks WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
  }

  /**
   * Вернуть отметки как были. Два запроса: первый меняет этап (closed_at, приёмка) — на
   * нём срабатывает триггер ответственности и ставит «сдал / вернули» на сейчас; второй
   * возвращает сами отметки (их колонки триггер не слушает).
   */
  async restoreDecisionMarks(tenantId: string, id: string, s: DecisionSnapshot): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET closed_at = $3::timestamptz, approval_state = COALESCE($4, 'none'),
              approval_requested_at = $5::timestamptz, approval_requested_by = $6::bigint, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, s.closed_at, s.approval_state, s.approval_requested_at, s.approval_requested_by],
    );
    await this.db.query(
      `UPDATE tasks SET submitted_at = $3::timestamptz, first_submitted_at = $4::timestamptz,
              returned_at = $5::timestamptz, fix_deadline_at = $6::timestamptz
        WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id, s.submitted_at, s.first_submitted_at, s.returned_at, s.fix_deadline_at],
    );
  }

  async reopenTask(tenantId: string, id: string): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET closed_at = NULL, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, id],
    );
  }

  async setBlocked(tenantId: string, id: string, blocked: boolean): Promise<TaskRow | null> {
    return this.db.one<TaskRow>(
      `UPDATE tasks SET is_blocked = $3, updated_at = now()
        WHERE tenant_id = $1 AND id = $2 RETURNING *`,
      [tenantId, id, blocked],
    );
  }

  /** Перенос задачи: новая колонка + позиция, с пересортировкой соседей. */
  /**
   * Перенос задачи в ДРУГОЙ проект.
   *
   * Одной транзакцией, потому что рвётся сразу три вещи: порядок в старой колонке,
   * порядок в новой и сам проект. Задача уезжает в конец целевой колонки — вставлять
   * чужую задачу в середину чужой доски нельзя, там свой порядок работ.
   *
   * Что ОСТАЁТСЯ при переносе: переписка, вложения, чек-лист, учтённое время,
   * участники и метки (метки в организации общие). Это и есть смысл переноса —
   * исправить ошибку адресации, ничего не потеряв.
   */
  async moveToProject(
    tenantId: string, id: string, projectId: string, columnId: string, columnName: string,
  ): Promise<TaskRow> {
    return this.db.withTransaction(async (client) => {
      const cur = await client.query<TaskRow>(
        `SELECT * FROM tasks WHERE tenant_id = $1 AND id = $2 FOR UPDATE`, [tenantId, id],
      );
      const task = cur.rows[0];
      // старую колонку сжимаем: после ухода задачи в ней не должно остаться дырки
      await client.query(
        `UPDATE tasks SET position = position - 1
          WHERE tenant_id = $1 AND column_id = $2 AND position > $3`,
        [tenantId, task.column_id, task.position],
      );
      const tail = await client.query<{ n: string }>(
        `SELECT COALESCE(MAX(position) + 1, 0) AS n FROM tasks WHERE tenant_id=$1 AND column_id=$2`,
        [tenantId, columnId],
      );
      const res = await client.query<TaskRow>(
        `UPDATE tasks SET project_id = $3, column_id = $4, position = $5, status = $6, updated_at = now()
          WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [tenantId, id, projectId, columnId, Number(tail.rows[0]?.n ?? 0), columnName],
      );
      return res.rows[0];
    });
  }

  async move(
    tenantId: string,
    id: string,
    targetColumnId: string,
    targetPosition: number,
    newStatus: string,
  ): Promise<TaskRow> {
    return this.db.withTransaction(async (client) => {
      const cur = await client.query<TaskRow>(
        `SELECT * FROM tasks WHERE tenant_id = $1 AND id = $2 FOR UPDATE`,
        [tenantId, id],
      );
      const task = cur.rows[0];
      const fromCol = task.column_id;
      const fromPos = task.position;

      // вынуть из старой колонки: сдвинуть вниз тех, кто был после
      await client.query(
        `UPDATE tasks SET position = position - 1
          WHERE tenant_id = $1 AND column_id = $2 AND position > $3`,
        [tenantId, fromCol, fromPos],
      );
      // освободить место в целевой колонке
      await client.query(
        `UPDATE tasks SET position = position + 1
          WHERE tenant_id = $1 AND column_id = $2 AND position >= $3`,
        [tenantId, targetColumnId, targetPosition],
      );
      const res = await client.query<TaskRow>(
        `UPDATE tasks
            SET column_id = $3, position = $4, status = $5, updated_at = now()
          WHERE tenant_id = $1 AND id = $2 RETURNING *`,
        [tenantId, id, targetColumnId, targetPosition, newStatus],
      );
      return res.rows[0];
    });
  }

  /**
   * Факты для приёмки работы — одним запросом.
   *
   * Комментарии считаем только авторства исполнителя: вопрос постановщика в карточке
   * отчётом о работе не является, а иначе гейт «есть комментарий» проходил бы сам собой.
   */
  async handoffFacts(tenantId: string, taskId: string, assigneeId: string): Promise<GateFacts> {
    const row = await this.db.one<{ cl_total: string; cl_done: string; own_comments: string; attachments: string; images: string }>(
      `SELECT (SELECT COUNT(*) FROM task_attachments a JOIN files f ON f.id = a.file_id
                WHERE a.tenant_id=$1 AND a.task_id=$2 AND f.content_type LIKE 'image/%')
            + (SELECT COUNT(*) FROM task_comment_files cf JOIN task_comments c ON c.id = cf.comment_id JOIN files f ON f.id = cf.file_id
                WHERE c.tenant_id=$1 AND c.task_id=$2 AND f.content_type LIKE 'image/%') AS images,
              (SELECT COUNT(*) FROM task_checklist_items ci WHERE ci.tenant_id=$1 AND ci.task_id=$2) AS cl_total,
              (SELECT COUNT(*) FROM task_checklist_items ci WHERE ci.tenant_id=$1 AND ci.task_id=$2 AND ci.is_done) AS cl_done,
              (SELECT COUNT(*) FROM task_comments c WHERE c.tenant_id=$1 AND c.task_id=$2 AND c.author_id=$3) AS own_comments,
              (SELECT COUNT(*) FROM task_attachments a WHERE a.tenant_id=$1 AND a.task_id=$2) AS attachments`,
      [tenantId, taskId, assigneeId],
    );
    return {
      checklistTotal: Number(row?.cl_total ?? 0),
      checklistDone: Number(row?.cl_done ?? 0),
      ownComments: Number(row?.own_comments ?? 0),
      attachments: Number(row?.attachments ?? 0),
      images: Number(row?.images ?? 0),
    };
  }

  /** Условия приёмки компании. Строки нет быть не может — колонки живут в tenants. */
  async gateSettings(tenantId: string): Promise<GateRequirements & { autoCheck: boolean }> {
    const row = await this.db.one<{ c: boolean; m: boolean; a: boolean; ac: boolean }>(
      `SELECT gate_require_checklist AS c, gate_require_comment AS m, gate_require_attachment AS a, auto_check AS ac
         FROM tenants WHERE id = $1`,
      [tenantId],
    );
    return { checklist: row?.c !== false, comment: row?.m !== false, attachment: row?.a !== false, autoCheck: row?.ac !== false };
  }

  async saveGateSettings(tenantId: string, req: GateRequirements & { autoCheck?: boolean }): Promise<GateRequirements & { autoCheck: boolean }> {
    await this.db.query(
      `UPDATE tenants SET gate_require_checklist=$2, gate_require_comment=$3, gate_require_attachment=$4, auto_check=COALESCE($5, auto_check)
        WHERE id=$1`,
      [tenantId, req.checklist, req.comment, req.attachment, req.autoCheck ?? null],
    );
    return this.gateSettings(tenantId);
  }

  /**
   * Реестр: задачи по ВСЕМ проектам с отбором и постраничностью.
   *
   * Условия собирает task-registry (там же и тесты) — здесь только запрос. Три вещи
   * стоит объяснить:
   *
   * 1. `COUNT(*) OVER ()` — общее число строк тем же запросом. Отдельный SELECT COUNT
   *    по тем же условиям пришлось бы держать в согласии с этим, и он разъедется на
   *    первой правке фильтров.
   * 2. `is_mine` и `overdue` считаются в SELECT не только для удобства клиента:
   *    Postgres требует, чтобы КАЖДЫЙ переданный параметр где-то использовался, иначе
   *    падает с «could not determine data type of parameter». В срезе «Все» и без
   *    фильтра по сроку $2 и $3 в условиях не встречаются — и запрос ронялся бы.
   * 3. Порядок сортировки подставляется строкой, но приходит из белого списка
   *    task-registry: пользовательский текст сюда не попадает.
   */
  registry(tenantId: string, userId: string, filters: RegistryFilters) {
    const q = buildRegistry(tenantId, userId, filters);
    return this.db.many<TaskRow & {
      project_name: string; column_name: string;
      assignee_name: string | null; manager_name: string | null;
      is_mine: boolean; overdue: boolean; total: string;
    }>(
      `SELECT t.*, p.name AS project_name, bc.name AS column_name,
              ua.full_name AS assignee_name, um.full_name AS manager_name,
              (t.assignee_id = $2) AS is_mine,
              (t.closed_at IS NULL AND t.deadline_at IS NOT NULL
               AND t.deadline_at < $3::timestamptz - interval '1 day' AND ${stageSql('t')} = 'work') AS overdue,
              ${stageSql('t')} AS stage,
              COUNT(*) OVER () AS total
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
         JOIN board_columns bc ON bc.id = t.column_id
         LEFT JOIN users ua ON ua.id = t.assignee_id
         LEFT JOIN users um ON um.id = t.created_by
        WHERE ${q.where}
        ORDER BY ${q.orderBy}
        LIMIT ${q.limit} OFFSET ${q.offset}`,
      q.params,
    );
  }

  /** Кто ещё может быть исполнителем — для выпадающего фильтра реестра. */
  registryAssignees(tenantId: string): Promise<{ id: string; full_name: string }[]> {
    return this.db.many(
      `SELECT DISTINCT u.id, u.full_name
         FROM tasks t
         JOIN users u ON u.id = t.assignee_id
         JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND p.status <> 'archived'
        ORDER BY u.full_name`,
      [tenantId],
    );
  }
}
