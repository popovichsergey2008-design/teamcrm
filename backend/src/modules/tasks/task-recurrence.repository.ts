import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { RecurrenceRule } from './recurrence';

export interface RecurrenceRow {
  id: string;
  tenant_id: string;
  task_id: string;
  freq: string;
  weekdays: number[];
  monthday: number | null;
  interval_days: number | null;
  at_time: string;
  tz: string;
  next_run_at: string;
  last_run_at: string | null;
  active: boolean;
  created_by: string | null;
  every_n?: number | null;
  due_days?: number | null;
  due_time?: string | null;
  ends_after?: number | null;
  ends_on?: string | Date | null;
  runs_count?: number;
}

/**
 * Расписания повторов.
 *
 * Хранилище намеренно тупое: вся календарная арифметика живёт в `recurrence.ts` и
 * проверяется тестами, а сюда попадают уже посчитанные моменты. Считать «следующий
 * понедельник» в SQL — верный способ получить его по часовому поясу сервера.
 */
@Injectable()
export class TaskRecurrenceRepository {
  constructor(private readonly db: DbService) {}

  async byTask(tenantId: string, taskId: string): Promise<RecurrenceRow | null> {
    return this.db.one<RecurrenceRow>(
      `SELECT * FROM task_recurrences WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    );
  }

  /**
   * Расписание, к которому относится задача, — и у образца, и у созданной по нему копии (#5603).
   *
   * Копии приходят каждую неделю, а расписание жило только в самой первой, давно закрытой
   * задаче: человек закрывал копию за копией и не видел, откуда они берутся.
   */
  async forTask(tenantId: string, taskId: string): Promise<RecurrenceRow | null> {
    return this.db.one<RecurrenceRow>(
      `SELECT r.* FROM task_recurrences r
        WHERE r.tenant_id = $1
          AND (r.task_id = $2 OR r.id = (SELECT t.recurrence_id FROM tasks t WHERE t.tenant_id = $1 AND t.id = $2))
        ORDER BY (r.task_id = $2) DESC LIMIT 1`,
      [tenantId, taskId],
    );
  }

  /**
   * Завести или переписать расписание задачи.
   *
   * Одна задача — одно расписание (уникальный индекс), поэтому UPSERT: человек правит
   * повтор в той же карточке, где его завёл, и второй строки появиться не должно.
   */
  async upsert(
    tenantId: string,
    taskId: string,
    rule: RecurrenceRule,
    nextRunAt: Date,
    actorId: string | null,
  ): Promise<RecurrenceRow> {
    const row = (await this.db.one<RecurrenceRow>(
      `INSERT INTO task_recurrences
         (tenant_id, task_id, freq, weekdays, monthday, interval_days, at_time, tz, next_run_at, created_by,
          every_n, due_days, due_time, ends_after, ends_on)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
       ON CONFLICT (task_id) DO UPDATE SET
         every_n = EXCLUDED.every_n,
         due_days = EXCLUDED.due_days,
         due_time = EXCLUDED.due_time,
         ends_after = EXCLUDED.ends_after,
         ends_on = EXCLUDED.ends_on,
         runs_count = 0,
         freq = EXCLUDED.freq,
         weekdays = EXCLUDED.weekdays,
         monthday = EXCLUDED.monthday,
         interval_days = EXCLUDED.interval_days,
         at_time = EXCLUDED.at_time,
         tz = EXCLUDED.tz,
         next_run_at = EXCLUDED.next_run_at,
         active = TRUE,
         updated_at = now()
       RETURNING *`,
      [
        tenantId, taskId, rule.freq, rule.weekdays, rule.monthday,
        rule.intervalDays, rule.atTime, rule.tz, nextRunAt, actorId,
        rule.every ?? null, rule.dueDays ?? null, rule.dueTime ?? null, rule.endsAfter ?? null, rule.endsOn ?? null,
      ],
    ))!;
    // Образец тоже помечаем: значок повтора должен быть виден на той карточке,
    // в которой расписание и заводили, а не только на будущих копиях.
    await this.db.query(
      `UPDATE tasks SET recurrence_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId, row.id],
    );
    return row;
  }

  /** Снять повтор. Уже созданные копии остаются: это сделанная работа, а не мусор. */
  async remove(tenantId: string, taskId: string): Promise<void> {
    await this.db.query(
      `DELETE FROM task_recurrences WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    );
  }

  /** Что уже пора выполнить. Порция ограничена: проход не должен идти час. */
  async due(now: Date, limit = 100): Promise<RecurrenceRow[]> {
    return this.db.many<RecurrenceRow>(
      `SELECT * FROM task_recurrences
        WHERE active AND next_run_at <= $1
        ORDER BY next_run_at
        LIMIT $2`,
      [now, limit],
    );
  }

  async markRun(id: string, ranAt: Date, nextRunAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE task_recurrences SET last_run_at = $2, next_run_at = $3, updated_at = now() WHERE id = $1`,
      [id, ranAt, nextRunAt],
    );
  }

  /** #5016: срабатывание учтено; набралось «после N раз» или прошла дата — повтор выключается. */
  async countRun(id: string, finished: boolean): Promise<void> {
    await this.db.query(
      `UPDATE task_recurrences SET runs_count = runs_count + 1, active = active AND NOT $2, updated_at = now() WHERE id = $1`,
      [id, finished],
    );
  }

  /**
   * Последняя задача этого повтора — образец или последняя копия.
   *
   * По ней решается главное: плодить новую или сдвинуть срок у незакрытой. Берём
   * самую свежую по номеру: копии создаются по порядку, и номер здесь надёжнее даты.
   */
  async lastInstance(tenantId: string, recurrenceId: string): Promise<
    { id: string; closed_at: string | null; title: string; project_id: string; deadline_at: string | null } | null
  > {
    return this.db.one(
      `SELECT id, closed_at, title, project_id, deadline_at
         FROM tasks
        WHERE tenant_id = $1 AND recurrence_id = $2
        ORDER BY id DESC
        LIMIT 1`,
      [tenantId, recurrenceId],
    );
  }

  /** Образец со всем, что копируется в новую задачу. */
  async template(tenantId: string, taskId: string): Promise<{
    id: string; project_id: string; title: string; description: string | null;
    assignee_id: string | null; created_by: string | null; priority: string | null;
    estimate_hours: string | null; requires_approval: boolean;
  } | null> {
    return this.db.one(
      `SELECT id, project_id, title, description, assignee_id, created_by,
              priority, estimate_hours, COALESCE(requires_approval, TRUE) AS requires_approval
         FROM tasks WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, // в корзине — тоже удалён
      [tenantId, taskId],
    );
  }

  /** Метки образца: копия без меток теряет и цвет, и место в отборах. */
  async templateLabels(tenantId: string, taskId: string): Promise<string[]> {
    const rows = await this.db.many<{ label_id: string }>(
      `SELECT label_id FROM task_labels WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    );
    return rows.map((r) => String(r.label_id));
  }

  /** Чек-лист образца — в копию он уезжает пустым (несделанным). */
  async templateChecklist(tenantId: string, taskId: string): Promise<string[]> {
    const rows = await this.db.many<{ text: string }>(
      `SELECT text FROM task_checklist_items
        WHERE tenant_id = $1 AND task_id = $2
        ORDER BY position, id`,
      [tenantId, taskId],
    );
    return rows.map((r) => r.text);
  }

  /** Пометить копию принадлежащей повтору и поставить ей срок. */
  async attachCopy(tenantId: string, taskId: string, recurrenceId: string): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET recurrence_id = $3 WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId, recurrenceId],
    );
  }

  /** Сдвинуть срок незакрытой задачи — вместо создания её же копии. */
  async pushDeadline(tenantId: string, taskId: string, deadlineAt: Date): Promise<void> {
    await this.db.query(
      `UPDATE tasks SET deadline_at = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`,
      [tenantId, taskId, deadlineAt],
    );
  }
}

/**
 * Строка базы → правило повтора.
 *
 * Живёт рядом с хранилищем, а не в планировщике: правило нужно и сервису (ответить
 * клиенту подписью), и планировщику (посчитать следующий день). Класть общее в
 * планировщик значит завести кольцо импортов — сервис↔планировщик.
 */
export function ruleOf(row: RecurrenceRow): RecurrenceRule {
  return {
    freq: row.freq as RecurrenceRule['freq'],
    weekdays: (row.weekdays ?? []).map(Number),
    monthday: row.monthday === null ? null : Number(row.monthday),
    intervalDays: row.interval_days === null ? null : Number(row.interval_days),
    atTime: row.at_time,
    tz: row.tz,
    ...(row.every_n ? { every: Number(row.every_n) } : {}),
    ...(row.due_days != null ? { dueDays: Number(row.due_days) } : {}),
    ...(row.due_time ? { dueTime: row.due_time } : {}),
    ...(row.ends_after != null ? { endsAfter: Number(row.ends_after) } : {}),
    ...(row.ends_on ? { endsOn: row.ends_on instanceof Date ? isoDay(row.ends_on) : String(row.ends_on).slice(0, 10) } : {}),
  };
}

/** DATE из pg приходит полночью по поясу процесса — берём местные год, месяц и день. */
function isoDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
