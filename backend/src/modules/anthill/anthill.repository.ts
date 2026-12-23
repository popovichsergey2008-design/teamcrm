import { meetingVisibleSql, hubItemVisibleSql, projectVisibleSql, ProjectViewer, viewerParams } from '../../common/access/project-visibility';
import { maskBodies } from '../../common/secrets';
import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { activeOverdueSql } from '../tasks/responsibility';

export interface SessionRow {
  id: string; tenant_id: string; user_id: string; title: string | null;
  context_entity_type: string | null; context_entity_id: string | null;
  created_at: Date; updated_at: Date;
}
export interface MessageRow {
  id: string; session_id: string; role: string; content: string;
  citations: unknown[] | null; tools: unknown[] | null; action_id: string | null; created_at: Date;
  /** #4893, п. 4: кнопки следующего шага под ответом. */
  buttons?: unknown[] | null;
  /** #5127: след ответа — промпты, план, инструменты, время («Как бот думал»). */
  trace?: unknown | null;
}
export interface ActionRow {
  id: string; tenant_id: string; session_id: string | null; user_id: string; tool: string;
  input_json: Record<string, unknown>; output_json: Record<string, unknown> | null;
  requires_approval: boolean; approved_at: Date | null; status: string; error: string | null; created_at: Date;
  run_id: string | null; step_no: number | null; risk_level: string | null; auto: boolean;
}

/** Напоминание бота (ТЗ-18, этап 4, миграция 0155). */
export interface ReminderRow {
  id: string; tenant_id: string; user_id: string; text: string; due_at: Date;
  repeat: Record<string, unknown> | null; status: string; sent_count: number; last_sent_at: Date | null;
  action_id: string | null; session_id: string | null; created_at: Date;
}

/** Прогон из нескольких шагов (ТЗ-18, этап 1). */
export interface RunRow {
  id: string; tenant_id: string; user_id: string; session_id: string | null; intent: string;
  status: string; risk_level: string; steps: number; error: string | null; started_at: Date; completed_at: Date | null;
}

export interface MemoryRow {
  id: string; tenant_id: string; user_id: string; type: string; title: string; content: string;
  source: string; session_id: string | null; created_at: Date; updated_at: Date;
}
export interface ScheduleRow {
  id: string; tenant_id: string; user_id: string; title: string; instruction: string;
  schedule: { kind: string; time: string; weekday?: number; day?: number };
  status: string; next_run_at: Date; last_run_at: Date | null; last_result: string | null;
  last_error: string | null; runs: number; session_id: string | null; created_at: Date;
}

export interface SkillRow {
  id: string; tenant_id: string; owner_id: string | null; name: string; description: string;
  when_to_use: string; steps: string[]; inputs: string[]; output: string;
  visibility: string; status: string; version: number; uses: number;
  created_at: Date; updated_at: Date;
}

/** Источник в ответе — то, что можно открыть одним нажатием. */
export interface Source {
  /** `web` — страница из интернета: её видно в ответе отдельной пометкой (разд. 26). */
  kind: 'task' | 'message' | 'meeting' | 'project' | 'chat' | 'web' | 'client';
  id: string; title: string; url: string;
}

/**
 * Хранилище агента: сессии, сообщения, действия, оценки.
 *
 * Сессия — личная: чужую не открыть даже по номеру. Все выборки — по tenant и по
 * человеку сразу: это дешевле, чем помнить о проверке в каждом методе сервиса.
 */
@Injectable()
export class AnthillRepository {
  constructor(private readonly db: DbService) {}

  /**
   * #5282: отчёт о работе исполнителя. Сделано — переход в «готово» в периоде (журнал статусов,
   * нет записи — дата закрытия); открытые — все незакрытые задачи со сроком и этапом. Только
   * проекты, видимые спрашивающему (закрытые доски не утекают через бота).
   */
  async workReport(tenantId: string, viewer: ProjectViewer, assigneeId: string, projectId: string | null, from: Date, to: Date) {
    const [u, all, client] = viewerParams(viewer);
    const vis = projectVisibleSql('t.project_id', { user: '$6', all: '$7', client: '$8' });
    const done = await this.db.many<{ id: string; title: string; project_id: string; project_name: string; done_at: Date }>(
      `SELECT * FROM (
         SELECT t.id::text, t.title, t.project_id::text, p.name AS project_name,
                COALESCE((SELECT max(s.changed_at) FROM task_status_transitions s WHERE s.task_id = t.id AND s.to_stage = 'done'), t.closed_at) AS done_at
           FROM tasks t JOIN projects p ON p.id = t.project_id JOIN board_columns c ON c.id = t.column_id
          WHERE t.tenant_id = $1 AND t.assignee_id = $2 AND t.deleted_at IS NULL AND ($5::bigint IS NULL OR t.project_id = $5)
            AND (t.closed_at IS NOT NULL OR c.stage_type = 'done') AND ${vis}) x
        WHERE x.done_at >= $3 AND x.done_at < $4 ORDER BY x.done_at`,
      [tenantId, assigneeId, from.toISOString(), to.toISOString(), projectId, u, all, client]);
    const open = await this.db.many<{ id: string; title: string; project_id: string; project_name: string; deadline_at: Date | null; stage: string }>(
      `SELECT t.id::text, t.title, t.project_id::text, p.name AS project_name, COALESCE(t.fix_deadline_at, t.deadline_at) AS deadline_at, c.stage_type AS stage
         FROM tasks t JOIN projects p ON p.id = t.project_id JOIN board_columns c ON c.id = t.column_id
        WHERE t.tenant_id = $1 AND t.assignee_id = $2 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND c.stage_type <> 'done'
          AND p.status <> 'archived' AND ($3::bigint IS NULL OR t.project_id = $3) AND ${projectVisibleSql('t.project_id', { user: '$4', all: '$5', client: '$6' })}
        ORDER BY COALESCE(t.fix_deadline_at, t.deadline_at) NULLS LAST, t.id`,
      [tenantId, assigneeId, projectId, u, all, client]);
    return { done, open };
  }

  // ── сессии ──
  createSession(tenantId: string, userId: string, ctx?: { type: string; id: string } | null): Promise<SessionRow> {
    return this.db.one<SessionRow>(
      `INSERT INTO ai_sessions (tenant_id, user_id, context_entity_type, context_entity_id)
       VALUES ($1,$2,$3,$4) RETURNING *`,
      [tenantId, userId, ctx?.type ?? null, ctx?.id ?? null],
    ) as Promise<SessionRow>;
  }

  session(tenantId: string, userId: string, id: string): Promise<SessionRow | null> {
    return this.db.one<SessionRow>(
      `SELECT * FROM ai_sessions WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id],
    );
  }

  /** История: свежие первыми, у каждой — первый вопрос как подпись, если названия нет. */
  sessions(tenantId: string, userId: string, limit = 50) {
    return this.db.many<SessionRow & { first_question: string | null; messages: string }>(
      `SELECT s.*,
              (SELECT m.content FROM ai_messages m WHERE m.session_id = s.id AND m.role='user' ORDER BY m.id LIMIT 1) AS first_question,
              (SELECT COUNT(*) FROM ai_messages m WHERE m.session_id = s.id) AS messages
         FROM ai_sessions s
        WHERE s.tenant_id=$1 AND s.user_id=$2
          -- #5035: пустой разговор (0 сообщений) в истории не показываем
          AND EXISTS (SELECT 1 FROM ai_messages m WHERE m.session_id = s.id)
        ORDER BY s.updated_at DESC LIMIT $3`,
      [tenantId, userId, limit],
    );
  }

  async setTitle(id: string, title: string): Promise<void> {
    await this.db.query(`UPDATE ai_sessions SET title=$2, updated_at=now() WHERE id=$1`, [id, title.slice(0, 255)]);
  }

  async touch(id: string): Promise<void> {
    await this.db.query(`UPDATE ai_sessions SET updated_at=now() WHERE id=$1`, [id]);
  }

  async deleteSession(tenantId: string, userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM ai_sessions WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id]);
    return (r.rowCount ?? 0) > 0;
  }

  // ── сообщения ──
  messages(sessionId: string, limit = 200): Promise<MessageRow[]> {
    return this.db.many<MessageRow>(
      `SELECT id, session_id, role, content, citations, tools, action_id, created_at, buttons, trace
         FROM ai_messages WHERE session_id=$1 ORDER BY id DESC LIMIT $2`,
      [sessionId, limit],
    ).then((rows) => rows.reverse());
  }

  addMessage(i: {
    tenantId: string; sessionId: string; role: 'user' | 'assistant'; content: string;
    citations?: Source[] | null; tools?: unknown[] | null; actionId?: string | null; model?: string | null;
    trace?: unknown | null;
  }): Promise<MessageRow> {
    return this.db.one<MessageRow>(
      `INSERT INTO ai_messages (tenant_id, session_id, role, content, citations, tools, action_id, model, trace)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7,$8,$9::jsonb) RETURNING id, session_id, role, content, citations, tools, action_id, created_at, trace`,
      [i.tenantId, i.sessionId, i.role, i.content, i.citations ? JSON.stringify(i.citations) : null,
        i.tools ? JSON.stringify(i.tools) : null, i.actionId ?? null, i.model ?? null, i.trace ? JSON.stringify(i.trace) : null],
    ) as Promise<MessageRow>;
  }

  /**
   * #4893, п. 9: сообщения за день в чатах, где есть человек (кроме его собственных), —
   * кандидаты в отчёты; и участники групп-отчётов — чтобы назвать, кто не прислал.
   * chat — часть названия чата или отдела: тогда только он.
   */
  async reportMessages(tenantId: string, userId: string, from: Date, to: Date, chat: string | null) {
    const rows = await this.db.many<{ author_id: string; author: string; body: string; chat_title: string | null; created_at: Date }>(
      `SELECT m.author_id::text, u.full_name AS author, m.body, c.title AS chat_title, m.created_at
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
         JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $2
         JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND m.author_id <> $2 AND m.created_at >= $3 AND m.created_at < $4
          AND m.deleted_at IS NULL AND length(m.body) > 15
          AND ($5::text IS NULL OR c.title ILIKE '%' || $5 || '%')
        ORDER BY m.created_at LIMIT 800`,
      [tenantId, userId, from, to, chat]).then(maskBodies);
    const members = await this.db.many<{ id: string; name: string }>(
      `SELECT DISTINCT u.id::text, u.full_name AS name
         FROM chats c JOIN chat_members cm ON cm.chat_id = c.id JOIN users u ON u.id = cm.user_id
         JOIN chat_members me ON me.chat_id = c.id AND me.user_id = $2
        WHERE c.tenant_id = $1 AND c.kind <> 'dm' AND u.is_active AND u.id <> $2
          AND (CASE WHEN $3::text IS NULL THEN c.title ILIKE '%отч_т%' ELSE c.title ILIKE '%' || $3 || '%' END)`,
      [tenantId, userId, chat]);
    return { rows, members };
  }

  async setMessageButtons(messageId: string, buttons: unknown[]): Promise<void> {
    await this.db.query(`UPDATE ai_messages SET buttons=$2::jsonb WHERE id=$1`, [messageId, JSON.stringify(buttons)]);
  }

  /** Сообщение бота для выгрузки — только из своего разговора. */
  ownMessage(tenantId: string, userId: string, messageId: string) {
    return this.db.one<{ content: string; created_at: Date }>(
      `SELECT m.content, m.created_at FROM ai_messages m JOIN ai_sessions s ON s.id = m.session_id
        WHERE m.id = $3 AND m.role = 'assistant' AND s.tenant_id = $1 AND s.user_id = $2`,
      [tenantId, userId, messageId],
    );
  }

  async setMessageAction(messageId: string, actionId: string): Promise<void> {
    await this.db.query(`UPDATE ai_messages SET action_id=$2 WHERE id=$1`, [messageId, actionId]);
  }

  // ── действия ──
  createAction(i: {
    tenantId: string; sessionId: string | null; userId: string; tool: string; input: Record<string, unknown>;
    runId?: string | null; stepNo?: number | null; risk?: string | null; auto?: boolean;
  }): Promise<ActionRow> {
    return this.db.one<ActionRow>(
      `INSERT INTO ai_tool_actions (tenant_id, session_id, user_id, tool, input_json, run_id, step_no, risk_level, auto, requires_approval)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8,$9,$10) RETURNING *`,
      [i.tenantId, i.sessionId, i.userId, i.tool, JSON.stringify(i.input), i.runId ?? null, i.stepNo ?? null,
        i.risk ?? null, i.auto === true, i.auto !== true],
    ) as Promise<ActionRow>;
  }

  /**
   * Занять действие на выполнение.
   *
   * Проверка «ещё pending» и смена статуса — одним запросом: двойное нажатие
   * «Создать» (или «Создать» и «Выполнить всё» одновременно) иначе выполняло бы
   * одно действие дважды — две задачи, два сообщения.
   */
  claimAction(id: string): Promise<ActionRow | null> {
    return this.db.one<ActionRow>(
      `UPDATE ai_tool_actions SET status='running' WHERE id=$1 AND status='pending' RETURNING *`, [id],
    );
  }

  // ── напоминания ──
  createReminder(i: { tenantId: string; userId: string; text: string; dueAt: Date; repeat: Record<string, unknown> | null; sessionId?: string | null }): Promise<ReminderRow> {
    return this.db.one<ReminderRow>(
      `INSERT INTO ai_reminders (tenant_id, user_id, text, due_at, repeat, session_id) VALUES ($1,$2,$3,$4,$5::jsonb,$6) RETURNING *`,
      [i.tenantId, i.userId, i.text.slice(0, 1000), i.dueAt.toISOString(), i.repeat ? JSON.stringify(i.repeat) : null, i.sessionId ?? null],
    ) as Promise<ReminderRow>;
  }

  reminders(tenantId: string, userId: string): Promise<ReminderRow[]> {
    return this.db.many<ReminderRow>(
      `SELECT * FROM ai_reminders WHERE tenant_id=$1 AND user_id=$2 AND status='active' ORDER BY due_at LIMIT 200`, [tenantId, userId],
    );
  }

  async cancelReminder(tenantId: string, userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(
      `UPDATE ai_reminders SET status='cancelled' WHERE tenant_id=$1 AND user_id=$2 AND id=$3 AND status='active'`, [tenantId, userId, id],
    );
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Созревшие напоминания — забираем их за один проход: разовое сразу закрывается,
   * повторяющееся переезжает на следующий срок в том же запросе. Так два процесса
   * (синий и зелёный при выкладке) не пришлют одно напоминание дважды.
   * Следующий срок считает TS (пояс человека), поэтому здесь его только помечаем.
   */
  claimDueReminders(limit = 50): Promise<(ReminderRow & { timezone: string | null })[]> {
    return this.db.many<ReminderRow & { timezone: string | null }>(
      `WITH due AS (
         SELECT id FROM ai_reminders
          WHERE status='active' AND due_at <= now()
          ORDER BY due_at LIMIT $1
          FOR UPDATE SKIP LOCKED
       )
       UPDATE ai_reminders r
          SET status = CASE WHEN r.repeat IS NULL THEN 'done' ELSE 'active' END,
              -- повторяющемуся — временно отодвигаем на сутки, точный срок поставит rescheduleReminder
              due_at = CASE WHEN r.repeat IS NULL THEN r.due_at ELSE now() + interval '1 day' END,
              sent_count = r.sent_count + 1, last_sent_at = now()
         FROM due
        WHERE r.id = due.id
        RETURNING r.*, (SELECT u.timezone FROM users u WHERE u.id = r.user_id) AS timezone`,
      [limit],
    );
  }

  async rescheduleReminder(id: string, dueAt: Date): Promise<void> {
    await this.db.query(`UPDATE ai_reminders SET due_at=$2 WHERE id=$1 AND status='active'`, [id, dueAt.toISOString()]);
  }

  // ── прогоны ──
  createRun(i: { tenantId: string; userId: string; sessionId: string | null; intent: string; steps: number; risk: string }): Promise<RunRow> {
    return this.db.one<RunRow>(
      `INSERT INTO ai_runs (tenant_id, user_id, session_id, intent, steps, risk_level) VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [i.tenantId, i.userId, i.sessionId, i.intent.slice(0, 4000), i.steps, i.risk],
    ) as Promise<RunRow>;
  }

  run(tenantId: string, userId: string, id: string): Promise<RunRow | null> {
    return this.db.one<RunRow>(`SELECT * FROM ai_runs WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id]);
  }

  runActions(runId: string): Promise<ActionRow[]> {
    return this.db.many<ActionRow>(`SELECT * FROM ai_tool_actions WHERE run_id=$1 ORDER BY step_no, id`, [runId]);
  }

  async setRunStatus(id: string, status: string, error?: string | null): Promise<void> {
    const final = ['completed', 'failed', 'cancelled'].includes(status);
    await this.db.query(
      `UPDATE ai_runs SET status=$2, error=$3, completed_at = CASE WHEN $4::boolean THEN now() ELSE NULL END WHERE id=$1`,
      [id, status, error ?? null, final],
    );
  }

  /** Задача создана ботом — помечаем, как это уже делает разбор переписки (0137). */
  async markTaskByAi(tenantId: string, taskId: string): Promise<void> {
    await this.db.query(`UPDATE tasks SET created_by_ai=true WHERE tenant_id=$1 AND id=$2`, [tenantId, taskId]);
    // ТЗ 10.11: задача от ИИ — повод спросить оценку после десятой (nps_state)
    await this.db.query(
      `INSERT INTO nps_state (tenant_id, user_id, ai_tasks)
       SELECT tenant_id, created_by, 1 FROM tasks WHERE tenant_id=$1 AND id=$2 AND created_by IS NOT NULL
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET ai_tasks = nps_state.ai_tasks + 1`, [tenantId, taskId],
    ).catch(() => undefined);
  }

  /**
   * #5118 п. 4: что AI-агент сделал за 7 дней — из тех же журналов, что строка пользы под
   * «AI-агентом» (ai_actions) и история подсказок секретаря (assistant_proposals).
   */
  async agentWeek(tenantId: string, userId: string) {
    const r = await this.db.one<{ tasks: number; meeting_tasks: number; protocols: number; offered: number; done: number; dismissed: number }>(
      `SELECT
         (SELECT count(DISTINCT a.subject_id)::int FROM ai_actions a
           WHERE a.tenant_id = $1 AND a.user_id = $2 AND a.kind = 'nl_task' AND a.subject_type = 'task' AND a.created_at > now() - interval '7 days') AS tasks,
         (SELECT count(DISTINCT a.subject_id)::int FROM ai_actions a
           WHERE a.tenant_id = $1 AND a.user_id = $2 AND a.kind = 'meeting_task' AND a.created_at > now() - interval '7 days') AS meeting_tasks,
         (SELECT count(DISTINCT a.subject_id)::int FROM ai_actions a
           WHERE a.tenant_id = $1 AND a.user_id = $2 AND a.kind = 'meeting_summary' AND a.created_at > now() - interval '7 days') AS protocols,
         (SELECT count(*)::int FROM assistant_proposals p WHERE p.tenant_id = $1 AND p.user_id = $2 AND p.created_at > now() - interval '7 days') AS offered,
         (SELECT count(*)::int FROM assistant_proposals p WHERE p.tenant_id = $1 AND p.user_id = $2 AND p.status = 'executed' AND p.resolved_at > now() - interval '7 days') AS done,
         (SELECT count(*)::int FROM assistant_proposals p WHERE p.tenant_id = $1 AND p.user_id = $2 AND p.status = 'dismissed' AND p.resolved_at > now() - interval '7 days') AS dismissed`,
      [tenantId, userId]);
    const last = await this.db.many<{ title: string; resolved_action: string | null; resolved_at: Date }>(
      `SELECT title, resolved_action, resolved_at FROM assistant_proposals
        WHERE tenant_id = $1 AND user_id = $2 AND status = 'executed' AND resolved_at > now() - interval '7 days'
        ORDER BY resolved_at DESC LIMIT 5`, [tenantId, userId]);
    return {
      tasks: r?.tasks ?? 0, meetingTasks: r?.meeting_tasks ?? 0, protocols: r?.protocols ?? 0,
      offered: r?.offered ?? 0, done: r?.done ?? 0, dismissed: r?.dismissed ?? 0,
      last: last.map((x) => ({ title: x.title, action: x.resolved_action, at: x.resolved_at })),
    };
  }

  /**
   * #5117 п. 4: карточка подтверждения, на которую не ответили за 3 дня, уходит в историю
   * со статусом «не подтверждено» — а не висит в «Автопилотах» с прошедшим сроком.
   */
  async expireStale(tenantId: string, userId: string): Promise<void> {
    await this.db.query(
      `UPDATE ai_tool_actions SET status = 'expired', error = 'не подтверждено за 3 дня'
        WHERE tenant_id = $1 AND user_id = $2 AND status = 'pending' AND created_at < now() - interval '3 days'`,
      [tenantId, userId],
    );
  }

  action(tenantId: string, userId: string, id: string): Promise<ActionRow | null> {
    return this.db.one<ActionRow>(`SELECT * FROM ai_tool_actions WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id]);
  }

  /** Правка карточки до подтверждения: меняются и параметры, и текст предложения. */
  async updateActionInput(id: string, input: Record<string, unknown>): Promise<void> {
    // edited — для доли «правили перед подтверждением» (ТЗ-18, §22)
    await this.db.query(`UPDATE ai_tool_actions SET input_json=$2::jsonb, edited=true WHERE id=$1 AND status='pending'`, [id, JSON.stringify(input)]);
  }

  async setActionMessageText(actionId: string, text: string): Promise<void> {
    await this.db.query(`UPDATE ai_messages SET content=$2 WHERE action_id=$1`, [actionId, text]);
  }

  /**
   * Время подтверждения считаем в TS, а не в CASE по $2.
   *
   * Postgres выводит тип параметра один раз на весь запрос: один и тот же $2 как
   * значение колонки и как операнд сравнения роняет ВЕСЬ запрос («inconsistent
   * types deduced for parameter»), а не только эту ветку.
   */
  async finishAction(id: string, status: 'done' | 'rejected' | 'failed' | 'undone' | 'pending', output?: Record<string, unknown> | null, error?: string | null): Promise<void> {
    await this.db.query(
      `UPDATE ai_tool_actions SET status=$2, output_json=COALESCE($3::jsonb, output_json), error=$4,
              approved_at = COALESCE($5::timestamptz, approved_at)
        WHERE id=$1`,
      [id, status, output ? JSON.stringify(output) : null, error ?? null, status === 'done' ? new Date().toISOString() : null],
    );
  }

  /** Журнал действий человека — вкладка «История» и админский обзор. */
  /** #5061: имена исполнителей и проектов — показать, какую задачу подтверждает человек. */
  async names(tenantId: string, userIds: string[], projectIds: string[]): Promise<{ users: Map<string, string>; projects: Map<string, string> }> {
    const ids = (xs: string[]) => [...new Set(xs.filter((x) => /^\d+$/.test(x)))];
    const [u, p] = await Promise.all([
      ids(userIds).length ? this.db.many<{ id: string; full_name: string }>(`SELECT id::text, full_name FROM users WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, ids(userIds)]) : [],
      ids(projectIds).length ? this.db.many<{ id: string; name: string }>(`SELECT id::text, name FROM projects WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, ids(projectIds)]) : [],
    ]);
    return { users: new Map(u.map((r) => [r.id, r.full_name])), projects: new Map(p.map((r) => [r.id, r.name])) };
  }

  actions(tenantId: string, userId: string, limit = 100): Promise<ActionRow[]> {
    return this.db.many<ActionRow>(
      `SELECT * FROM ai_tool_actions WHERE tenant_id=$1 AND user_id=$2 ORDER BY id DESC LIMIT $3`, [tenantId, userId, limit],
    );
  }

  /**
   * Сколько вопросов человек задал за сутки. Считаем по его же репликам в
   * разговорах: это ровно то, за что платит организация, и отдельного счётчика,
   * который придётся чинить после каждого сбоя, заводить незачем.
   */
  async askedToday(tenantId: string, userId: string): Promise<number> {
    const row = await this.db.one<{ n: string }>(
      `SELECT COUNT(*)::text AS n
         FROM ai_messages m JOIN ai_sessions s ON s.id = m.session_id
        WHERE m.tenant_id=$1 AND s.user_id=$2 AND m.role='user' AND m.created_at > now() - interval '1 day'
          -- #5118 п. 1: переходы и команды без модели лимит не тратят
          AND COALESCE(m.model, '') <> 'rules'`,
      [tenantId, userId],
    );
    return Number(row?.n ?? 0);
  }

  /**
   * Глубокие разборы за сутки — по организации, а не по человеку: журнал расхода
   * модели людей не различает, а платит за них всё равно организация.
   */
  async deepToday(tenantId: string): Promise<number> {
    const row = await this.db.one<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM ai_usage
        WHERE tenant_id=$1 AND feature='anthill_deep' AND created_at > now() - interval '1 day'`,
      [tenantId],
    );
    return Number(row?.n ?? 0);
  }

  // ── память (ТЗ-6, разд. 20–21, 57) ──

  /**
   * Запомнить факт. Повтор той же мысли обновляет строку, а не плодит вторую:
   * иначе через месяц в памяти лежит пятнадцать вариантов «работаю по Новосибирску».
   */
  rememberFact(i: { tenantId: string; userId: string; type: string; title: string; content: string; source: string; sessionId?: string | null }): Promise<MemoryRow> {
    return this.db.one<MemoryRow>(
      `INSERT INTO ai_memories (tenant_id, user_id, type, title, content, source, session_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, user_id, type, lower(title))
       DO UPDATE SET content = EXCLUDED.content, source = EXCLUDED.source, updated_at = now()
       RETURNING *`,
      [i.tenantId, i.userId, i.type, i.title, i.content, i.source, i.sessionId ?? null],
    ) as Promise<MemoryRow>;
  }

  memories(tenantId: string, userId: string, limit = 100): Promise<MemoryRow[]> {
    return this.db.many<MemoryRow>(
      `SELECT * FROM ai_memories WHERE tenant_id=$1 AND user_id=$2 ORDER BY updated_at DESC LIMIT $3`,
      [tenantId, userId, limit],
    );
  }

  updateMemory(tenantId: string, userId: string, id: string, title: string, content: string): Promise<MemoryRow | null> {
    return this.db.one<MemoryRow>(
      `UPDATE ai_memories SET title=$4, content=$5, source='manual', updated_at=now()
        WHERE tenant_id=$1 AND user_id=$2 AND id=$3 RETURNING *`,
      [tenantId, userId, id, title, content],
    );
  }

  async forget(tenantId: string, userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM ai_memories WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id]);
    return (r.rowCount ?? 0) > 0;
  }

  // ── регулярные задачи (разд. 15, 58) ──

  createSchedule(i: {
    tenantId: string; userId: string; title: string; instruction: string;
    schedule: Record<string, unknown>; nextRunAt: Date; sessionId?: string | null;
  }): Promise<ScheduleRow> {
    return this.db.one<ScheduleRow>(
      `INSERT INTO ai_scheduled_tasks (tenant_id, user_id, title, instruction, schedule, next_run_at, session_id)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING *`,
      [i.tenantId, i.userId, i.title, i.instruction, JSON.stringify(i.schedule), i.nextRunAt.toISOString(), i.sessionId ?? null],
    ) as Promise<ScheduleRow>;
  }

  schedules(tenantId: string, userId: string): Promise<ScheduleRow[]> {
    return this.db.many<ScheduleRow>(
      `SELECT * FROM ai_scheduled_tasks WHERE tenant_id=$1 AND user_id=$2 ORDER BY status, next_run_at`,
      [tenantId, userId],
    );
  }

  schedule(tenantId: string, userId: string, id: string): Promise<ScheduleRow | null> {
    return this.db.one<ScheduleRow>(
      `SELECT * FROM ai_scheduled_tasks WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id],
    );
  }

  updateSchedule(tenantId: string, userId: string, id: string, p: {
    title?: string | null; instruction?: string | null; schedule?: Record<string, unknown> | null;
    status?: string | null; nextRunAt?: Date | null;
  }): Promise<ScheduleRow | null> {
    return this.db.one<ScheduleRow>(
      `UPDATE ai_scheduled_tasks
          SET title       = COALESCE($4, title),
              instruction = COALESCE($5, instruction),
              schedule    = COALESCE($6::jsonb, schedule),
              status      = COALESCE($7, status),
              next_run_at = COALESCE($8::timestamptz, next_run_at)
        WHERE tenant_id=$1 AND user_id=$2 AND id=$3 RETURNING *`,
      [tenantId, userId, id, p.title ?? null, p.instruction ?? null,
        p.schedule ? JSON.stringify(p.schedule) : null, p.status ?? null, p.nextRunAt ? p.nextRunAt.toISOString() : null],
    );
  }

  /** Нитка разговора задачи: заводится при первом запуске и живёт дальше. */
  async attachSession(id: string, sessionId: string): Promise<void> {
    await this.db.query(`UPDATE ai_scheduled_tasks SET session_id=$2 WHERE id=$1`, [id, sessionId]);
  }

  async deleteSchedule(tenantId: string, userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM ai_scheduled_tasks WHERE tenant_id=$1 AND user_id=$2 AND id=$3`, [tenantId, userId, id]);
    return (r.rowCount ?? 0) > 0;
  }

  /**
   * Забрать созревшие задачи СЕБЕ.
   *
   * Не просто «выбрать»: во время сине-зелёной выкладки минуту работают оба цвета,
   * и одинаковый SELECT в обоих отдал бы одну задачу дважды — человек получил бы
   * два одинаковых отчёта. Поэтому сразу двигаем next_run_at на пять минут вперёд:
   * это аренда. Успели — finishRun поставит настоящее время следующего запуска;
   * упали на середине — задача сама вернётся через пять минут, а не потеряется.
   */
  claimDue(limit = 20): Promise<ScheduleRow[]> {
    return this.db.many<ScheduleRow>(
      `UPDATE ai_scheduled_tasks SET next_run_at = now() + interval '5 minutes'
        WHERE id IN (
          SELECT s.id FROM ai_scheduled_tasks s
            JOIN users u ON u.id = s.user_id AND u.is_active
           WHERE s.status='active' AND s.next_run_at <= now()
           ORDER BY s.next_run_at
           LIMIT $1
           FOR UPDATE SKIP LOCKED
        )
        RETURNING *`,
      [limit],
    );
  }

  /** Пояс и роль владельца задачи: с ними её и выполняем — от его имени. */
  userMeta(tenantId: string, userId: string) {
    return this.db.one<{ timezone: string | null; role: string }>(
      `SELECT u.timezone, COALESCE(r.code, 'member') AS role
         FROM users u LEFT JOIN roles r ON r.id = u.role_id
        WHERE u.tenant_id=$1 AND u.id=$2`,
      [tenantId, userId],
    );
  }

  async finishRun(id: string, nextRunAt: Date, result: string | null, error: string | null): Promise<void> {
    await this.db.query(
      `UPDATE ai_scheduled_tasks
          SET last_run_at=now(), next_run_at=$2, last_result=$3, last_error=$4, runs = runs + 1
        WHERE id=$1`,
      [id, nextRunAt.toISOString(), result, error],
    );
  }

  /** Пояс человека: расписания и «завтра в 9» считаются по его часам, а не по серверным. */
  async userTz(tenantId: string, userId: string): Promise<string | null> {
    const row = await this.db.one<{ timezone: string | null }>(
      `SELECT timezone FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, userId],
    );
    return row?.timezone ?? null;
  }

  /** Собирает ли агент память сам: выключатель живёт там же, где остальные настройки экрана. */
  async memoryAuto(tenantId: string, userId: string): Promise<boolean> {
    const row = await this.db.one<{ off: boolean }>(
      `SELECT (ui_prefs->'anthill'->>'memoryAuto') = 'false' AS off FROM users WHERE tenant_id=$1 AND id=$2`,
      [tenantId, userId],
    );
    return !row?.off;
  }

  /**
   * Снять срок с задачи.
   *
   * Общий `setEstimateDeadline` собран на COALESCE и умеет только ставить: null в
   * нём означает «не трогать». Для отката этого мало — у задачи срока могло не быть
   * вовсе, и вернуть её «как было» значит именно очистить поле.
   */
  async clearDeadline(tenantId: string, taskId: string): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET deadline_at = NULL, updated_at = now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, taskId],
    );
  }

  // ── файлы (разд. 23) ──

  /** Вложения задачи: имя, тип, размер — чтобы агент знал, что вообще можно прочитать. */
  taskFiles(tenantId: string, taskId: string) {
    return this.db.many<{ id: string; file_name: string; content_type: string; size_bytes: string; created_at: Date }>(
      `SELECT f.id, f.file_name, f.content_type, f.size_bytes, f.created_at
         FROM task_attachments a JOIN files f ON f.id = a.file_id
        WHERE a.tenant_id=$1 AND a.task_id=$2
        ORDER BY f.id DESC LIMIT 30`,
      [tenantId, taskId],
    );
  }

  /** Вложения чата — только того, который человеку доступен (та же область видимости). */
  chatFiles(tenantId: string, userId: string, chatId: string) {
    return this.db.many<{ id: string; file_name: string; content_type: string; size_bytes: string; created_at: Date; author: string | null }>(
      `SELECT f.id, f.file_name, f.content_type, f.size_bytes, f.created_at, u.full_name AS author
         FROM chat_message_files mf
         JOIN files f ON f.id = mf.file_id
         JOIN chat_messages m ON m.id = mf.message_id
         JOIN chats c ON c.id = m.chat_id
    LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id=$1 AND m.chat_id=$3 AND m.deleted_at IS NULL AND ${AnthillRepository.CHAT_SCOPE}
        ORDER BY f.id DESC LIMIT 30`,
      [tenantId, userId, chatId],
    );
  }

  fileMeta(tenantId: string, fileId: string) {
    return this.db.one<{ id: string; file_name: string; content_type: string; size_bytes: string }>(
      `SELECT id, file_name, content_type, size_bytes FROM files WHERE tenant_id=$1 AND id=$2`,
      [tenantId, fileId],
    );
  }

  // ── навыки (ТЗ-6, разд. 16–19) ──

  /**
   * Что человеку доступно: свои навыки и навыки компании.
   *
   * Чужие личные не показываем даже по номеру: навык — это ещё и описание того,
   * как человек работает, и делиться им он решает сам (поле visibility).
   */
  skills(tenantId: string, userId: string): Promise<SkillRow[]> {
    return this.db.many<SkillRow>(
      `SELECT * FROM ai_skills
        WHERE tenant_id=$1 AND status='active' AND (visibility='company' OR owner_id=$2)
        ORDER BY uses DESC, lower(name)`,
      [tenantId, userId],
    );
  }

  /**
   * Есть ли у организации хоть один навык. По этому и решаем, заводить ли
   * стартовый набор: пустой каталог не объясняет, что такое навык.
   */
  async hasSkills(tenantId: string): Promise<boolean> {
    const row = await this.db.one<{ any: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM ai_skills WHERE tenant_id=$1) AS any`, [tenantId],
    );
    return !!row?.any;
  }

  /** Общий навык компании: владельца нет — правит его только тот, кто сделает копию. */
  createCommonSkill(i: {
    tenantId: string; name: string; description: string; whenToUse: string;
    steps: string[]; inputs: string[]; output: string;
  }): Promise<SkillRow> {
    return this.db.one<SkillRow>(
      `INSERT INTO ai_skills (tenant_id, owner_id, name, description, when_to_use, steps, inputs, output, visibility)
       VALUES ($1, NULL, $2, $3, $4, $5::jsonb, $6::jsonb, $7, 'company')
       ON CONFLICT DO NOTHING RETURNING *`,
      [i.tenantId, i.name, i.description, i.whenToUse, JSON.stringify(i.steps), JSON.stringify(i.inputs), i.output],
    ) as Promise<SkillRow>;
  }

  skill(tenantId: string, userId: string, id: string): Promise<SkillRow | null> {
    return this.db.one<SkillRow>(
      `SELECT * FROM ai_skills
        WHERE tenant_id=$1 AND id=$3 AND (visibility='company' OR owner_id=$2)`,
      [tenantId, userId, id],
    );
  }

  createSkill(i: {
    tenantId: string; ownerId: string; name: string; description: string; whenToUse: string;
    steps: string[]; inputs: string[]; output: string; visibility: string;
  }): Promise<SkillRow> {
    return this.db.one<SkillRow>(
      `INSERT INTO ai_skills (tenant_id, owner_id, name, description, when_to_use, steps, inputs, output, visibility)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb,$8,$9) RETURNING *`,
      [i.tenantId, i.ownerId, i.name, i.description, i.whenToUse,
        JSON.stringify(i.steps), JSON.stringify(i.inputs), i.output, i.visibility],
    ) as Promise<SkillRow>;
  }

  /** Править можно только свой навык: общие меняет тот, кто их завёл. */
  updateSkill(tenantId: string, userId: string, id: string, p: {
    name?: string | null; description?: string | null; whenToUse?: string | null;
    steps?: string[] | null; output?: string | null; visibility?: string | null; status?: string | null;
  }): Promise<SkillRow | null> {
    return this.db.one<SkillRow>(
      `UPDATE ai_skills
          SET name        = COALESCE($4, name),
              description = COALESCE($5, description),
              when_to_use = COALESCE($6, when_to_use),
              steps       = COALESCE($7::jsonb, steps),
              output      = COALESCE($8, output),
              visibility  = COALESCE($9, visibility),
              status      = COALESCE($10, status),
              version     = version + 1,
              updated_at  = now()
        WHERE tenant_id=$1 AND owner_id=$2 AND id=$3 RETURNING *`,
      [tenantId, userId, id, p.name ?? null, p.description ?? null, p.whenToUse ?? null,
        p.steps ? JSON.stringify(p.steps) : null, p.output ?? null, p.visibility ?? null, p.status ?? null],
    );
  }

  async deleteSkill(tenantId: string, userId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM ai_skills WHERE tenant_id=$1 AND owner_id=$2 AND id=$3`, [tenantId, userId, id]);
    return (r.rowCount ?? 0) > 0;
  }

  async skillUsed(id: string): Promise<void> {
    await this.db.query(`UPDATE ai_skills SET uses = uses + 1 WHERE id=$1`, [id]);
  }

  // ── оценки ──
  async feedback(i: { tenantId: string; messageId: string; userId: string; vote: 1 | -1; reason?: string | null; comment?: string | null }): Promise<void> {
    await this.db.query(
      `INSERT INTO ai_feedback (tenant_id, message_id, user_id, vote, reason, comment) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (message_id, user_id) DO UPDATE SET vote=EXCLUDED.vote, reason=EXCLUDED.reason, comment=EXCLUDED.comment, created_at=now()`,
      [i.tenantId, i.messageId, i.userId, i.vote, i.reason ?? null, i.comment ?? null],
    );
  }

  messageOwner(tenantId: string, messageId: string): Promise<{ user_id: string } | null> {
    return this.db.one<{ user_id: string }>(
      `SELECT s.user_id FROM ai_messages m JOIN ai_sessions s ON s.id = m.session_id WHERE m.tenant_id=$1 AND m.id=$2`,
      [tenantId, messageId],
    );
  }

  // ── чтение данных CRM для инструментов (только там, где нет готового сервиса) ──

  /** Условие доступа к чату — то же, что в списке чатов: участник или чат проекта. */
  private static readonly CHAT_SCOPE = `(c.kind = 'project' OR EXISTS (SELECT 1 FROM chat_members m WHERE m.chat_id = c.id AND m.user_id = $2))`;

  chatRecent(tenantId: string, userId: string, chatId: string, limit = 40) {
    return this.db.many<{ id: string; author: string | null; body: string; created_at: Date; is_ai: boolean }>(
      `SELECT m.id, u.full_name AS author, m.body, m.created_at, m.is_ai
         FROM chat_messages m JOIN chats c ON c.id = m.chat_id LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id=$1 AND m.chat_id=$3 AND m.deleted_at IS NULL AND ${AnthillRepository.CHAT_SCOPE}
        ORDER BY m.id DESC LIMIT $4`,
      [tenantId, userId, chatId, limit],
    ).then((r) => maskBodies(r.reverse())); // #4902, п. 13: пароли — не в ответы бота
  }

  chatTitle(tenantId: string, userId: string, chatId: string) {
    return this.db.one<{ id: string; kind: string; title: string | null }>(
      `SELECT c.id, c.kind,
              COALESCE(p.name, c.title, (SELECT u2.full_name FROM chat_members m2 JOIN users u2 ON u2.id = m2.user_id
                                          WHERE m2.chat_id = c.id AND m2.user_id <> $2 AND c.kind='dm' LIMIT 1)) AS title
         FROM chats c LEFT JOIN projects p ON p.id = c.project_id
        WHERE c.tenant_id=$1 AND c.id=$3 AND ${AnthillRepository.CHAT_SCOPE}`,
      [tenantId, userId, chatId],
    );
  }

  /** Задача целиком для «объясни, что от меня требуется»: описание, чек-лист, последние реплики. */
  taskFull(tenantId: string, taskId: string) {
    return this.db.one<{
      id: string; title: string; description: string | null; status: string; closed_at: Date | null;
      deadline_at: Date | null; priority: string | null; project_id: string; project_name: string;
      assignee: string | null; assignee_id: string | null; manager: string | null;
      checklist: { text: string; done: boolean }[];
      comments: { author: string | null; body: string | null; at: Date; files: { id: string | number; name: string }[] }[];
    }>(
      `SELECT t.id, t.title, t.description, bc.name AS status, t.closed_at, t.deadline_at, t.priority,
              t.project_id, p.name AS project_name, a.full_name AS assignee, t.assignee_id, mg.full_name AS manager,
              COALESCE((SELECT json_agg(json_build_object('text', ci.text, 'done', ci.is_done) ORDER BY ci.position)
                          FROM task_checklist_items ci WHERE ci.task_id = t.id), '[]'::json) AS checklist,
              COALESCE((SELECT json_agg(x) FROM (
                          SELECT u.full_name AS author, regexp_replace(c.body, '⟦[^:|⟧]*:[^|⟧]+[|]([^⟧]*)⟧', '\\1', 'g') AS body, c.created_at AS at,
                                 -- #5171 п. 2: файлы реплики (новый список и старое file_id) — раньше такие реплики были пустыми
                                 COALESCE((SELECT json_agg(json_build_object('id', ff.id, 'name', ff.file_name) ORDER BY cf.position)
                                             FROM task_comment_files cf JOIN files ff ON ff.id = cf.file_id WHERE cf.comment_id = c.id),
                                          (SELECT json_build_array(json_build_object('id', f1.id, 'name', f1.file_name)) FROM files f1 WHERE f1.id = c.file_id),
                                          '[]'::json) AS files
                            FROM task_comments c LEFT JOIN users u ON u.id = c.author_id
                           WHERE c.task_id = t.id ORDER BY c.id DESC LIMIT 20) x), '[]'::json) AS comments
         FROM tasks t
         JOIN board_columns bc ON bc.id = t.column_id
         JOIN projects p ON p.id = t.project_id
    LEFT JOIN users a ON a.id = t.assignee_id
    LEFT JOIN users mg ON mg.id = t.created_by
        WHERE t.tenant_id=$1 AND t.id=$2`,
      [tenantId, taskId],
    );
  }

  project(tenantId: string, projectId: string) {
    return this.db.one<{ id: string; name: string; status: string; owner: string | null; client: string | null; open_tasks: number; overdue: number }>(
      `SELECT p.id, p.name, p.status, ow.full_name AS owner, cl.name AS client,
              (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND t.closed_at IS NULL) AS open_tasks,
              (SELECT COUNT(*)::int FROM tasks t WHERE t.project_id = p.id AND ${activeOverdueSql('t')}) AS overdue
         FROM projects p LEFT JOIN users ow ON ow.id = p.owner_user_id LEFT JOIN clients cl ON cl.id = p.client_id
        WHERE p.tenant_id=$1 AND p.id=$2`,
      [tenantId, projectId],
    );
  }

  /** Проект по части названия; кавычки, тире и «ё» в вопросе и в названии не мешают (#5487). */
  projectByName(tenantId: string, name: string) {
    return this.db.one<{ id: string; name: string }>(
      `SELECT id, name FROM projects WHERE tenant_id=$1 AND status <> 'archived' AND ${plainNameSql('name')} LIKE $2 ORDER BY length(name) LIMIT 1`,
      [tenantId, `%${plainName(name)}%`],
    );
  }

  projectTasks(tenantId: string, projectId: string, limit = 30) {
    return this.db.many<{ id: string; title: string; status: string; assignee: string | null; deadline_at: Date | null }>(
      `SELECT t.id, t.title, bc.name AS status, a.full_name AS assignee, t.deadline_at
         FROM tasks t JOIN board_columns bc ON bc.id = t.column_id LEFT JOIN users a ON a.id = t.assignee_id
        WHERE t.tenant_id=$1 AND t.project_id=$2 AND t.closed_at IS NULL
        ORDER BY t.deadline_at NULLS LAST, t.updated_at DESC LIMIT $3`,
      [tenantId, projectId, limit],
    );
  }

  /**
   * Встречи по словам. #5479: раньше искали фразу целиком — «Макет сайта светлый фон»
   * без двоеточия или в кавычках не находил встречу «Макет сайта: светлый фон и проверка».
   * Теперь слова по отдельности: подходит встреча, где нашлась большая часть слов
   * (в названии, проекте или итоге), выше — где совпало больше и в названии.
   */
  meetings(tenantId: string, q: string | null, limit = 8, viewer?: ProjectViewer) {
    const words = meetingWords(q);
    const need = Math.max(1, Math.ceil(words.length * 0.6));
    return this.db.many<{ id: string; title: string; at: Date; status: string; summary: string | null; decisions: unknown; project_name: string | null }>(
      `SELECT id, title, at, status, summary, decisions, project_name FROM (
         SELECT m.id, m.title, COALESCE(m.happened_at, m.created_at) AS at, m.status, s.summary, s.decisions, p.name AS project_name,
                (SELECT count(*) FROM unnest($7::text[]) w
                  WHERE concat_ws(' ', m.title, p.name, s.summary) ILIKE '%' || w || '%')::int AS hits,
                (SELECT count(*) FROM unnest($7::text[]) w WHERE m.title ILIKE '%' || w || '%')::int AS title_hits
           FROM meetings m LEFT JOIN meeting_summaries s ON s.meeting_id = m.id LEFT JOIN projects p ON p.id = m.project_id
          WHERE m.tenant_id=$1
            AND ($4::bigint IS NULL OR ${meetingVisibleSql('m', { user: '$4', all: '$5', client: '$6' })})
       ) x
       WHERE cardinality($7::text[]) = 0 OR hits >= $2
       ORDER BY title_hits DESC, hits DESC, at DESC LIMIT $3`,
      [tenantId, need, limit, ...(viewer ? viewerParams(viewer) : [null, false, false]), words],
    );
  }

  meeting(tenantId: string, id: string, viewer?: ProjectViewer) {
    return this.db.one<{ id: string; title: string; at: Date; status: string; summary: string | null; decisions: unknown; project_name: string | null;
      drafts: { title: string; status: string; task_id: string | null }[] }>(
      `SELECT m.id, m.title, COALESCE(m.happened_at, m.created_at) AS at, m.status, s.summary, s.decisions, p.name AS project_name,
              COALESCE((SELECT json_agg(json_build_object('title', d.title, 'status', d.status, 'task_id', d.task_id))
                          FROM meeting_task_drafts d WHERE d.meeting_id = m.id), '[]'::json) AS drafts
         FROM meetings m LEFT JOIN meeting_summaries s ON s.meeting_id = m.id LEFT JOIN projects p ON p.id = m.project_id
        WHERE m.tenant_id=$1 AND m.id=$2
          AND ($3::bigint IS NULL OR ${meetingVisibleSql('m', { user: '$3', all: '$4', client: '$5' })})`,
      [tenantId, id, ...(viewer ? viewerParams(viewer) : [null, false, false])],
    );
  }

  users(tenantId: string) {
    return this.db.many<{ id: string; full_name: string }>(
      `SELECT id, full_name FROM users WHERE tenant_id=$1 AND is_active ORDER BY full_name`, [tenantId],
    );
  }

  /**
   * #5339: что нового появилось в Инфоцентре проектов с момента since — ТЗ, файлы, ссылки,
   * заметки (утренний обход и ручные добавления) плюс задачи, где за это время поменяли описание.
   * Только видимые спрашивающему проекты.
   */
  async hubNews(tenantId: string, viewer: ProjectViewer, projectQuery: string | null, since: Date, onlySpec = false) {
    // «по проекту QEVO» — это QEVO, а не заодно «Продажи QEVO»: точное имя сильнее похожего
    const exact = projectQuery ? plainName(projectQuery) : '';
    const same = exact ? await this.db.one<{ id: string }>(
      `SELECT p.id::text FROM projects p WHERE p.tenant_id = $1 AND p.status <> 'archived' AND ${plainNameSql('p.name')} = $2 LIMIT 1`, [tenantId, exact]) : null;
    const pq = projectQuery ? (same ? exact : `%${exact}%`) : null;
    const [u, all, client] = viewerParams(viewer);
    const vis = projectVisibleSql('p.id', { user: '$4', all: '$5', client: '$6' });
    const items = await this.db.many<{ project_id: string; project: string; title: string; url: string | null; kind: string; section: string; category: string | null; created_at: Date; source: string; file_name: string | null; task_id: string | null }>(
      `SELECT p.id::text AS project_id, p.name AS project, i.title, i.url, i.kind, i.section, i.category, i.created_at, i.source,
              f.file_name, CASE WHEN i.origin->>'type' = 'task' THEN COALESCE(i.origin->>'taskId', i.origin->>'id') END AS task_id
         FROM project_hub_items i JOIN projects p ON p.id = i.project_id
    LEFT JOIN files f ON f.id = i.file_id
        WHERE i.tenant_id = $1 AND i.removed_at IS NULL AND i.created_at >= $2
          AND ($3::text IS NULL OR ${plainNameSql('p.name')} LIKE $3) AND ${vis}
          AND (NOT $7::boolean OR i.category = 'spec') AND ${hubItemVisibleSql('i', '$4')}
        ORDER BY p.name, i.created_at DESC LIMIT 300`, [tenantId, since, pq, u, all, client, onlySpec]);
    // спросили только про ТЗ — задачи с правкой описания туда не подмешиваем: их ТЗ уже в списке выше
    if (onlySpec) return { items, tasks: [] };
    const tasks = await this.db.many<{ project_id: string; project: string; id: string; title: string }>(
      `SELECT p.id::text AS project_id, p.name AS project, t.id::text, t.title
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND COALESCE(t.description, '') <> ''
          AND (t.created_at >= $2 OR t.updated_at >= $2)
          AND ($3::text IS NULL OR ${plainNameSql('p.name')} LIKE $3) AND ${vis}
        ORDER BY t.updated_at DESC LIMIT 20`, [tenantId, since, pq, u, all, client]);
    return { items, tasks };
  }
}

/** Название проекта для сравнения: строчные, «ё» → «е», знаки и лишние пробелы — одним пробелом. */
export const plainName = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
const plainNameSql = (col: string) => `regexp_replace(replace(lower(${col}), 'ё', 'е'), '[^a-zа-я0-9]+', ' ', 'g')`;

/** #5479: слова запроса о встрече — без кавычек, знаков и служебных слов. */
export function meetingWords(q: string | null): string[] {
  const stop = new Set(['встреча', 'встречи', 'встрече', 'встречу', 'созвон', 'созвона', 'созвоне', 'мит', 'мита', 'мите', 'что', 'решили', 'на', 'по', 'про', 'и', 'в', 'с', 'о', 'об', 'the']);
  return [...new Set(String(q ?? '').toLowerCase().replace(/ё/g, 'е').split(/[^a-zа-я0-9]+/i)
    .filter((w) => w.length >= 2 && !stop.has(w))
    // окончание не держим: «макета» найдёт «Макет», «проверку» — «проверка»
    .map((w) => (w.length > 5 ? w.slice(0, -2) : w.length === 5 ? w.slice(0, -1) : w)))].slice(0, 8);
}
