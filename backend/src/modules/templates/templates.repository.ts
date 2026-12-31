import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import type { SourceTask } from './template-rules';

export interface TemplateRow {
  id: string;
  name: string;
  title: string;
  description: string;
  priority: string;
  assignee_id: string | null;
  assignee_name: string | null;
  estimate_hours: string | null;
  requires_approval: boolean;
  deadline_days: number | null;
  checklist: string[];
  label_ids: string[];
  created_by: string | null;
  created_by_name: string | null;
  used_count: number;
  /** Куда ставить; null — туда, где открыта форма, или проект этому человеку не виден. */
  project_id: string | null;
  project_name: string | null;
  watcher_ids: string[];
  /** Собран автоматически по стольким задачам (#1377); null — завёл человек. */
  auto_tasks: number | null;
  created_at: string;
}

export interface TemplateInput {
  name: string;
  title: string;
  description: string;
  priority: string;
  assigneeId: string | null;
  estimateHours: number | null;
  requiresApproval: boolean;
  deadlineDays: number | null;
  checklist: string[];
  labelIds: string[];
  projectId: string | null;
  watcherIds: string[];
  autoTasks?: number | null;
}

/** Кто смотрит: проект из шаблона показываем только тому, кому он виден. */
export interface Viewer { userId: string; role: string }

/**
 * Шаблоны задач (таблица task_templates, миграция 0130).
 *
 * Имя исполнителя и автора берём соединением, а не храним копией: человек меняет
 * фамилию, и шаблон не должен показывать прошлогоднюю.
 */
@Injectable()
export class TemplatesRepository {
  constructor(private readonly db: DbService) {}

  private static readonly FIELDS = `
    t.id::text, t.name, t.title, t.description, t.priority,
    t.assignee_id::text, a.full_name AS assignee_name,
    t.estimate_hours, t.requires_approval, t.deadline_days,
    t.checklist, t.label_ids,
    t.created_by::text, c.full_name AS created_by_name,
    t.used_count, t.created_at, t.watcher_ids, t.auto_tasks`;

  /** Проект, видимый смотрящему: $3 — видит все, $4 — кто. */
  private static readonly PROJECT = `
    LEFT JOIN projects p ON p.id = t.project_id AND p.status <> 'archived'
     AND ($3::boolean OR p.visibility = 'all' OR p.owner_user_id = $4::bigint
          OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $4::bigint))`;

  private static seesAll(v?: Viewer): boolean { return !v || v.role === 'owner' || v.role === 'manager'; }

  /**
   * Список шаблонов организации.
   *
   * Сначала частые, потом по алфавиту: в списке из двадцати штук нужный почти всегда
   * тот, которым уже пользовались.
   */
  list(tenantId: string, viewer: Viewer): Promise<TemplateRow[]> {
    return this.db.many<TemplateRow>(
      `SELECT ${TemplatesRepository.FIELDS}, p.id::text AS project_id, p.name AS project_name
         FROM task_templates t
         ${TemplatesRepository.PROJECT}
         LEFT JOIN users a ON a.id = t.assignee_id
         LEFT JOIN users c ON c.id = t.created_by
        WHERE t.tenant_id = $1 AND $2::text = ''
        ORDER BY t.used_count DESC, lower(t.name) ASC`,
      [tenantId, '', TemplatesRepository.seesAll(viewer), viewer.userId],
    );
  }

  byId(tenantId: string, id: string, viewer?: Viewer): Promise<TemplateRow | null> {
    return this.db.one<TemplateRow>(
      `SELECT ${TemplatesRepository.FIELDS}, p.id::text AS project_id, p.name AS project_name
         FROM task_templates t
         ${TemplatesRepository.PROJECT}
         LEFT JOIN users a ON a.id = t.assignee_id
         LEFT JOIN users c ON c.id = t.created_by
        WHERE t.tenant_id = $1 AND t.id = $2`,
      [tenantId, id, TemplatesRepository.seesAll(viewer), viewer?.userId ?? null],
    );
  }

  byName(tenantId: string, name: string): Promise<TemplateRow | null> {
    return this.db.one<TemplateRow>(
      `SELECT ${TemplatesRepository.FIELDS}
         FROM task_templates t
         LEFT JOIN users a ON a.id = t.assignee_id
         LEFT JOIN users c ON c.id = t.created_by
        WHERE t.tenant_id = $1 AND lower(t.name) = lower($2)`,
      [tenantId, name],
    );
  }

  async create(tenantId: string, input: TemplateInput, authorId: string): Promise<TemplateRow> {
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO task_templates
         (tenant_id, name, title, description, priority, assignee_id, estimate_hours,
          requires_approval, deadline_days, checklist, label_ids, created_by, project_id, watcher_ids, auto_tasks)
       VALUES ($1, $2, $3, $4, $5, $6::bigint, $7::numeric, $8, $9::int, $10::jsonb, $11::jsonb, $12, $13::bigint, $14::jsonb, $15::int)
       RETURNING id::text`,
      [
        tenantId, input.name, input.title, input.description, input.priority,
        input.assigneeId, input.estimateHours, input.requiresApproval, input.deadlineDays,
        JSON.stringify(input.checklist), JSON.stringify(input.labelIds), authorId,
        input.projectId, JSON.stringify(input.watcherIds), input.autoTasks ?? null,
      ],
    );
    return (await this.byId(tenantId, row!.id))!;
  }

  async update(tenantId: string, id: string, input: TemplateInput): Promise<TemplateRow | null> {
    await this.db.query(
      `UPDATE task_templates
          SET name = $3, title = $4, description = $5, priority = $6, assignee_id = $7::bigint,
              estimate_hours = $8::numeric, requires_approval = $9, deadline_days = $10::int,
              checklist = $11::jsonb, label_ids = $12::jsonb, project_id = $13::bigint,
              watcher_ids = $14::jsonb, updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [
        tenantId, id, input.name, input.title, input.description, input.priority,
        input.assigneeId, input.estimateHours, input.requiresApproval, input.deadlineDays,
        JSON.stringify(input.checklist), JSON.stringify(input.labelIds),
        input.projectId, JSON.stringify(input.watcherIds),
      ],
    );
    return this.byId(tenantId, id);
  }

  async remove(tenantId: string, id: string): Promise<void> {
    await this.db.query('DELETE FROM task_templates WHERE tenant_id = $1 AND id = $2', [tenantId, id]);
  }

  /** Шаблоном воспользовались — по счётчику список сам расставляет частые наверх. */
  async markUsed(tenantId: string, id: string): Promise<void> {
    await this.db.query(
      'UPDATE task_templates SET used_count = used_count + 1 WHERE tenant_id = $1 AND id = $2',
      [tenantId, id],
    );
  }

  /** Все ли эти люди и теги из этой компании: чужие номера в шаблон не попадают. */
  async known(tenantId: string, userIds: string[], labelIds: string[]): Promise<boolean> {
    const row = await this.db.one<{ ok: boolean }>(
      `SELECT (SELECT count(*) FROM users WHERE tenant_id = $1 AND id = ANY($2::bigint[])) = $4::int
          AND (SELECT count(*) FROM labels WHERE tenant_id = $1 AND id = ANY($3::bigint[])) = $5::int AS ok`,
      [tenantId, userIds, labelIds, userIds.length, labelIds.length],
    );
    return !!row?.ok;
  }

  async projectVisible(tenantId: string, projectId: string, viewer: Viewer): Promise<boolean> {
    return !!(await this.db.one(
      `SELECT 1 AS ok FROM projects p
        WHERE p.tenant_id = $1 AND p.id = $2::bigint
          AND ($3::boolean OR p.visibility = 'all' OR p.owner_user_id = $4::bigint
               OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $4::bigint))`,
      [tenantId, projectId, TemplatesRepository.seesAll(viewer), viewer.userId],
    ));
  }

  // ─── #1377: материал для шаблонов, которые собираются сами ───

  /**
   * Задачи, по которым можно судить о привычках: полгода, поставлены человеком, из открытых
   * всей компании проектов. Трёх тысяч последних хватает с запасом.
   */
  private static readonly SOURCE = `
    SELECT t.id, t.title, t.description, t.priority, t.assignee_id, t.created_by, t.project_id, p.name AS project_name,
           t.estimate_hours, t.requires_approval, t.deadline_at, t.created_at,
           btrim(lower(regexp_replace(t.title, '[^[:alpha:]]+', ' ', 'g'))) AS norm
      FROM tasks t JOIN projects p ON p.id = t.project_id
     WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.merged_into_id IS NULL AND t.recurrence_id IS NULL
       AND t.created_by IS NOT NULL AND NOT t.created_by_ai AND t.created_at > now() - interval '180 days'
       AND p.visibility = 'all' AND p.status <> 'archived' AND NOT p.is_demo AND NOT p.is_support
     ORDER BY t.id DESC LIMIT 3000`;

  async busyTenants(min: number): Promise<string[]> {
    return (await this.db.many<{ id: string }>(
      `SELECT tenant_id::text AS id FROM tasks
        WHERE deleted_at IS NULL AND created_at > now() - interval '180 days'
        GROUP BY tenant_id HAVING count(*) >= $1 ORDER BY tenant_id`, [min])).map((r) => r.id);
  }

  sourceTasks(tenantId: string): Promise<SourceTask[]> {
    return this.db.many<SourceTask>(
      `WITH s AS (${TemplatesRepository.SOURCE})
       SELECT s.id::text, s.title, s.norm, left(s.description, 600) AS description, s.priority, a.id::text AS assignee_id, s.created_by::text,
              s.project_id::text, s.project_name, s.estimate_hours::text, s.requires_approval,
              (extract(epoch FROM s.deadline_at - s.created_at) / 86400)::float8 AS deadline_days,
              ARRAY(SELECT l.id::text FROM task_labels tl JOIN labels l ON l.id = tl.label_id AND l.archived_at IS NULL WHERE tl.task_id = s.id) AS label_ids,
              ARRAY(SELECT w.user_id::text FROM task_participants w JOIN users wu ON wu.id = w.user_id AND wu.is_active
                     WHERE w.task_id = s.id AND w.role = 'watcher') AS watcher_ids,
              ARRAY(SELECT c.text FROM task_checklist_items c WHERE c.task_id = s.id ORDER BY c.position, c.id) AS checklist
         FROM s LEFT JOIN users a ON a.id = s.assignee_id AND a.is_active`,
      [tenantId],
    );
  }

  async countAuto(tenantId: string): Promise<number> {
    return Number((await this.db.one<{ n: string }>(
      'SELECT count(*) AS n FROM task_templates WHERE tenant_id = $1 AND auto_tasks IS NOT NULL', [tenantId]))?.n ?? 0);
  }

  async labelNames(tenantId: string): Promise<Map<string, string>> {
    return new Map((await this.db.many<{ id: string; name: string }>(
      'SELECT id::text, name FROM labels WHERE tenant_id = $1 AND archived_at IS NULL', [tenantId])).map((l) => [l.id, l.name]));
  }

  async knownBasis(tenantId: string, basis: string): Promise<boolean> {
    return !!(await this.db.one('SELECT 1 AS ok FROM task_template_sources WHERE tenant_id = $1 AND basis = $2', [tenantId, basis]));
  }

  /** Такую группу уже разбирали — или человек сам завёл шаблон с похожим названием. */
  async knownText(tenantId: string, norm: string): Promise<boolean> {
    return !!(await this.db.one(
      `SELECT 1 AS ok FROM task_template_sources WHERE tenant_id = $1 AND sample <> '' AND similarity(sample, $2) > 0.5
       UNION ALL
       SELECT 1 FROM task_templates WHERE tenant_id = $1 AND title <> '' AND similarity(lower(title), $2) > 0.6
       LIMIT 1`, [tenantId, norm]));
  }

  async remember(tenantId: string, basis: string, sample: string, templateId: string | null): Promise<void> {
    await this.db.query(
      `INSERT INTO task_template_sources (tenant_id, basis, sample, template_id) VALUES ($1, $2, $3, $4::bigint)
       ON CONFLICT (tenant_id, basis) DO NOTHING`, [tenantId, basis, sample, templateId]);
  }

  /**
   * Задача, из которой делают шаблон: поля, чек-лист и теги.
   *
   * Читаем здесь, а не просим у модуля задач: нужны три коротких запроса, а связывать
   * ради них два модуля — плата больше пользы.
   *
   * Видимость проекта проверяем ТЕМ ЖЕ правилом, что и список проектов. Без неё шаблон
   * стал бы дырой: название и описание закрытой задачи утекали бы любому, кто знает её
   * номер, — достаточно «сохранить как шаблон» и посмотреть, что получилось.
   */
  async taskForTemplate(tenantId: string, taskId: string, viewer: { userId: string; role: string }): Promise<{
    title: string; description: string | null; priority: string | null;
    assignee_id: string | null; estimate_hours: string | null; requires_approval: boolean;
    deadline_at: string | null; project_id: string; checklist: string[]; labelIds: string[]; watcherIds: string[];
  } | null> {
    const task = await this.db.one<{
      title: string; description: string | null; priority: string | null;
      assignee_id: string | null; estimate_hours: string | null;
      requires_approval: boolean; deadline_at: string | null; project_id: string;
    }>(
      `SELECT t.title, t.description, t.priority, t.assignee_id::text, t.estimate_hours,
              COALESCE(t.requires_approval, TRUE) AS requires_approval, t.deadline_at, t.project_id::text
         FROM tasks t
         JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL
          AND ($3::boolean
               OR p.visibility = 'all'
               OR p.owner_user_id = $4::bigint
               OR EXISTS (SELECT 1 FROM project_members pm
                           WHERE pm.project_id = p.id AND pm.user_id = $4::bigint))`,
      [tenantId, taskId, viewer.role === 'owner' || viewer.role === 'manager', viewer.userId],
    );
    if (!task) return null;

    const checklist = (await this.db.many<{ text: string }>(
      `SELECT text FROM task_checklist_items
        WHERE tenant_id = $1 AND task_id = $2
        ORDER BY position, id`,
      [tenantId, taskId],
    )).map((r) => r.text);

    const labelIds = (await this.db.many<{ label_id: string }>(
      `SELECT label_id::text FROM task_labels WHERE tenant_id = $1 AND task_id = $2`,
      [tenantId, taskId],
    )).map((r) => String(r.label_id));

    const watcherIds = (await this.db.many<{ user_id: string }>(
      `SELECT user_id::text FROM task_participants WHERE tenant_id = $1 AND task_id = $2 AND role = 'watcher'`,
      [tenantId, taskId],
    )).map((r) => r.user_id);

    return { ...task, checklist, labelIds, watcherIds };
  }
}
