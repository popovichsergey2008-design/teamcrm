import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';

export interface TimeLogRow {
  id: string;
  tenant_id: string;
  task_id: string;
  user_id: string;
  timestamp_start: Date;
  timestamp_end: Date | null;
  manual?: boolean;
  edited_at?: Date | null;
  note?: string | null;
}

export type TimeGroup = 'user' | 'project' | 'task' | 'tag' | 'client';
export interface TimeEntry {
  id: string; task_id: string; task_title: string; project_id: string; project_name: string | null;
  user_id: string; user_name: string; start: Date; end: Date | null; sec: number; manual: boolean; edited_at: Date | null; note: string | null;
  /** Длина всего отрезка, а не только части внутри периода (#5421: отрезки длиннее 10 ч). */
  fullSec?: number;
}

@Injectable()
export class TimeTrackingRepository {
  constructor(private readonly db: DbService) {}

  // название нужно автофокусу: «Работаю над …» пишется само при старте таймера
  taskProject(tenantId: string, taskId: string): Promise<{ project_id: string; title: string } | null> {
    return this.db.one(`SELECT project_id, title FROM tasks WHERE tenant_id=$1 AND id=$2`, [tenantId, taskId]);
  }

  /**
   * #5016: сколько по задаче учтено таймером (всеми, закрытые отрезки) и идёт ли сейчас мой —
   * строка «Потрачено» во вкладке «Время» и кнопка таймера карточки.
   */
  async taskTime(tenantId: string, userId: string, taskId: string): Promise<{ totalSec: number; runningSince: string | null }> {
    const r = await this.db.one<{ total: string | null; since: Date | null }>(
      `SELECT COALESCE(sum(EXTRACT(EPOCH FROM (timestamp_end - timestamp_start))) FILTER (WHERE timestamp_end IS NOT NULL), 0)::bigint AS total,
              max(timestamp_start) FILTER (WHERE timestamp_end IS NULL AND user_id = $3) AS since
         FROM time_logs WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId, userId],
    );
    return { totalSec: Number(r?.total ?? 0), runningSince: r?.since ? new Date(r.since).toISOString() : null };
  }

  activeTimer(tenantId: string, userId: string): Promise<TimeLogRow | null> {
    return this.db.one<TimeLogRow>(
      `SELECT * FROM time_logs WHERE tenant_id=$1 AND user_id=$2 AND timestamp_end IS NULL`,
      [tenantId, userId],
    );
  }

  /**
   * Старт: атомарно закрывает открытый таймер пользователя (если есть) и открывает новый.
   * Инвариант одного активного таймера гарантируется частичным unique-индексом.
   */
  async start(
    tenantId: string,
    userId: string,
    taskId: string,
  ): Promise<{ started: TimeLogRow; closed: TimeLogRow | null }> {
    return this.db.withTransaction(async (client) => {
      const closedRes = await client.query<TimeLogRow>(
        `UPDATE time_logs SET timestamp_end=now()
          WHERE tenant_id=$1 AND user_id=$2 AND timestamp_end IS NULL
          RETURNING *`,
        [tenantId, userId],
      );
      const startedRes = await client.query<TimeLogRow>(
        `INSERT INTO time_logs (tenant_id, task_id, user_id, timestamp_start)
         VALUES ($1,$2,$3, now()) RETURNING *`,
        [tenantId, taskId, userId],
      );
      return { started: startedRes.rows[0], closed: closedRes.rows[0] ?? null };
    });
  }

  /** Создаёт ЗАКРЫТУЮ запись трекинга фиксированной длительности (авто-начисление из дейлика). */
  createClosed(
    tenantId: string,
    taskId: string,
    userId: string,
    start: Date,
    end: Date,
  ): Promise<TimeLogRow> {
    return this.db.one<TimeLogRow>(
      `INSERT INTO time_logs (tenant_id, task_id, user_id, timestamp_start, timestamp_end)
       VALUES ($1,$2,$3,$4,$5) RETURNING *`,
      [tenantId, taskId, userId, start, end],
    ) as Promise<TimeLogRow>;
  }

  /** Стоп: закрывает открытый таймер пользователя на данной задаче. */
  async stop(tenantId: string, userId: string, taskId: string): Promise<TimeLogRow | null> {
    return this.db.one<TimeLogRow>(
      `UPDATE time_logs SET timestamp_end=now()
        WHERE tenant_id=$1 AND user_id=$2 AND task_id=$3 AND timestamp_end IS NULL
        RETURNING *`,
      [tenantId, userId, taskId],
    );
  }

  // ── #5406: учёт времени — карточка, ручные отрезки, отчёт ──

  /** Время по задаче: всего, по людям, оценка и записи (свои — всегда, чужие — руководителю). */
  async taskTimeDetail(tenantId: string, taskId: string) {
    const [byUser, est, entries] = await Promise.all([
      this.db.many<{ user_id: string; name: string; sec: string }>(
        `SELECT l.user_id::text, u.full_name AS name,
                sum(EXTRACT(EPOCH FROM (COALESCE(l.timestamp_end, now()) - l.timestamp_start)))::bigint AS sec
           FROM time_logs l JOIN users u ON u.id = l.user_id
          WHERE l.tenant_id = $1 AND l.task_id = $2
          GROUP BY 1, 2 ORDER BY 3 DESC`, [tenantId, taskId]),
      this.db.one<{ estimate_hours: string | null }>(`SELECT estimate_hours FROM tasks WHERE tenant_id=$1 AND id=$2`, [tenantId, taskId]),
      this.db.many<{ id: string; user_id: string; name: string; start: Date; end: Date | null; manual: boolean; edited_at: Date | null; note: string | null }>(
        `SELECT l.id::text, l.user_id::text, u.full_name AS name, l.timestamp_start AS start, l.timestamp_end AS "end",
                l.manual, l.edited_at, l.note
           FROM time_logs l JOIN users u ON u.id = l.user_id
          WHERE l.tenant_id = $1 AND l.task_id = $2 ORDER BY l.timestamp_start DESC LIMIT 200`, [tenantId, taskId]),
    ]);
    return {
      byUser: byUser.map((r) => ({ userId: r.user_id, name: r.name, sec: Number(r.sec) })),
      estimateHours: est?.estimate_hours != null ? Number(est.estimate_hours) : null,
      entries,
    };
  }

  log(tenantId: string, id: string): Promise<TimeLogRow | null> {
    return this.db.one<TimeLogRow>(`SELECT * FROM time_logs WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  }

  addManual(tenantId: string, taskId: string, userId: string, start: Date, end: Date, note: string | null): Promise<TimeLogRow | null> {
    return this.db.one<TimeLogRow>(
      `INSERT INTO time_logs (tenant_id, task_id, user_id, timestamp_start, timestamp_end, manual, edited_at, note)
       VALUES ($1,$2,$3,$4,$5, true, now(), $6) RETURNING *`, [tenantId, taskId, userId, start, end, note]);
  }

  updateLog(tenantId: string, id: string, start: Date, end: Date, note: string | null): Promise<TimeLogRow | null> {
    return this.db.one<TimeLogRow>(
      `UPDATE time_logs SET timestamp_start=$3, timestamp_end=$4, note=$5, manual=true, edited_at=now()
        WHERE tenant_id=$1 AND id=$2 AND timestamp_end IS NOT NULL RETURNING *`, [tenantId, id, start, end, note]);
  }

  async deleteLog(tenantId: string, id: string): Promise<boolean> {
    const r = await this.db.query(`DELETE FROM time_logs WHERE tenant_id=$1 AND id=$2 AND timestamp_end IS NOT NULL`, [tenantId, id]);
    return (r.rowCount ?? 0) > 0;
  }

  timezone(tenantId: string): Promise<string> {
    return this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM tenants WHERE id=$1`, [tenantId])
      .then((r) => r?.tz || 'Europe/Moscow').catch(() => 'Europe/Moscow');
  }

  /**
   * Записи за период (дни — по поясу пространства). Идущий таймер считается до «сейчас».
   * onlyUserId — сотрудник видит только своё; руководитель — любого или всех.
   *
   * #5421 п. 4: то же правило, что у PDF-отчёта — в период попадает время ВНУТРИ периода:
   * отрезок, начатый до него или закончившийся после, обрезается по границам. Раньше «Время»
   * брал отрезки, НАЧАТЫЕ в периоде, целиком, а PDF — пересечение: за ноябрь 281 ч против 936 ч
   * (забытые с октября таймеры). Удалённые и объединённые задачи не считаются — как в PDF.
   */
  entries(tenantId: string, q: { from: string; to: string; tz: string; userId?: string | null; projectId?: string | null }): Promise<TimeEntry[]> {
    return this.db.many<TimeEntry & { sec: string; full_sec: string }>(
      `WITH b AS (SELECT ($2::date)::timestamp AT TIME ZONE $4 AS s, ($3::date + 1)::timestamp AT TIME ZONE $4 AS e)
       SELECT l.id::text, l.task_id::text, t.title AS task_title, t.project_id::text, p.name AS project_name,
              l.user_id::text, u.full_name AS user_name, l.timestamp_start AS start, l.timestamp_end AS "end",
              GREATEST(0, EXTRACT(EPOCH FROM (LEAST(COALESCE(l.timestamp_end, now()), b.e) - GREATEST(l.timestamp_start, b.s))))::bigint AS sec,
              EXTRACT(EPOCH FROM (COALESCE(l.timestamp_end, now()) - l.timestamp_start))::bigint AS full_sec,
              l.manual, l.edited_at, l.note
         FROM time_logs l
         CROSS JOIN b
         JOIN tasks t ON t.id = l.task_id AND t.tenant_id = l.tenant_id AND t.deleted_at IS NULL AND t.merged_into_id IS NULL
         LEFT JOIN projects p ON p.id = t.project_id
         JOIN users u ON u.id = l.user_id
        WHERE l.tenant_id = $1
          AND l.timestamp_start < b.e AND COALESCE(l.timestamp_end, now()) > b.s
          AND ($5::bigint IS NULL OR l.user_id = $5::bigint)
          AND ($6::bigint IS NULL OR t.project_id = $6::bigint)
        ORDER BY l.timestamp_start`,
      [tenantId, q.from, q.to, q.tz, q.userId || null, q.projectId || null],
    ).then((rows) => rows.map((r) => ({ ...r, sec: Number(r.sec), fullSec: Number(r.full_sec) })));
  }

  /** Теги и клиенты задач — для группировки отчёта. */
  async taskMeta(tenantId: string, taskIds: string[]) {
    if (!taskIds.length) return { tags: new Map<string, string[]>(), clients: new Map<string, string>() };
    const [tags, clients] = await Promise.all([
      this.db.many<{ task_id: string; name: string }>(
        `SELECT tl.task_id::text, l.name FROM task_labels tl JOIN labels l ON l.id = tl.label_id
          WHERE tl.tenant_id = $1 AND tl.task_id = ANY($2::bigint[])`, [tenantId, taskIds]),
      this.db.many<{ task_id: string; name: string }>(
        `SELECT t.id::text AS task_id, c.name FROM tasks t JOIN clients c ON c.id = t.client_id
          WHERE t.tenant_id = $1 AND t.id = ANY($2::bigint[])`, [tenantId, taskIds]),
    ]);
    const tagMap = new Map<string, string[]>();
    for (const r of tags) tagMap.set(r.task_id, [...(tagMap.get(r.task_id) ?? []), r.name]);
    return { tags: tagMap, clients: new Map(clients.map((r) => [r.task_id, r.name])) };
  }

  /**
   * Таймеры, которые идут дольше рабочего дня: конец рабочего дня пространства прошёл (по его
   * поясу) или идёт больше 10 часов. Напоминание — одно на запись.
   */
  longRunning() {
    return this.db.many<{ id: string; tenant_id: string; user_id: string; task_id: string; title: string; project_id: string; start: Date }>(
      `SELECT l.id::text, l.tenant_id::text, l.user_id::text, l.task_id::text, t.title, t.project_id::text, l.timestamp_start AS start
         FROM time_logs l
         JOIN tasks t ON t.id = l.task_id
         JOIN tenants tn ON tn.id = l.tenant_id
         LEFT JOIN org_work_settings w ON w.tenant_id = l.tenant_id
        WHERE l.timestamp_end IS NULL AND l.still_running_notified_at IS NULL
          AND l.timestamp_start < now() - interval '1 hour'
          AND (now() - l.timestamp_start > interval '10 hours'
               OR (now() AT TIME ZONE COALESCE(tn.timezone, 'Europe/Moscow'))::time > COALESCE(w.work_end, '18:00'::time) + interval '30 minutes')
        LIMIT 200`);
  }

  async markNotified(id: string): Promise<boolean> {
    const r = await this.db.query(`UPDATE time_logs SET still_running_notified_at = now() WHERE id=$1 AND still_running_notified_at IS NULL`, [id]);
    return (r.rowCount ?? 0) > 0;
  }

  notifyStillRunning(r: { tenant_id: string; user_id: string; task_id: string; project_id: string; title: string; id: string }) {
    return this.db.one<{ id: string }>(
      `INSERT INTO notification_inbox (tenant_id, user_id, event_key, title, body, path, actor_id, task_id, details, dedup_key)
       VALUES ($1, $2, 'time.still_running', 'Таймер всё ещё идёт', $3, $4, NULL, $5, $6::jsonb, $7)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING RETURNING id::text`,
      [r.tenant_id, r.user_id, `#${r.task_id} ${r.title} — рабочий день уже закончился. Остановить таймер?`.slice(0, 500),
        `/projects/${r.project_id}/task/${r.task_id}`, r.task_id, JSON.stringify({ timeLogId: r.id, taskId: r.task_id }),
        `time.still_running:${r.id}`]);
  }

  /**
   * #5421 п. 7: таймер идёт больше 10 часов подряд — останавливаем на отметке «начало + 10 ч»
   * (а не «сейчас»: лишние часы забытого таймера в учёт не идут) и помечаем, что остановил сам.
   */
  autoStopLong() {
    return this.db.many<{ id: string; tenant_id: string; user_id: string; task_id: string; title: string; project_id: string; timestamp_end: Date }>(
      `UPDATE time_logs l SET timestamp_end = l.timestamp_start + interval '10 hours',
              note = COALESCE(NULLIF(l.note, ''), 'таймер остановлен сам через 10 часов')
         FROM tasks t
        WHERE t.id = l.task_id AND l.timestamp_end IS NULL AND now() - l.timestamp_start > interval '10 hours'
        RETURNING l.id::text, l.tenant_id::text, l.user_id::text, l.task_id::text, t.title, t.project_id::text, l.timestamp_end`);
  }

  notifyAutoStopped(r: { tenant_id: string; user_id: string; task_id: string; project_id: string; title: string; id: string }) {
    return this.db.one<{ id: string }>(
      `INSERT INTO notification_inbox (tenant_id, user_id, event_key, title, body, path, actor_id, task_id, details, dedup_key)
       VALUES ($1, $2, 'time.auto_stopped', 'Таймер шёл 10 часов, проверьте время', $3, $4, NULL, $5, $6::jsonb, $7)
       ON CONFLICT (user_id, dedup_key) WHERE dedup_key IS NOT NULL DO NOTHING RETURNING id::text`,
      [r.tenant_id, r.user_id, `#${r.task_id} ${r.title} — таймер остановлен сам. Если работали меньше, исправьте отрезок во вкладке «Время».`.slice(0, 500),
        `/projects/${r.project_id}/task/${r.task_id}`, r.task_id, JSON.stringify({ timeLogId: r.id, taskId: r.task_id }),
        `time.auto_stopped:${r.id}`]);
  }
}
