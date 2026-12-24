import { Injectable } from '@nestjs/common';
import { maskBodies } from '../../common/secrets';
import { hubItemVisibleSql, ProjectViewer, viewerParams } from '../../common/access/project-visibility';
import { realQuestion } from '../../common/text/question';
import { DbService } from '../../database/db.service';
import { DECISION_VISIBLE } from '../chat-analysis/chat-analysis.repository';
import { estimateCost } from '../ai/usage-catalog';
import { Added, dedupeFiles, namedIn } from './hub-rules';

export interface HubProjectRow {
  id: string; name: string; mission: string | null; audience: string | null; description: string | null;
  aliases: string[] | null; target_date: string | null; client_id: string | null; client_name: string | null;
  hub_librarian: boolean; owner_user_id: string | null; status: string;
  hub_librarian_hour?: number; hub_summary_to?: string | null;
}

export interface HubItemRow {
  id: string; project_id: string; section: string; kind: string; category: string | null; title: string;
  url: string | null; file_id: string | null; file_name: string | null; file_size?: string | null; file_type?: string | null; body: string | null; contact: any;
  pinned: boolean; sort_order: number; source: string; origin: any; run_id: string | null; trust?: 'standard' | 'off' | null; rules_count?: number;
  created_at: Date; created_by: string | null; created_by_name: string | null; removed_at: Date | null;
}

export interface HubMemberRow {
  user_id: string; name: string; avatar_file_id: string | null; role_title: string | null;
  responsibility: string | null; is_owner: boolean;
}

export interface HubDecisionRow {
  id: string; text: string; decided_at: Date; chat_id: string | null; meeting_id: string | null;
  source_message_id: string | null; source_sec: string | null; speaker: string | null;
  task_id?: string | null; project_id?: string | null;
}

export interface HubRunRow {
  id: string; project_id: string; run_date: string; trigger: string; status: string; added: Partial<Added>;
  used_model: boolean; error: string | null; started_at: Date; finished_at: Date | null; window_start: Date; window_end: Date;
}

/** Чаты проекта для библиотекаря: чат самого проекта и ОТКРЫТЫЕ группы/каналы, привязанные к нему. */
const PROJECT_CHAT = (c: string, p: string) => `(${c}.project_id = ${p}
  OR (${c}.linked_project_id = ${p} AND ${c}.is_private = FALSE AND ${c}.kind IN ('group', 'channel')))`;

/**
 * Чаты, по которым собирается итог дня (#5489 п. 2): чат проекта и любая привязанная к нему группа.
 * Все группы у нас закрытые, и прежнее условие «только открытые» не находило ни одной. Записи из
 * закрытой группы видят только её участники (hubItemVisibleSql).
 */
const DAY_CHAT = (c: string, p: string) => `(${c}.project_id = ${p} OR (${c}.linked_project_id = ${p} AND ${c}.kind IN ('group', 'channel')))`;

const ITEM_COLS = `i.id::text, i.project_id::text, i.section, i.kind, i.category, i.title, i.url, i.file_id::text,
  f.file_name, f.size_bytes::text AS file_size, f.content_type AS file_type, i.body, i.contact, i.pinned, i.sort_order, i.source, i.origin, i.run_id::text, i.created_at,
  i.created_by::text, cu.full_name AS created_by_name, i.removed_at, i.trust,
  (SELECT count(*)::int FROM hub_rules hr WHERE hr.item_id = i.id AND hr.status <> 'off') AS rules_count`;
const ITEM_FROM = `project_hub_items i
  LEFT JOIN files f ON f.id = i.file_id
  LEFT JOIN users cu ON cu.id = i.created_by`;

const RUN_COLS = `r.id::text, r.project_id::text, r.run_date::text, r.trigger, r.status, r.added, r.used_model, r.error,
  r.started_at, r.finished_at, r.window_start, r.window_end`;

/** Сумма добавленного прогоном — для бейджа: пустой прогон бейдж не зажигает. */
const ADDED_SUM = `(COALESCE((r.added->>'links')::int, 0) + COALESCE((r.added->>'files')::int, 0)
  + COALESCE((r.added->>'contacts')::int, 0) + COALESCE((r.added->>'notes')::int, 0)
  + COALESCE((r.added->>'decisions')::int, 0))`;

/**
 * Хранение Инфоцентра проекта (#4659). Права на проект проверяет сервис ДО любого
 * запроса сюда; решения дополнительно фильтруются по видимости встречи и чата —
 * в Хронике не должно быть того, чего человек не увидел бы в журнале решений.
 */
@Injectable()
export class ProjectHubRepository {
  constructor(private readonly db: DbService) {}

  project(tenantId: string, id: string): Promise<HubProjectRow | null> {
    return this.db.one<HubProjectRow>(
      `SELECT p.id::text, p.name, p.mission, p.audience, p.description, p.aliases, p.target_date::text,
              p.client_id::text, c.name AS client_name, p.hub_librarian, p.owner_user_id::text, p.status,
              p.hub_librarian_hour, p.hub_summary_to::text
         FROM projects p LEFT JOIN clients c ON c.id = p.client_id
        WHERE p.tenant_id = $1 AND p.id = $2`,
      [tenantId, id],
    );
  }

  async patchPassport(tenantId: string, id: string, p: { mission?: string | null; audience?: string | null; description?: string; hubLibrarian?: boolean; hubLibrarianHour?: number; hubSummaryTo?: string | null }): Promise<void> {
    const set: string[] = [];
    const vals: unknown[] = [tenantId, id];
    if (p.mission !== undefined) { vals.push(p.mission); set.push(`mission = $${vals.length}`); }
    if (p.audience !== undefined) { vals.push(p.audience); set.push(`audience = $${vals.length}`); }
    if (p.description !== undefined) { vals.push(p.description); set.push(`description = $${vals.length}`); }
    if (p.hubLibrarian !== undefined) { vals.push(p.hubLibrarian); set.push(`hub_librarian = $${vals.length}`); }
    if (p.hubLibrarianHour !== undefined) { vals.push(p.hubLibrarianHour); set.push(`hub_librarian_hour = $${vals.length}`); }
    if (p.hubSummaryTo !== undefined) { vals.push(p.hubSummaryTo); set.push(`hub_summary_to = $${vals.length}::bigint`); }
    if (!set.length) return;
    await this.db.query(`UPDATE projects SET ${set.join(', ')}, updated_at = now() WHERE tenant_id = $1 AND id = $2`, vals);
  }

  // ── записи ──

  async items(tenantId: string, projectId: string, userId: string): Promise<HubItemRow[]> {
    // тексты ТЗ в списке не показываются, а весят больше всего остального — читают их бот и поиск
    return dedupeFiles(await this.db.many<HubItemRow>(
      `SELECT ${ITEM_COLS.replace('i.body,', "CASE WHEN i.source = 'ai' AND i.category = 'spec' THEN NULL ELSE i.body END AS body,")} FROM ${ITEM_FROM}
        WHERE i.tenant_id = $1 AND i.project_id = $2 AND i.removed_at IS NULL AND ${hubItemVisibleSql('i', '$3')}
        ORDER BY i.pinned DESC, i.sort_order, i.created_at DESC, i.id DESC
        LIMIT 3000`,
      [tenantId, projectId, userId],
    ));
  }

  item(tenantId: string, projectId: string, id: string, userId: string): Promise<HubItemRow | null> {
    return this.db.one<HubItemRow>(
      `SELECT ${ITEM_COLS} FROM ${ITEM_FROM} WHERE i.tenant_id = $1 AND i.project_id = $2 AND i.id = $3 AND ${hubItemVisibleSql('i', '$4')}`,
      [tenantId, projectId, id, userId],
    );
  }

  /** Записи прогона — и убранные: окно «Что добавил ИИ» показывает их с пометкой. */
  runItems(tenantId: string, runId: string, userId: string): Promise<HubItemRow[]> {
    return this.db.many<HubItemRow>(
      `SELECT ${ITEM_COLS} FROM ${ITEM_FROM} WHERE i.tenant_id = $1 AND i.run_id = $2 AND ${hubItemVisibleSql('i', '$3')} ORDER BY i.id`,
      [tenantId, runId, userId],
    );
  }

  /** Новая запись. null — такая ссылка в Инфоцентре уже есть (уникальный индекс). */
  async insertItem(i: {
    tenantId: string; projectId: string; section: string; kind: string; category: string | null; title: string;
    url: string | null; fileId: string | null; body: string | null; contact: Record<string, unknown> | null;
    source: 'manual' | 'ai'; origin: Record<string, unknown> | null; runId: string | null; createdBy: string | null;
    /** Когда это появилось на самом деле: догруженное старое ТЗ не должно выглядеть «новым за вчера». */
    at?: Date | string | null;
  }): Promise<string | null> {
    // убранное человеком (или чисткой) ИИ не возвращает
    if (i.source === 'ai' && i.url && await this.db.one(
      `SELECT 1 AS x FROM project_hub_items WHERE tenant_id = $1 AND project_id = $2 AND url = $3 AND removed_at IS NOT NULL LIMIT 1`,
      [i.tenantId, i.projectId, i.url])) return null;
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO project_hub_items (tenant_id, project_id, section, kind, category, title, url, file_id, body, contact,
                                      source, origin, run_id, created_by, updated_by,
                                      created_at, sort_order)
       VALUES ($1,$2,$3::text,$4,$5,$6,$7,$8,$9,$10::jsonb,$11,$12::jsonb,$13,$14,$14, COALESCE($15::timestamptz, now()),
               (SELECT COALESCE(min(sort_order), 0) - 1 FROM project_hub_items WHERE project_id = $2 AND section = $3::text))
       ON CONFLICT (tenant_id, project_id, url) WHERE url IS NOT NULL AND removed_at IS NULL DO NOTHING
       RETURNING id::text`,
      [i.tenantId, i.projectId, i.section, i.kind, i.category, i.title, i.url, i.fileId, i.body,
        i.contact ? JSON.stringify(i.contact) : null, i.source, i.origin ? JSON.stringify(i.origin) : null, i.runId, i.createdBy, i.at ?? null],
    );
    return row?.id ?? null;
  }

  /** Правка человеком: ИИ-запись после неё — ручная, ИИ за неё больше не отвечает. */
  async updateItem(tenantId: string, projectId: string, id: string, userId: string, p: {
    title?: string; category?: string | null; url?: string | null; body?: string | null;
    contact?: Record<string, unknown> | null; pinned?: boolean; section?: string;
  }): Promise<boolean> {
    const set: string[] = [];
    const vals: unknown[] = [tenantId, projectId, id, userId];
    const put = (col: string, v: unknown, cast = '') => { vals.push(v); set.push(`${col} = $${vals.length}${cast}`); };
    if (p.title !== undefined) put('title', p.title);
    if (p.category !== undefined) put('category', p.category);
    if (p.url !== undefined) put('url', p.url);
    if (p.body !== undefined) put('body', p.body);
    if (p.contact !== undefined) put('contact', p.contact ? JSON.stringify(p.contact) : null, '::jsonb');
    if (p.pinned !== undefined) put('pinned', p.pinned);
    if (p.section !== undefined) put('section', p.section);
    if (!set.length) return true;
    const row = await this.db.one<{ id: string }>(
      `UPDATE project_hub_items SET ${set.join(', ')}, source = 'manual', updated_at = now(), updated_by = $4
        WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND removed_at IS NULL RETURNING id::text`,
      vals,
    );
    return !!row;
  }

  async removeItem(tenantId: string, projectId: string, id: string, userId: string): Promise<boolean> {
    const row = await this.db.one<{ id: string }>(
      `UPDATE project_hub_items SET removed_at = now(), removed_by = $4, updated_at = now()
        WHERE tenant_id = $1 AND project_id = $2 AND id = $3 AND removed_at IS NULL RETURNING id::text`,
      [tenantId, projectId, id, userId],
    );
    return !!row;
  }

  /** Есть ли активная запись с этой ссылкой (кроме `exceptId`) — для понятной ошибки до вставки. */
  async urlTaken(tenantId: string, projectId: string, url: string, exceptId: string | null = null): Promise<boolean> {
    const row = await this.db.one<{ id: string }>(
      `SELECT id::text FROM project_hub_items
        WHERE tenant_id = $1 AND project_id = $2 AND url = $3 AND removed_at IS NULL
          AND ($4::bigint IS NULL OR id <> $4::bigint) LIMIT 1`,
      [tenantId, projectId, url, exceptId],
    );
    return !!row;
  }

  /** Файл можно положить в Инфоцентр, только если он загружен именно для этого проекта. */
  hubFile(tenantId: string, projectId: string, fileId: string): Promise<{ id: string; file_name: string } | null> {
    return this.db.one(
      `SELECT id::text, file_name FROM files
        WHERE tenant_id = $1 AND id = $3 AND owner_kind = 'project_hub' AND owner_id = $2`,
      [tenantId, projectId, fileId],
    );
  }

  /** Всё, что ИИ уже видел в проекте — и убранное людьми: убранное утром не возвращается. */
  async known(tenantId: string, projectId: string): Promise<{ urls: Set<string>; fileIds: Set<string>; contacts: Set<string> }> {
    const rows = await this.db.many<{ url: string | null; file_id: string | null; name: string | null }>(
      `SELECT url, file_id::text, lower(contact->>'name') AS name FROM project_hub_items
        WHERE tenant_id = $1 AND project_id = $2`,
      [tenantId, projectId],
    );
    return {
      urls: new Set(rows.map((r) => r.url).filter((x): x is string => !!x)),
      fileIds: new Set(rows.map((r) => r.file_id).filter((x): x is string => !!x)),
      contacts: new Set(rows.map((r) => r.name).filter((x): x is string => !!x)),
    };
  }

  // ── команда ──

  /** Ответственный и участники проекта с ролью и ответственностью; ответственный — первым. */
  members(tenantId: string, projectId: string): Promise<HubMemberRow[]> {
    return this.db.many<HubMemberRow>(
      `SELECT u.id::text AS user_id, u.full_name AS name, u.avatar_file_id::text,
              pm.role_title, pm.responsibility, (p.owner_user_id = u.id) AS is_owner
         FROM projects p
         JOIN users u ON u.tenant_id = p.tenant_id
                     AND (u.id = p.owner_user_id
                          OR EXISTS (SELECT 1 FROM project_members x WHERE x.project_id = p.id AND x.user_id = u.id))
         LEFT JOIN project_members pm ON pm.project_id = p.id AND pm.user_id = u.id
        WHERE p.tenant_id = $1 AND p.id = $2 AND u.is_active
        ORDER BY (p.owner_user_id = u.id) DESC NULLS LAST, u.full_name`,
      [tenantId, projectId],
    );
  }

  /**
   * Роль и ответственность участника. Ответственного за проект, которого нет в списке
   * участников, добавляем строкой: доступа это ему не прибавляет — он и так видит проект.
   */
  async setMember(tenantId: string, projectId: string, userId: string, p: { roleTitle?: string | null; responsibility?: string | null }): Promise<boolean> {
    const ok = await this.db.one<{ ok: boolean }>(
      `SELECT (p.owner_user_id = $3::bigint
               OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $3::bigint)) AS ok
         FROM projects p WHERE p.tenant_id = $1 AND p.id = $2`,
      [tenantId, projectId, userId],
    );
    if (!ok?.ok) return false;
    await this.db.query(
      `INSERT INTO project_members (tenant_id, project_id, user_id, role_title, responsibility)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (project_id, user_id) DO UPDATE SET
         role_title = CASE WHEN $6::boolean THEN EXCLUDED.role_title ELSE project_members.role_title END,
         responsibility = CASE WHEN $7::boolean THEN EXCLUDED.responsibility ELSE project_members.responsibility END`,
      [tenantId, projectId, userId, p.roleTitle ?? null, p.responsibility ?? null,
        p.roleTitle !== undefined, p.responsibility !== undefined],
    );
    return true;
  }

  // ── решения ──

  /**
   * Хроника — журнал решений проекта, только видимое зрителю (то же правило, что у
   * `/chat-analysis/decisions`): чат — участникам, встреча — как сама встреча.
   * Снятые и заменённые не показываем: Хроника — о действующих договорённостях.
   */
  async decisions(
    tenantId: string, viewer: ProjectViewer, projectId: string,
    o: { before?: string | null; limit?: number; from?: Date | null; to?: Date | null } = {},
  ): Promise<{ items: HubDecisionRow[]; total: number }> {
    const [, all, client] = viewerParams(viewer);
    // #5489 п. 4: и решения созвона, который лежит в Инфоцентре этого проекта, хотя сам записан на другой
    const where = `d.tenant_id = $1 AND (d.project_id = $5 OR (d.meeting_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM project_hub_items hi WHERE hi.project_id = $5 AND hi.category = 'meeting' AND hi.removed_at IS NULL
               AND hi.origin->>'meetingId' = d.meeting_id::text))) AND d.revoked_at IS NULL AND d.superseded_by IS NULL
          AND (d.chat_id IS NULL OR c.kind = 'project'
               OR EXISTS (SELECT 1 FROM chat_members cm WHERE cm.chat_id = c.id AND cm.user_id = $2::bigint))
          AND ${DECISION_VISIBLE('$3', '$4')}
          AND ($6::timestamptz IS NULL OR d.created_at >= $6::timestamptz)
          AND ($7::timestamptz IS NULL OR d.created_at < $7::timestamptz)`;
    const from = `decisions d LEFT JOIN chats c ON c.id = d.chat_id LEFT JOIN meetings mt ON mt.id = d.meeting_id`;
    const base = [tenantId, viewer.userId, all, client, projectId, o.from ?? null, o.to ?? null];
    const [items, total] = await Promise.all([
      this.db.many<HubDecisionRow>(
        `SELECT d.id::text, d.text, d.decided_at, d.chat_id::text, d.meeting_id::text, d.source_message_id::text,
                d.source_sec::text, d.speaker, d.task_id::text, d.project_id::text
           FROM ${from}
          WHERE ${where}
            AND ($8::bigint IS NULL OR (d.decided_at, d.id) < (SELECT b.decided_at, b.id FROM decisions b WHERE b.tenant_id = $1 AND b.id = $8::bigint))
          ORDER BY d.decided_at DESC, d.id DESC
          LIMIT $9`,
        [...base, o.before ?? null, Math.min(Math.max(o.limit ?? 20, 1), 100)],
      ),
      this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM ${from} WHERE ${where}`, base),
    ]);
    return { items, total: total?.n ?? 0 };
  }

  /** Сколько решений записано в проекте за окно — для «+N решений» в бейдже (без учёта зрителя). */
  async decisionsCount(tenantId: string, projectId: string, from: Date, to: Date): Promise<number> {
    const row = await this.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM decisions
        WHERE tenant_id = $1 AND project_id = $2 AND revoked_at IS NULL
          AND created_at >= $3 AND created_at < $4`,
      [tenantId, projectId, from, to],
    );
    return row?.n ?? 0;
  }

  // ── прогоны и бейдж ──

  /** Был ли уже первый сбор за месяц: без него Инфоцентр собирает историю, а не одни сутки. */
  async hadBackfill(tenantId: string, projectId: string): Promise<boolean> {
    const r = await this.db.one<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM hub_librarian_runs
                       WHERE tenant_id = $1 AND project_id = $2 AND status = 'done'
                         AND window_end - window_start >= interval '20 days') AS ok`,
      [tenantId, projectId],
    );
    return !!r?.ok;
  }

  lastRun(tenantId: string, projectId: string): Promise<HubRunRow | null> {
    return this.db.one<HubRunRow>(
      `SELECT ${RUN_COLS} FROM hub_librarian_runs r
        WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.status = 'done'
        ORDER BY r.id DESC LIMIT 1`,
      [tenantId, projectId],
    );
  }

  /** Последний прогон, который что-то добавил и который человек ещё не смотрел. */
  unseenRun(tenantId: string, projectId: string, userId: string): Promise<HubRunRow | null> {
    return this.db.one<HubRunRow>(
      `SELECT ${RUN_COLS} FROM hub_librarian_runs r
        WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.status = 'done' AND ${ADDED_SUM} > 0
          AND r.id > COALESCE((SELECT s.seen_run_id FROM hub_seen s WHERE s.user_id = $3 AND s.project_id = $2), 0)
        ORDER BY r.id DESC LIMIT 1`,
      [tenantId, projectId, userId],
    );
  }

  run(tenantId: string, projectId: string, runId: string): Promise<HubRunRow | null> {
    return this.db.one<HubRunRow>(
      `SELECT ${RUN_COLS} FROM hub_librarian_runs r WHERE r.tenant_id = $1 AND r.project_id = $2 AND r.id = $3`,
      [tenantId, projectId, runId],
    );
  }

  /** Бейдж гаснет: отметка не откатывается назад, если открыли старый прогон. */
  async markSeen(tenantId: string, userId: string, projectId: string, runId: string): Promise<void> {
    await this.db.query(
      `INSERT INTO hub_seen (tenant_id, user_id, project_id, seen_run_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (user_id, project_id) DO UPDATE
         SET seen_run_id = GREATEST(hub_seen.seen_run_id, EXCLUDED.seen_run_id), seen_at = now()`,
      [tenantId, userId, projectId, runId],
    );
  }

  /**
   * Проекты, которым пора утренний прогон: у компании наступило 8 утра, сегодня прогона
   * не было, проект живой, библиотекарь не выключен. #5339: каждое утро, даже без новостей за
   * сутки, — журнал видит, что обход прошёл (сводку без новостей не шлём).
   */
  dueProjects(now: Date, hour = 8): Promise<{ tenant_id: string; project_id: string; local_date: string }[]> {
    const local = `(($1::timestamptz) AT TIME ZONE COALESCE(t.timezone, 'Europe/Moscow'))`;
    return this.db.many(
      `SELECT p.tenant_id::text, p.id::text AS project_id, ${local}::date::text AS local_date
         FROM projects p JOIN tenants t ON t.id = p.tenant_id
        WHERE p.status <> 'archived' AND p.hub_librarian
          AND EXTRACT(HOUR FROM ${local}) >= COALESCE(p.hub_librarian_hour, $2)
          AND NOT EXISTS (SELECT 1 FROM hub_librarian_runs r
                           WHERE r.project_id = p.id AND r.trigger = 'auto' AND r.run_date = ${local}::date)
        ORDER BY p.tenant_id, p.id
        LIMIT 500`,
      [now, hour],
    );
  }

  /** Занять утро проекта ДО работы. null — его уже занял другой экземпляр или тик. */
  async claimAuto(tenantId: string, projectId: string, localDate: string, from: Date, to: Date): Promise<string | null> {
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO hub_librarian_runs (tenant_id, project_id, run_date, trigger, window_start, window_end)
       VALUES ($1, $2, $3::date, 'auto', $4, $5)
       ON CONFLICT (tenant_id, project_id, run_date) WHERE trigger = 'auto' DO NOTHING
       RETURNING id::text`,
      [tenantId, projectId, localDate, from, to],
    );
    return row?.id ?? null;
  }

  /** Ручной прогон. null — прогон по проекту уже идёт (двойное нажатие, утренний тик). */
  async startManual(tenantId: string, projectId: string, userId: string, from: Date, to: Date): Promise<string | null> {
    return this.db.withTransaction(async (c) => {
      // замок на проект: два нажатия подряд не запустят два прогона
      await c.query(`SELECT 1 FROM projects WHERE id = $1 FOR UPDATE`, [projectId]);
      const busy = (await c.query(
        `SELECT 1 FROM hub_librarian_runs WHERE project_id = $1 AND status = 'running'
            AND started_at > now() - interval '10 minutes' LIMIT 1`,
        [projectId],
      )).rows[0];
      if (busy) return null;
      const row = (await c.query(
        `INSERT INTO hub_librarian_runs (tenant_id, project_id, run_date, trigger, requested_by, window_start, window_end)
         VALUES ($1, $2, (($5::timestamptz) AT TIME ZONE COALESCE((SELECT timezone FROM tenants WHERE id = $1), 'Europe/Moscow'))::date,
                 'manual', $3, $4, $5)
         RETURNING id::text`,
        [tenantId, projectId, userId, from, to],
      )).rows[0];
      return row ? String(row.id) : null;
    });
  }

  async finishRun(runId: string, o: { status: 'done' | 'failed' | 'skipped'; added: Added; usedModel: boolean; error?: string | null }): Promise<void> {
    await this.db.query(
      `UPDATE hub_librarian_runs SET status = $2, added = $3::jsonb, used_model = $4, error = $5, finished_at = now()
        WHERE id = $1`,
      [runId, o.status, JSON.stringify(o.added), o.usedModel, o.error ?? null],
    );
  }

  // ── сбор событий за сутки (только этот проект) ──

  /** Сообщения людей в чатах проекта со ссылками или файлами. */
  chatFinds(tenantId: string, projectId: string, from: Date, to: Date): Promise<{
    id: string; chat_id: string; body: string | null; author: string | null;
    files: { id: string; name: string; contentType: string | null }[];
  }[]> {
    return this.db.many(
      `SELECT m.id::text, m.chat_id::text, m.body, u.full_name AS author,
              COALESCE((SELECT json_agg(json_build_object('id', f.id::text, 'name', f.file_name, 'contentType', f.content_type)
                                        ORDER BY mf.position)
                          FROM chat_message_files mf JOIN files f ON f.id = mf.file_id
                         WHERE mf.message_id = m.id), '[]'::json) AS files
         FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
         LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND ${PROJECT_CHAT('c', '$2::bigint')}
          AND m.created_at >= $3 AND m.created_at < $4
          AND m.deleted_at IS NULL AND NOT m.is_ai
          AND (m.body ~* '(https?://|www\\.)' OR EXISTS (SELECT 1 FROM chat_message_files mf WHERE mf.message_id = m.id))
        ORDER BY m.id
        LIMIT 300`,
      [tenantId, projectId, from, to],
    ).then(maskBodies); // #4902, п. 13: библиотекарю — без паролей
  }

  /** Созвоны проекта за сутки — сводка и решения (для модели и подсчёта). */
  meetings(tenantId: string, projectId: string, from: Date, to: Date): Promise<{
    id: string; title: string; summary: string | null; decisions: unknown;
  }[]> {
    return this.db.many(
      `SELECT m.id::text, m.title, s.summary, s.decisions
         FROM meetings m
         LEFT JOIN meeting_summaries s ON s.meeting_id = m.id
         LEFT JOIN chats c ON c.id = m.chat_id
        WHERE m.tenant_id = $1 AND m.status = 'done'
          AND (m.project_id = $2 OR (m.project_id IS NULL AND c.id IS NOT NULL AND ${PROJECT_CHAT('c', '$2::bigint')}) OR EXISTS (SELECT 1 FROM project_hub_items hi WHERE hi.project_id = $2 AND hi.category = 'meeting' AND hi.removed_at IS NULL AND hi.origin->>'meetingId' = m.id::text))
          AND COALESCE(m.happened_at, m.created_at) >= $3 AND COALESCE(m.happened_at, m.created_at) < $4
        ORDER BY m.id
        LIMIT 20`,
      [tenantId, projectId, from, to],
    );
  }

  /**
   * Задачи проекта, которые за окно создали, меняли или закрыли: описание, вложения и
   * комментарии людей с файлами. Раньше брали только закрытые — а ТЗ и макеты лежат
   * как раз в описаниях и вложениях открытых задач, и Инфоцентр оставался пустым.
   */
  tasks(tenantId: string, projectId: string, from: Date, to: Date): Promise<{
    id: string; title: string; description: string | null; created_at: Date;
    files: { id: string; name: string; contentType: string | null }[];
    comments: { id: string; body: string | null; files: { id: string; name: string; contentType: string | null }[] }[];
  }[]> {
    return this.db.many(
      `SELECT t.id::text, t.title, t.description, t.created_at,
              COALESCE((SELECT json_agg(json_build_object('id', f.id::text, 'name', f.file_name, 'contentType', f.content_type) ORDER BY f.id)
                          FROM task_attachments ta JOIN files f ON f.id = ta.file_id
                         WHERE ta.task_id = t.id), '[]'::json) AS files,
              COALESCE((SELECT json_agg(json_build_object('id', x.id::text, 'body', x.body, 'files', x.files) ORDER BY x.id)
                          FROM (SELECT c.id, c.body,
                                       COALESCE((SELECT json_agg(json_build_object('id', f.id::text, 'name', f.file_name, 'contentType', f.content_type)
                                                                 ORDER BY cf.position)
                                                   FROM task_comment_files cf JOIN files f ON f.id = cf.file_id
                                                  WHERE cf.comment_id = c.id), '[]'::json) AS files
                                  FROM task_comments c
                                 WHERE c.task_id = t.id AND NOT c.is_ai AND NOT COALESCE(c.is_system, FALSE)
                                 ORDER BY c.id DESC LIMIT 50) x), '[]'::json) AS comments
         FROM tasks t
        WHERE t.tenant_id = $1 AND t.project_id = $2 AND t.deleted_at IS NULL
          AND ((t.created_at >= $3 AND t.created_at < $4) OR (t.updated_at >= $3 AND t.updated_at < $4)
               OR (t.closed_at >= $3 AND t.closed_at < $4))
        ORDER BY t.id DESC
        LIMIT 200`,
      [tenantId, projectId, from, to],
    );
  }

  // ── быстрый проход (#4801): ТЗ и созвоны — в Инфоцентр сразу, а не утром ──

  /** Проекты с задачами, которые завели или меняли за окно (библиотекарь включён). */
  touchedProjects(from: Date, to: Date): Promise<{ tenant_id: string; project_id: string }[]> {
    return this.db.many(
      `SELECT DISTINCT t.tenant_id::text, t.project_id::text
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE p.hub_librarian AND p.status <> 'archived' AND t.deleted_at IS NULL
          AND ((t.created_at >= $1 AND t.created_at < $2) OR (t.updated_at >= $1 AND t.updated_at < $2))
        LIMIT 200`,
      [from, to],
    );
  }

  /**
   * Созвоны с готовыми итогами за окно и их проект: указан у созвона, чат созвона —
   * проектный, или задачи из созвона ставились в проект (большинством).
   */
  summarizedMeetings(from: Date, to: Date): Promise<{
    tenant_id: string; id: string; title: string; at: Date; summary: string; decisions: unknown; project_id: string | null; created_by: string | null;
    task_projects: string[]; draft_projects: string[];
  }[]> {
    // проекты поручений: сначала где их больше, при равенстве — где больше работает автор созвона
    const byDrafts = (having: string) => `ARRAY(SELECT x.pid::text FROM (
                SELECT COALESCE(t.project_id, d.project_id) AS pid, count(*) AS n, count(t.id) AS made
                  FROM meeting_task_drafts d LEFT JOIN tasks t ON t.id = d.task_id AND t.deleted_at IS NULL
                 WHERE d.meeting_id = m.id AND COALESCE(t.project_id, d.project_id) IS NOT NULL
                 GROUP BY 1) x
               WHERE ${having}
               ORDER BY x.n DESC, (SELECT count(*) FROM tasks ct WHERE ct.project_id = x.pid AND ct.updated_at > now() - interval '30 days'
                                      AND (ct.created_by = m.created_by OR ct.assignee_id = m.created_by)) DESC)`;
    return this.db.many(
      `SELECT m.tenant_id::text, m.id::text, m.title, COALESCE(m.happened_at, m.created_at) AS at, s.summary, s.decisions, m.created_by::text,
              COALESCE(m.project_id,
                       (SELECT CASE WHEN c.project_id IS NOT NULL THEN c.project_id
                                    WHEN c.is_private = FALSE AND c.kind IN ('group', 'channel') THEN c.linked_project_id END
                          FROM chats c WHERE c.id = m.chat_id))::text AS project_id,
              ${byDrafts('x.made > 0')} AS task_projects, ${byDrafts('TRUE')} AS draft_projects
         FROM meeting_summaries s JOIN meetings m ON m.id = s.meeting_id
        WHERE s.created_at >= $1 AND s.created_at < $2 AND m.status = 'done'
        ORDER BY s.created_at
        LIMIT 200`,
      [from, to],
    );
  }

  /** Один созвон с итогами (#5338: проект выбрали вручную — сразу в Инфоцентр). */
  summarizedMeeting(tenantId: string, meetingId: string) {
    return this.db.one<{ tenant_id: string; id: string; title: string; at: Date; summary: string; decisions: unknown; project_id: string | null; created_by: string | null }>(
      `SELECT m.tenant_id::text, m.id::text, m.title, COALESCE(m.happened_at, m.created_at) AS at, s.summary, s.decisions,
              m.project_id::text, m.created_by::text
         FROM meetings m JOIN meeting_summaries s ON s.meeting_id = m.id
        WHERE m.tenant_id = $1 AND m.id = $2 AND m.status = 'done'`,
      [tenantId, meetingId],
    );
  }

  /** Решения созвона без проекта — в проект созвона: тогда они видны в Хронике. */
  async linkMeetingDecisions(tenantId: string, meetingId: string, projectId: string): Promise<number> {
    const r = await this.db.query(
      `UPDATE decisions SET project_id = $3 WHERE tenant_id = $1 AND meeting_id = $2 AND project_id IS NULL`,
      [tenantId, meetingId, projectId],
    );
    return r.rowCount ?? 0;
  }

  /** Ссылки на Google-документы в Инфоцентре за последние дни — перечитать их текст. */
  recentGoogleItems(days: number): Promise<{ tenant_id: string; id: string }[]> {
    return this.db.many(
      `SELECT i.tenant_id::text, i.id::text FROM project_hub_items i
        WHERE i.removed_at IS NULL AND (i.url LIKE 'https://docs.google.com/%' OR (i.url IS NOT NULL AND i.category = 'doc'))
          AND i.created_at > now() - make_interval(days => $1)
        ORDER BY i.id DESC LIMIT 500`,
      [days],
    );
  }

  /** Домены сайта проекта из паспорта: ссылки на них — свои, не «знания». */
  async projectSites(tenantId: string, projectId: string): Promise<string[]> {
    const rows = await this.db.many<{ url: string }>(
      `SELECT url FROM project_hub_items
        WHERE tenant_id = $1 AND project_id = $2 AND removed_at IS NULL AND section = 'passport'
          AND category IN ('site', 'app', 'admin') AND url IS NOT NULL`,
      [tenantId, projectId],
    );
    return rows.map((r) => r.url);
  }

  /**
   * Расход библиотекаря за месяц — для потолка. `cost_estimate` у текстовых моделей
   * нулевой (его пишут только за распознавание речи), поэтому цену считаем по токенам,
   * как отчёт о расходах.
   */
  async spentThisMonth(tenantId: string, feature = 'hub_librarian'): Promise<number> {
    const rows = await this.db.many<{ model: string; inp: string; out: string; usd: string }>(
      `SELECT model, SUM(input_tokens)::text AS inp, SUM(output_tokens)::text AS out, SUM(cost_estimate)::text AS usd
         FROM ai_usage
        WHERE tenant_id = $1 AND feature = $2 AND created_at >= date_trunc('month', now())
        GROUP BY model`,
      [tenantId, feature],
    );
    return rows.reduce((sum, r) => sum + Math.max(Number(r.usd) || 0, estimateCost(r.model, Number(r.inp) || 0, Number(r.out) || 0)), 0);
  }

  // ── #5338: ТЗ открытых задач, вопросы и ответы, итоги чатов, решения из задач ──

  /**
   * ТЗ задачи по ссылке на задачу: новая запись или новая версия поверх старой (запись ИИ, которую
   * человек не правил). Возвращает id и было ли изменение.
   */
  async upsertAiItem(i: {
    tenantId: string; projectId: string; category: string; title: string; url: string; body: string | null;
    origin: Record<string, unknown>; runId?: string | null; at?: Date | string | null;
  }): Promise<{ id: string; changed: boolean } | null> {
    const upd = await this.db.one<{ id: string; changed: boolean }>(
      `UPDATE project_hub_items SET title = $4, body = $5, updated_at = now()
        WHERE tenant_id = $1 AND project_id = $2 AND url = $3 AND removed_at IS NULL AND source = 'ai'
          AND (title IS DISTINCT FROM $4 OR body IS DISTINCT FROM $5)
        RETURNING id::text, TRUE AS changed`,
      [i.tenantId, i.projectId, i.url, i.title.slice(0, 200), i.body],
    );
    if (upd) return upd;
    const id = await this.insertItem({
      tenantId: i.tenantId, projectId: i.projectId, section: 'knowledge', kind: 'link', category: i.category,
      title: i.title.slice(0, 200), url: i.url, fileId: null, body: i.body, contact: null, source: 'ai',
      origin: i.origin, runId: i.runId ?? null, createdBy: null, at: i.at ?? null,
    });
    return id ? { id, changed: true } : null;
  }

  /** Открытые задачи проекта за последние дни — догрузить их ТЗ в Инфоцентр (первый проход). */
  openTasksSince(days: number): Promise<{ tenant_id: string; project_id: string; id: string; title: string; description: string | null; created_at: Date }[]> {
    return this.db.many(
      `SELECT t.tenant_id::text, t.project_id::text, t.id::text, t.title, t.description, t.created_at
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE p.hub_librarian AND p.status <> 'archived' AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND t.created_at > now() - make_interval(days => $1) AND length(COALESCE(t.description, '')) >= 200
        ORDER BY t.id DESC LIMIT 1000`,
      [days],
    );
  }

  /**
   * Кандидаты в «Вопросы и ответы»: комментарий с «?» и до пяти ответов других людей после него
   * (последний — в окне). Какой из них — ответ по существу, решает правило (common/text/question).
   */
  qaPairs(tenantId: string | null, projectId: string | null, from: Date, to: Date) {
    return this.db.many<{
      tenant_id: string; project_id: string; task_id: string; title: string; q_id: string; q_author: string; question: string;
      answers: { author: string; body: string; at: string }[];
    }>(
      `SELECT t.tenant_id::text, t.project_id::text, t.id::text AS task_id, t.title, q.id::text AS q_id, qu.full_name AS q_author,
              q.body AS question, a.answers
         FROM task_comments q
         JOIN tasks t ON t.id = q.task_id
         JOIN projects p ON p.id = t.project_id
         JOIN LATERAL (SELECT json_agg(json_build_object('author', x.full_name, 'body', x.body, 'at', x.created_at) ORDER BY x.created_at) AS answers,
                              max(x.created_at) AS last_at
                         FROM (SELECT c.body, c.created_at, cu.full_name FROM task_comments c JOIN users cu ON cu.id = c.author_id
                        WHERE c.task_id = q.task_id AND c.created_at > q.created_at AND c.author_id <> q.author_id AND c.created_at < q.created_at + interval '30 days'
                          AND NOT c.is_ai AND NOT COALESCE(c.is_system, FALSE) AND length(COALESCE(c.body, '')) >= 2
                        ORDER BY c.created_at LIMIT 5) x) a ON a.last_at IS NOT NULL
         JOIN users qu ON qu.id = q.author_id
        WHERE ($1::bigint IS NULL OR t.tenant_id = $1::bigint) AND ($2::bigint IS NULL OR t.project_id = $2::bigint)
          AND p.hub_librarian AND p.status <> 'archived' AND t.deleted_at IS NULL
          AND NOT q.is_ai AND NOT COALESCE(q.is_system, FALSE)
          AND q.body LIKE '%?%' AND length(q.body) BETWEEN 8 AND 1500
          AND a.last_at >= $3 AND a.last_at < $4
        ORDER BY a.last_at DESC
        LIMIT 500`,
      [tenantId, projectId, from, to],
    );
  }

  /** Записи «Вопросы и ответы», собранные прежними правилами, — на перепроверку (#5489 п. 3). */
  aiQaItems(): Promise<{ tenant_id: string; project_id: string; id: string; q_body: string | null; body: string | null }[]> {
    return this.db.many(
      `SELECT i.tenant_id::text, i.project_id::text, i.id::text, c.body AS q_body, i.body
         FROM project_hub_items i LEFT JOIN task_comments c ON c.id = (i.origin->>'id')::bigint
        WHERE i.category = 'qa' AND i.source = 'ai' AND i.origin->>'type' = 'task_comment' AND i.removed_at IS NULL
          AND i.updated_by IS NULL AND NOT i.pinned
        ORDER BY i.id DESC LIMIT 1000`, []);
  }

  /** Библиотекарь сам убирает свою ошибочную запись (мягко, как человек кнопкой «Убрать»). */
  async hideAiItem(id: string): Promise<void> {
    await this.db.query(`UPDATE project_hub_items SET removed_at = now(), updated_at = now() WHERE id = $1 AND source = 'ai' AND removed_at IS NULL`, [id]);
  }

  /** Проекты с рабочими чатами — для первого прохода после запуска. */
  projectsWithChats(): Promise<{ tenant_id: string; project_id: string }[]> {
    return this.db.many(
      `SELECT DISTINCT p.tenant_id::text, p.id::text AS project_id
         FROM projects p JOIN chats c ON ${DAY_CHAT('c', 'p.id')} AND c.tenant_id = p.tenant_id
        WHERE p.hub_librarian AND p.status <> 'archived'
          AND EXISTS (SELECT 1 FROM chat_messages m WHERE m.chat_id = c.id AND m.created_at > now() - interval '30 days')
        LIMIT 200`, []);
  }

  /**
   * Законченные дни рабочих чатов без итога (#5489 п. 2, #5524: писал хоть один человек — итог есть): по каждому чату — пять последних дней с
   * перепиской за месяц, а дальше только новые дни (раньше уже собранного не возвращаемся).
   */
  chatDaysToSum(tenantId: string, projectId: string, minMessages = 1): Promise<{ chat_id: string; title: string | null; is_private: boolean; day: string; from: Date; to: Date; n: number }[]> {
    return this.db.many(
      `SELECT * FROM (
         SELECT c.id::text AS chat_id, c.title, (c.is_private AND c.kind <> 'project') AS is_private, x.day::text AS day,
                (x.day::timestamp AT TIME ZONE 'Europe/Moscow') AS "from", ((x.day + 1)::timestamp AT TIME ZONE 'Europe/Moscow') AS "to", x.n,
                row_number() OVER (PARTITION BY c.id ORDER BY x.day DESC) AS rn
           FROM chats c
           JOIN LATERAL (SELECT (m.created_at AT TIME ZONE 'Europe/Moscow')::date AS day, count(*)::int AS n
                           FROM chat_messages m
                          WHERE m.chat_id = c.id AND m.deleted_at IS NULL AND NOT m.is_ai AND m.created_at > now() - interval '30 days'
                          GROUP BY 1 HAVING count(*) >= $3) x ON TRUE
          WHERE c.tenant_id = $1 AND ${DAY_CHAT('c', '$2::bigint')}
            AND x.day < (now() AT TIME ZONE 'Europe/Moscow')::date
            AND x.day > COALESCE((SELECT max(h.day) FROM hub_chat_days h WHERE h.chat_id = c.id AND h.project_id = $2::bigint), '-infinity'::date)) q
        WHERE rn <= 5 ORDER BY chat_id, day`,
      [tenantId, projectId, minMessages]);
  }

  /** Занять день чата: два экземпляра (и повторный запуск) итог дважды не соберут. */
  async claimChatDay(chatId: string, projectId: string, day: string): Promise<boolean> {
    const r = await this.db.query(`INSERT INTO hub_chat_days (chat_id, project_id, day) VALUES ($1, $2, $3::date) ON CONFLICT DO NOTHING`, [chatId, projectId, day]);
    return (r.rowCount ?? 0) > 0;
  }

  async releaseChatDay(chatId: string, projectId: string, day: string): Promise<void> {
    await this.db.query(`DELETE FROM hub_chat_days WHERE chat_id = $1 AND project_id = $2 AND day = $3::date`, [chatId, projectId, day]);
  }

  /** Переписка дня для итога: люди, без бота; пароли и ключи скрыты. */
  chatDayMessages(chatId: string, from: Date, to: Date): Promise<{ id: string; author_id: string; author: string; body: string; at: Date }[]> {
    return this.db.many<{ id: string; author_id: string; author: string; body: string; at: Date }>(
      `SELECT m.id::text, m.author_id::text, u.full_name AS author, COALESCE(NULLIF(m.body, ''), m.transcript, '') AS body, m.created_at AS at
         FROM chat_messages m JOIN users u ON u.id = m.author_id
        WHERE m.chat_id = $1 AND m.created_at >= $2 AND m.created_at < $3 AND m.deleted_at IS NULL AND NOT m.is_ai
        ORDER BY m.id LIMIT 400`, [chatId, from, to]).then(maskBodies);
  }

  /** Решение из чата (#5489 п. 4): со ссылкой на сообщение; отклонённое человеком не возвращаем. */
  async insertChatDecision(d: { tenantId: string; projectId: string; chatId: string; messageId: string; authorId: string; text: string; at: Date }): Promise<boolean> {
    const r = await this.db.query(
      `INSERT INTO decisions (tenant_id, project_id, chat_id, source_message_id, text, participants, decided_at, created_by)
       SELECT $1, $2, $3::bigint, $4::bigint, $5, ARRAY[$6::bigint], $7, $6::bigint
        WHERE NOT EXISTS (SELECT 1 FROM decisions x WHERE x.source_message_id = $4::bigint)
          AND NOT EXISTS (SELECT 1 FROM chat_decision_candidates k WHERE k.message_id = $4::bigint AND k.status = 'rejected')`,
      [d.tenantId, d.projectId, d.chatId, d.messageId, d.text.slice(0, 1000), d.authorId, d.at]);
    return (r.rowCount ?? 0) > 0;
  }

  /** Что решили и что поручили в чате за окно: решения, договорённости Ловца, задачи из сообщений. */
  async chatDay(tenantId: string, chatId: string, from: Date, to: Date) {
    const [decided, agreed] = await Promise.all([
      this.db.many<{ text: string }>(
        `SELECT text FROM decisions WHERE tenant_id = $1 AND chat_id = $2 AND revoked_at IS NULL
            AND decided_at >= $3 AND decided_at < $4 ORDER BY decided_at LIMIT 15`, [tenantId, chatId, from, to]),
      this.db.many<{ title: string; who: string | null; due_at: Date | null; status: string }>(
        `SELECT f.title, u.full_name AS who, f.due_at, f.status
           FROM ai_facts f LEFT JOIN users u ON u.id = f.assignee_id
          WHERE f.tenant_id = $1 AND f.chat_id = $2 AND f.created_at >= $3 AND f.created_at < $4
            AND f.status <> 'dismissed'
          ORDER BY f.created_at LIMIT 20`, [tenantId, chatId, from, to]).catch(() => [] as { title: string; who: string | null; due_at: Date | null; status: string }[]),
    ]);
    return { decided: decided.map((d) => d.text), agreed };
  }

  /** Решение из задачи (#5338 п. 5): комментарий участника «решили / согласовано / итог: …». */
  taskDecisionCandidates(from: Date, to: Date) {
    return this.db.many<{ tenant_id: string; project_id: string; task_id: string; comment_id: string; author_id: string; body: string; at: Date }>(
      `SELECT t.tenant_id::text, t.project_id::text, t.id::text AS task_id, c.id::text AS comment_id, c.author_id::text, c.body, c.created_at AS at
         FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN projects p ON p.id = t.project_id
        WHERE c.created_at >= $1 AND c.created_at < $2 AND p.hub_librarian AND t.deleted_at IS NULL
          AND NOT c.is_ai AND NOT COALESCE(c.is_system, FALSE)
          AND c.body ~* '(решили|решено|договорились|утвердили|утверждаю|согласован|итог\\s*:|решение\\s*:|делаем так|отменяется|оставляем|не делаем|не будем делать)'
          AND length(c.body) BETWEEN 10 AND 8000
          AND NOT EXISTS (SELECT 1 FROM decisions d WHERE d.task_id = t.id AND date_trunc('milliseconds', d.decided_at) = date_trunc('milliseconds', c.created_at))
        ORDER BY c.id LIMIT 200`,
      [from, to],
    );
  }

  async insertTaskDecision(d: { tenantId: string; projectId: string; taskId: string; commentId: string; authorId: string; text: string; at: Date }) {
    await this.db.query(
      `INSERT INTO decisions (tenant_id, project_id, task_id, text, details, participants, decided_at, created_by)
       SELECT $1, $2, $3::bigint, $4::text, $7::text, ARRAY[$5::bigint], $6, $5::bigint
        WHERE NOT EXISTS (SELECT 1 FROM decisions x WHERE x.task_id = $3::bigint AND x.text = $4::text)`,
      [d.tenantId, d.projectId, d.taskId, d.text.slice(0, 1000), d.authorId, d.at, `Из задачи #${d.taskId}`],
    );
  }

  /** Проекты, чьё название прямо звучит в названии или итогах созвона (#5489 п. 1). */
  async namedProjects(tenantId: string, text: string): Promise<string[]> {
    const rows = await this.db.many<{ id: string; name: string }>(
      `SELECT id::text, name FROM projects WHERE tenant_id = $1 AND status <> 'archived' AND hub_librarian AND length(btrim(name)) >= 4`, [tenantId]);
    return namedIn(rows, text);
  }

  /** Решения, взятые библиотекарем из комментариев задач, — на перепроверку текущими правилами. */
  taskDecisions(): Promise<{ id: string; tenant_id: string; project_id: string; task_id: string; text: string; body: string }[]> {
    return this.db.many(
      `SELECT d.id::text, d.tenant_id::text, d.project_id::text, d.task_id::text, d.text, c.body
         FROM decisions d JOIN task_comments c ON c.task_id = d.task_id 
          -- время решения записано с точностью до миллисекунд, у комментария — до микросекунд
          AND date_trunc('milliseconds', c.created_at) = date_trunc('milliseconds', d.decided_at)
        WHERE d.details = 'Из задачи #' || d.task_id AND d.source_message_id IS NULL AND d.meeting_id IS NULL
          AND d.revoked_at IS NULL AND d.superseded_by IS NULL
        ORDER BY d.id LIMIT 1000`, []);
  }

  async dropTaskDecision(id: string): Promise<void> {
    await this.db.query(`UPDATE decisions SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
  }

  /** Созвон без проекта: проект, где создатель созвона больше всего работал за месяц. */
  async creatorProject(tenantId: string, userId: string): Promise<string | null> {
    const row = await this.db.one<{ project_id: string }>(
      `SELECT t.project_id::text FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE t.tenant_id = $1 AND (t.created_by = $2 OR t.assignee_id = $2) AND t.deleted_at IS NULL
          AND p.status <> 'archived' AND p.hub_librarian AND t.updated_at > now() - interval '30 days'
        GROUP BY t.project_id ORDER BY count(*) DESC LIMIT 1`,
      [tenantId, userId],
    );
    return row?.project_id ?? null;
  }

  // ── #5339: утренняя сводка руководителю ──

  /** Что этот прогон положил в Инфоцентр (без убранного) — для утренней сводки. */
  runAdded(runId: string, userId: string) {
    return this.db.many<{ id: string; title: string; body: string | null; url: string | null; kind: string; section: string; category: string | null }>(
      `SELECT i.id::text, i.title, i.body, i.url, i.kind, i.section, i.category FROM project_hub_items i
        WHERE i.run_id = $1 AND i.removed_at IS NULL AND ${hubItemVisibleSql('i', '$2')} ORDER BY i.id LIMIT 30`, [runId, userId]);
  }

  /** #5423 п. 4: что пришло за окно по источникам — файлы, созвоны, сообщения в чатах проекта. */
  async sourcesActivity(tenantId: string, projectId: string, from: Date, to: Date): Promise<{ files: number; meetings: number; messages: number; chats: number; meetingTitles: string[] }> {
    const r = await this.db.one<{ files: string; meetings: string[]; messages: string; chats: string }>(
      `SELECT
         (SELECT count(*) FROM chat_messages m JOIN chats c ON c.id = m.chat_id JOIN chat_message_files mf ON mf.message_id = m.id
           WHERE m.tenant_id = $1 AND ${PROJECT_CHAT('c', '$2::bigint')} AND m.created_at >= $3 AND m.created_at < $4 AND m.deleted_at IS NULL)
         + (SELECT count(*) FROM task_attachments a JOIN tasks t ON t.id = a.task_id
           WHERE t.tenant_id = $1 AND t.project_id = $2 AND a.created_at >= $3 AND a.created_at < $4) AS files,
         ARRAY(SELECT m.title FROM meetings m LEFT JOIN chats c ON c.id = m.chat_id
           WHERE m.tenant_id = $1 AND m.status = 'done'
             -- #5489 п. 1: и созвон без проекта, который библиотекарь положил в этот Инфоцентр
             AND (m.project_id = $2 OR (m.project_id IS NULL AND c.id IS NOT NULL AND ${PROJECT_CHAT('c', '$2::bigint')}) OR EXISTS (SELECT 1 FROM project_hub_items hi WHERE hi.project_id = $2 AND hi.category = 'meeting' AND hi.removed_at IS NULL AND hi.origin->>'meetingId' = m.id::text))
             AND COALESCE(m.happened_at, m.created_at) >= $3 AND COALESCE(m.happened_at, m.created_at) < $4 ORDER BY m.id) AS meetings,
         (SELECT count(*) FROM chat_messages m JOIN chats c ON c.id = m.chat_id
           WHERE m.tenant_id = $1 AND ${DAY_CHAT('c', '$2::bigint')} AND m.created_at >= $3 AND m.created_at < $4
             AND m.deleted_at IS NULL AND NOT m.is_ai) AS messages,
         (SELECT count(DISTINCT m.chat_id) FROM chat_messages m JOIN chats c ON c.id = m.chat_id
           WHERE m.tenant_id = $1 AND ${DAY_CHAT('c', '$2::bigint')} AND m.created_at >= $3 AND m.created_at < $4
             AND m.deleted_at IS NULL AND NOT m.is_ai) AS chats`,
      [tenantId, projectId, from, to],
    );
    return { files: Number(r?.files ?? 0), meetings: r?.meetings?.length ?? 0, meetingTitles: r?.meetings ?? [], messages: Number(r?.messages ?? 0), chats: Number(r?.chats ?? 0) };
  }

  /** Новые ТЗ и задачи за окно без исполнителя или без срока (открытые). */
  specsWithoutOwner(tenantId: string, projectId: string, from: Date) {
    return this.db.many<{ id: string; title: string; no_assignee: boolean; no_deadline: boolean }>(
      `SELECT id::text, title, assignee_id IS NULL AS no_assignee, deadline_at IS NULL AS no_deadline
         FROM tasks WHERE tenant_id = $1 AND project_id = $2 AND created_at >= $3 AND deleted_at IS NULL AND closed_at IS NULL
          AND (assignee_id IS NULL OR deadline_at IS NULL)
        ORDER BY id LIMIT 15`, [tenantId, projectId, from]);
  }

  /** Вопросы исполнителей без ответа: комментарий с «?» за окно, после которого в задаче никто не писал. */
  openQuestions(tenantId: string, projectId: string, from: Date) {
    return this.db.many<{ task_id: string; title: string; author: string; body: string }>(
      `SELECT t.id::text AS task_id, t.title, u.full_name AS author, c.body
         FROM task_comments c JOIN tasks t ON t.id = c.task_id JOIN users u ON u.id = c.author_id
        WHERE t.tenant_id = $1 AND t.project_id = $2 AND c.created_at >= $3 AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND c.body LIKE '%?%' AND NOT c.is_ai AND NOT COALESCE(c.is_system, FALSE)
          AND NOT EXISTS (SELECT 1 FROM task_comments n WHERE n.task_id = c.task_id AND n.created_at > c.created_at)
        ORDER BY c.created_at DESC LIMIT 60`, [tenantId, projectId, from])
      // #5489 п. 7: отчёт «Сделано…» с «?» внутри — не вопрос; показываем само предложение с вопросом
      .then((rows) => rows.flatMap((r) => { const q = realQuestion(r.body); return q ? [{ ...r, body: q }] : []; }).slice(0, 10));
  }

  markSummary(runId: string, userId: string) {
    return this.db.query(`UPDATE hub_librarian_runs SET summary_to = $2::bigint WHERE id = $1`, [runId, userId]);
  }

  /** Журнал обхода для консоли владельца: все пространства, свежие сверху. */
  runsLog(limit = 100) {
    return this.db.many<{ id: string; tenant: string; project: string; project_id: string; trigger: string; status: string; started_at: Date; finished_at: Date | null; added: unknown; used_model: boolean; error: string | null; summary_to: string | null }>(
      `SELECT r.id::text, t.name AS tenant, p.name AS project, p.id::text AS project_id, r.trigger, r.status, r.started_at, r.finished_at,
              r.added, r.used_model, r.error, r.summary_to::text
         FROM hub_librarian_runs r JOIN projects p ON p.id = r.project_id JOIN tenants t ON t.id = r.tenant_id
        ORDER BY r.started_at DESC LIMIT $1`, [Math.min(500, Math.max(1, limit))]);
  }

  roleOf(tenantId: string, userId: string): Promise<string | null> {
    return this.db.one<{ code: string }>(`SELECT r.code FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND u.id = $2`, [tenantId, userId])
      .then((r) => r?.code ?? null);
  }
}
