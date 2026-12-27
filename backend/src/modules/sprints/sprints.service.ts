import { nowIn, serverIsEn } from '../../common/time/human';
import { Injectable, Logger, OnModuleInit, Optional } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { ProjectsService } from '../projects/projects.service';
import { RealtimeService } from '../realtime/realtime.service';
import { onTaskCreated } from '../tasks/task-hooks';
import { stageSql } from '../tasks/responsibility';
import {
  addDays, average, burndown, Day, daysLeft, firstSprint, forecastLeft, isoWeek, loadTone, overlaps, plural, readiness,
  sameConclusion, sizeAdvice, sprintDays, sprintName, sprintRange, tempoFromClosed,
} from './sprint-rules';

export interface Viewer { tenantId: string; userId: string; role: string }

export interface SpaceRow {
  id: string; tenant_id: string; kind: 'project' | 'team'; project_id: string | null; title: string | null; project_ids: string[];
  duration_weeks: number; start_dow: number; start_time: string; name_template: string; auto_create: boolean;
  carry_over: 'next' | 'backlog' | 'ask'; planner_user_id: string | null; scrum: boolean; estimate_mode: 'points' | 'hours' | 'none';
  scale: number[]; product_owner_id: string | null; scrum_master_id: string | null; standup_enabled: boolean; standup_time: string;
  standup_days: number[]; standup_channel: 'chat' | 'telegram'; review_enabled: boolean; review_time: string; retro_enabled: boolean;
  retro_time: string; is_active: boolean; project_name?: string | null; created_by?: string | null;
}
export interface SprintRow {
  id: string; tenant_id: string; space_id: string; number: number; name: string; starts_on: string; ends_on: string; goal: string | null;
  status: 'planned' | 'active' | 'closed'; planned_count: number | null; planned_points: number | null; started_at: Date | null; closed_at: Date | null;
  retro: { helped?: string; hindered?: string; change?: string } | null; review_notes: string | null; summary: Record<string, unknown> | null;
  created_at?: Date | string | null;
}

const CAMEL: Record<string, string> = {
  durationWeeks: 'duration_weeks', startDow: 'start_dow', startTime: 'start_time', nameTemplate: 'name_template', autoCreate: 'auto_create',
  carryOver: 'carry_over', plannerUserId: 'planner_user_id', scrum: 'scrum', estimateMode: 'estimate_mode', scale: 'scale',
  productOwnerId: 'product_owner_id', scrumMasterId: 'scrum_master_id', standupEnabled: 'standup_enabled', standupTime: 'standup_time',
  standupDays: 'standup_days', standupChannel: 'standup_channel', reviewEnabled: 'review_enabled', reviewTime: 'review_time',
  retroEnabled: 'retro_enabled', retroTime: 'retro_time', title: 'title', projectIds: 'project_ids',
};
const day = (d: Date | string): Day => (typeof d === 'string' ? d.slice(0, 10) : new Date(d.getTime() + 3 * 3600_000).toISOString().slice(0, 10));
/** Сегодня: в RU — по Москве, в EN — по времени США (#5517 п. 2): иначе с 16:00 там уже «завтра». */
const today = (): Day => (serverIsEn() ? nowIn('America/New_York').day : day(new Date()));
const isBoss = (v: Viewer) => v.role === 'owner' || v.role === 'manager';

/**
 * Недельные спринты (#5079) и режим Scrum (#5078, п. 12). Страница «Проекты и Задачи →
 * Спринты»: включение для проекта, спринт с целью и ключевыми результатами, планирование
 * из бэклога с полосами загрузки, доска спринта, график, завершение с переносом и ретро,
 * итоги. Задача остаётся в своём проекте и колонке — спринт только собирает её.
 */
@Injectable()
export class SprintsService implements OnModuleInit {
  private readonly log = new Logger('Sprints');
  constructor(
    private readonly db: DbService,
    private readonly projects: ProjectsService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  onModuleInit(): void {
    // #5079, п. 3: задача из сообщения в чате или голосом в проекте со спринтами — в текущий спринт;
    // «в этот спринт» / «в следующий спринт» и «оценка 5» в тексте — как сказано
    onTaskCreated(async (t) => {
      const next = /в\s+следующ\S*\s+спринт/i.test(t.text);
      const thisOne = /в\s+(этот|текущ\S*)\s+спринт/i.test(t.text);
      if (t.origin !== 'chat' && t.origin !== 'voice' && !next && !thisOne) return;
      const space = await this.spaceForProject(t.tenantId, t.projectId);
      if (!space) return;
      const target = next ? await this.nextSprint(space) : await this.currentSprint(space);
      if (target) await this.setTaskSprint(t.tenantId, t.taskId, target.id, t.actorId, { silent: true });
      const pts = t.text.match(/оценк\S*\s+(\d{1,3})/i);
      if (pts && space.scrum) await this.db.query(`UPDATE tasks SET story_points = $2 WHERE id = $1`, [t.taskId, Number(pts[1])]);
    });
  }

  // ── доступ ──

  async projectIdsOf(space: SpaceRow): Promise<string[]> {
    return space.kind === 'project' ? [String(space.project_id)] : (space.project_ids ?? []).map(String);
  }

  private async canSeeSpace(v: Viewer, space: SpaceRow): Promise<boolean> {
    if (isBoss(v)) return true;
    for (const pid of await this.projectIdsOf(space)) if (await this.projects.canSee(v.tenantId, pid, v)) return true;
    return false;
  }

  /** Править настройки и включать спринты — руководство и ответственный за планирование. */
  private canManage(v: Viewer, space?: SpaceRow): boolean {
    return isBoss(v) || (!!space && [space.planner_user_id, space.scrum_master_id, space.product_owner_id].map(String).includes(String(v.userId)));
  }

  async space(v: Viewer, id: string): Promise<SpaceRow> {
    const s = await this.db.one<SpaceRow>(
      `SELECT s.*, s.project_ids::text[] AS project_ids, p.name AS project_name
         FROM sprint_spaces s LEFT JOIN projects p ON p.id = s.project_id
        WHERE s.tenant_id = $1 AND s.id = $2 AND s.is_active`, [v.tenantId, id]);
    if (!s || !(await this.canSeeSpace(v, s))) throw AppException.notFound('Спринты этого проекта вам недоступны');
    return s;
  }

  async sprint(v: Viewer, id: string): Promise<{ sprint: SprintRow; space: SpaceRow }> {
    const sp = await this.db.one<SprintRow>(`SELECT * FROM sprints WHERE tenant_id = $1 AND id = $2`, [v.tenantId, id]);
    if (!sp) throw AppException.notFound('Спринт не найден');
    return { sprint: this.norm(sp), space: await this.space(v, sp.space_id) };
  }

  private norm(s: SprintRow): SprintRow {
    return { ...s, id: String(s.id), space_id: String(s.space_id), starts_on: day(s.starts_on as unknown as Date | string), ends_on: day(s.ends_on as unknown as Date | string) };
  }

  /** Подпункт «Спринты» в меню (п. 1): руководителю всегда, остальным — если есть проект со спринтами. */
  async nav(v: Viewer) {
    if (isBoss(v)) return { visible: true, scrum: true };
    const row = await this.db.one<{ any: boolean; scrum: boolean }>(
      `SELECT bool_or(true) AS any, bool_or(s.scrum OR s.kind = 'team') AS scrum
         FROM sprint_spaces s JOIN projects p ON p.id = ANY(CASE WHEN s.kind = 'project' THEN ARRAY[s.project_id] ELSE s.project_ids END)
        WHERE s.tenant_id = $1 AND s.is_active
          AND (p.owner_user_id = $2 OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.project_id = p.id AND pm.user_id = $2))`,
      [v.tenantId, v.userId]);
    return { visible: !!row?.any, scrum: !!row?.scrum };
  }

  /** Пространства для выбора в шапке; mode=full — команды и проекты со Scrum (#5078). */
  async spaces(v: Viewer, mode: 'simple' | 'full' = 'simple') {
    const rows = await this.db.many<SpaceRow>(
      `SELECT s.*, s.project_ids::text[] AS project_ids, p.name AS project_name FROM sprint_spaces s LEFT JOIN projects p ON p.id = s.project_id
        WHERE s.tenant_id = $1 AND s.is_active ORDER BY COALESCE(p.name, s.title)`, [v.tenantId]);
    const out = [];
    for (const s of rows) {
      if (mode === 'simple' && s.kind === 'team') continue;
      if (!(await this.canSeeSpace(v, s))) continue;
      out.push(this.spaceOut(s));
    }
    await this.withNames(v.tenantId, out);
    // проекты, где спринты можно включить (экран п. 0)
    const projects = await this.db.many<{ id: string; name: string }>(
      `SELECT p.id::text, p.name FROM projects p
        WHERE p.tenant_id = $1 AND p.status <> 'archived' AND NOT p.is_demo
          AND NOT EXISTS (SELECT 1 FROM sprint_spaces s WHERE s.project_id = p.id AND s.kind = 'project' AND s.is_active)
        ORDER BY p.name`, [v.tenantId]);
    const visible = [];
    for (const p of projects) if (await this.projects.canSee(v.tenantId, p.id, v)) visible.push(p);
    const allProjects = await this.db.many<{ id: string; name: string }>(
      `SELECT id::text, name FROM projects WHERE tenant_id = $1 AND status <> 'archived' AND NOT is_demo ORDER BY name`, [v.tenantId]);
    return { spaces: out, enableable: visible, projects: allProjects, canManage: isBoss(v) };
  }

  /**
   * 30.11 (баг 12): в ⚙ поле «Ответственный за планирование» показывало «115» — человека не было
   * в списке сотрудников экрана. Имена ролей приходят вместе с настройками.
   */
  private async withNames(tenantId: string, list: ReturnType<SprintsService['spaceOut']>[]) {
    const ids = [...new Set(list.flatMap((x) => [x.plannerUserId, x.productOwnerId, x.scrumMasterId]).filter((x): x is string => !!x))];
    if (!ids.length) return;
    const rows = await this.db.many<{ id: string; full_name: string }>(`SELECT id::text, full_name FROM users WHERE tenant_id = $1 AND id = ANY($2::bigint[])`, [tenantId, ids]);
    const names = Object.fromEntries(rows.map((r) => [r.id, r.full_name]));
    for (const x of list) Object.assign(x, { names });
  }

  spaceOut(s: SpaceRow) {
    return {
      id: String(s.id), kind: s.kind, projectId: s.project_id ? String(s.project_id) : null,
      title: s.kind === 'team' ? (s.title ?? 'Команда') : (s.project_name ?? 'Проект'),
      projectIds: (s.project_ids ?? []).map(String),
      durationWeeks: s.duration_weeks, startDow: s.start_dow, startTime: s.start_time, nameTemplate: s.name_template,
      autoCreate: s.auto_create, carryOver: s.carry_over, plannerUserId: s.planner_user_id ? String(s.planner_user_id) : null,
      scrum: s.scrum, estimateMode: s.estimate_mode, scale: s.scale, productOwnerId: s.product_owner_id ? String(s.product_owner_id) : null,
      scrumMasterId: s.scrum_master_id ? String(s.scrum_master_id) : null, standupEnabled: s.standup_enabled, standupTime: s.standup_time,
      standupDays: s.standup_days, standupChannel: s.standup_channel, reviewEnabled: s.review_enabled, reviewTime: s.review_time,
      retroEnabled: s.retro_enabled, retroTime: s.retro_time,
    };
  }

  private async spaceForProject(tenantId: string, projectId: string): Promise<SpaceRow | null> {
    return this.db.one<SpaceRow>(
      `SELECT s.*, s.project_ids::text[] AS project_ids FROM sprint_spaces s
        WHERE s.tenant_id = $1 AND s.is_active AND (s.project_id = $2 OR ($2::bigint = ANY(s.project_ids) AND s.kind = 'team'))
        ORDER BY (s.kind = 'project') DESC LIMIT 1`, [tenantId, projectId]);
  }

  // ── п. 0: включение спринтов ──

  async enable(v: Viewer, dto: Record<string, unknown> & { projectId?: string; team?: { title?: string; projectIds?: string[] }; firstGoal?: string }) {
    if (!isBoss(v) && !dto.projectId) throw AppException.forbidden('Команду со спринтами создаёт руководитель');
    let projectId: string | null = null;
    let projectIds: string[] = [];
    if (dto.team) {
      projectIds = [...new Set((dto.team.projectIds ?? []).map(String))].filter((x) => /^\d+$/.test(x));
      if (projectIds.length < 1) throw AppException.validation('Выберите проекты команды');
    } else {
      projectId = String(dto.projectId ?? '');
      if (!/^\d+$/.test(projectId)) throw AppException.validation('Выберите проект');
      if (!(await this.projects.canSee(v.tenantId, projectId, v))) throw AppException.forbidden('Этот проект вам недоступен');
      const owner = await this.db.one<{ owner_user_id: string | null }>(`SELECT owner_user_id FROM projects WHERE tenant_id = $1 AND id = $2`, [v.tenantId, projectId]);
      if (!isBoss(v) && String(owner?.owner_user_id ?? '') !== String(v.userId)) throw AppException.forbidden('Спринты включает руководитель или ответственный за проект');
      const exists = await this.db.one(`SELECT id FROM sprint_spaces WHERE project_id = $1 AND kind = 'project'`, [projectId]);
      if (exists) {
        await this.db.query(`UPDATE sprint_spaces SET is_active = true WHERE project_id = $1 AND kind = 'project'`, [projectId]);
        return this.afterEnable(v, String((exists as { id: string }).id), dto.firstGoal);
      }
    }
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO sprint_spaces (tenant_id, kind, project_id, title, project_ids, created_by, planner_user_id)
       VALUES ($1, $2, $3, $4, $5::bigint[], $6, $6) RETURNING id::text`,
      [v.tenantId, dto.team ? 'team' : 'project', projectId, dto.team ? String(dto.team.title ?? 'Команда').slice(0, 160) : null, projectIds, v.userId]);
    await this.applySettings(row!.id, dto);
    // 01.12 (п. 1): ответственный за планирование по умолчанию — тот, кто включает спринты, а не первый в списке
    await this.db.query(`UPDATE sprint_spaces SET planner_user_id = COALESCE(planner_user_id, created_by) WHERE id = $1`, [row!.id]);
    return this.afterEnable(v, row!.id, dto.firstGoal);
  }

  private async afterEnable(v: Viewer, spaceId: string, goal?: string) {
    const space = await this.space(v, spaceId);
    let sprint = await this.currentSprint(space);
    if (!sprint) sprint = await this.createSprint(v, spaceId, { goal: goal ?? null });
    return { space: this.spaceOut(space), sprintId: sprint.id };
  }

  async updateSpace(v: Viewer, id: string, dto: Record<string, unknown>) {
    const space = await this.space(v, id);
    if (!this.canManage(v, space)) throw AppException.forbidden('Настройки спринтов меняет руководитель или ответственный за планирование');
    // п. 12.1: при включении Scrum ответственный за планирование становится скрам-мастером.
    // 01.12 (п. 6): длительность при этом НЕ меняется — раньше молча становилась «2 недели».
    if (dto.scrum === true && !space.scrum) {
      if (dto.scrumMasterId === undefined && space.planner_user_id) dto.scrumMasterId = String(space.planner_user_id);
    }
    await this.applySettings(id, dto);
    const out = this.spaceOut(await this.space(v, id));
    await this.withNames(v.tenantId, [out]);
    return out;
  }

  async disable(v: Viewer, id: string) {
    const space = await this.space(v, id);
    if (!isBoss(v)) throw AppException.forbidden('Выключает спринты руководитель');
    await this.db.query(`UPDATE sprint_spaces SET is_active = false WHERE id = $1`, [space.id]);
    return { ok: true };
  }

  private async applySettings(id: string, dto: Record<string, unknown>) {
    const sets: string[] = []; const vals: unknown[] = [id];
    for (const [k, col] of Object.entries(CAMEL)) {
      if (!(k in dto) || dto[k] === undefined) continue;
      let v = dto[k];
      if (col === 'duration_weeks') v = Number(v) === 2 ? 2 : 1;
      if (col === 'start_dow') v = Math.min(7, Math.max(1, Math.round(Number(v) || 1)));
      if (/_time$/.test(col)) v = /^\d{2}:\d{2}$/.test(String(v)) ? String(v) : '10:00';
      if (col === 'carry_over') v = ['next', 'backlog', 'ask'].includes(String(v)) ? v : 'next';
      if (col === 'estimate_mode') v = ['points', 'hours', 'none'].includes(String(v)) ? v : 'points';
      if (col === 'standup_channel') v = v === 'telegram' ? 'telegram' : 'chat';
      if (/_id$/.test(col)) v = v ? String(v) : null;
      if (col === 'scale') v = (Array.isArray(v) ? v : []).map(Number).filter((x) => x > 0 && x < 1000).slice(0, 12);
      if (col === 'standup_days') v = (Array.isArray(v) ? v : []).map(Number).filter((x) => x >= 1 && x <= 7);
      if (col === 'project_ids') v = (Array.isArray(v) ? v : []).map(String).filter((x) => /^\d+$/.test(x));
      if (col === 'name_template') v = String(v ?? '').trim().slice(0, 80) || 'Спринт {номер недели}';
      if (col === 'title') v = String(v ?? '').trim().slice(0, 160) || null;
      vals.push(v);
      const cast = col === 'scale' || col === 'standup_days' ? '::int[]' : col === 'project_ids' ? '::bigint[]' : '';
      sets.push(`${col} = $${vals.length}${cast}`);
    }
    if (!sets.length) return;
    await this.db.query(`UPDATE sprint_spaces SET ${sets.join(', ')}, updated_at = now() WHERE id = $1`, vals);
  }

  // ── спринты ──

  async list(v: Viewer, spaceId: string) {
    const space = await this.space(v, spaceId);
    const rows = (await this.db.many<SprintRow>(`SELECT * FROM sprints WHERE space_id = $1 ORDER BY starts_on DESC LIMIT 60`, [space.id])).map((r) => this.norm(r));
    const cur = await this.currentSprint(space);
    const next = await this.nextSprint(space, false);
    return {
      space: this.spaceOut(space), currentId: cur?.id ?? null, nextId: next?.id ?? null,
      sprints: rows.map((r) => ({ id: r.id, name: r.name, number: r.number, startsOn: r.starts_on, endsOn: r.ends_on, status: r.status, goal: r.goal, label: this.labelOf(r, cur, next) })),
    };
  }

  /**
   * 01.12 (п. 10): подпись спринта везде одна — «текущий» (идёт), «следующий» (первый
   * запланированный после идущего; если идущего нет — ближайший запланированный),
   * у остальных — только даты. Раньше фильтр доски писал «(текущий)», страница спринтов —
   * «следующий», а два запланированных подряд оба звались «следующий».
   */
  /** Пояс человека, а если не задан — пространства. */
  async tzOf(v: Viewer): Promise<string> {
    const r = await this.db.one<{ tz: string | null }>(
      `SELECT COALESCE(NULLIF(u.timezone, ''), t.timezone) AS tz FROM users u JOIN tenants t ON t.id = u.tenant_id WHERE u.tenant_id = $1 AND u.id = $2`, [v.tenantId, v.userId]);
    return r?.tz || 'Europe/Moscow';
  }

  labelOf(s: { id: string; status: string; starts_on?: unknown; ends_on?: unknown }, cur: SprintRow | null, next: SprintRow | null): 'current' | 'next' | null {
    if (s.status === 'closed') return null;
    if (s.status === 'active') return 'current';
    // #5433 п. 4: запланированный, но уже идущий по датам (сегодня в его днях) — «текущий», а не «следующий»
    if (s.starts_on && s.ends_on && day(s.starts_on as string) <= today() && day(s.ends_on as string) >= today()) return 'current';
    if (cur && cur.status !== 'active' && String(s.id) === String(cur.id)) return 'next';
    if (cur && cur.status === 'active' && next && String(s.id) === String(next.id)) return 'next';
    return null;
  }

  /** Текущий: идущий; нет — ближайший запланированный. */
  async currentSprint(space: SpaceRow): Promise<SprintRow | null> {
    const t = today();
    const r = await this.db.one<SprintRow>(
      `SELECT * FROM sprints WHERE space_id = $1 AND status <> 'closed'
        ORDER BY (status = 'active') DESC, (starts_on <= $2::date AND ends_on >= $2::date) DESC, starts_on LIMIT 1`, [space.id, t]);
    return r ? this.norm(r) : null;
  }

  /** Следующий после текущего; create — создать по настройкам, если его нет. */
  async nextSprint(space: SpaceRow, create = true): Promise<SprintRow | null> {
    const cur = await this.currentSprint(space);
    if (!cur) return null;
    const r = await this.db.one<SprintRow>(
      `SELECT * FROM sprints WHERE space_id = $1 AND status = 'planned' AND starts_on > $2::date ORDER BY starts_on LIMIT 1`, [space.id, cur.ends_on]);
    if (r) return this.norm(r);
    if (!create) return null;
    return this.createSprintRaw(space, null, { from: addDays(cur.ends_on, 1) });
  }

  async createSprint(v: Viewer, spaceId: string, dto: { name?: string | null; startsOn?: string | null; endsOn?: string | null; goal?: string | null; keyResults?: { title: string; ownerId?: string | null }[] }) {
    const space = await this.space(v, spaceId);
    return this.createSprintRaw(space, v.userId, { name: dto.name, startsOn: dto.startsOn, endsOn: dto.endsOn, goal: dto.goal, keyResults: dto.keyResults });
  }

  /** Даты по настройкам и без пересечений с соседними; имя — по шаблону (п. 1). */
  async createSprintRaw(space: SpaceRow, actorId: string | null, dto: { name?: string | null; startsOn?: string | null; endsOn?: string | null; goal?: string | null; keyResults?: { title: string; ownerId?: string | null }[]; from?: Day }) {
    const last = await this.db.one<{ ends_on: string }>(`SELECT ends_on::text FROM sprints WHERE space_id = $1 ORDER BY ends_on DESC LIMIT 1`, [space.id]);
    let range: { starts: Day; ends: Day };
    if (dto.startsOn && dto.endsOn && /^\d{4}-\d{2}-\d{2}$/.test(dto.startsOn) && /^\d{4}-\d{2}-\d{2}$/.test(dto.endsOn)) {
      if (dto.endsOn < dto.startsOn) throw AppException.validation('Конец спринта раньше начала');
      range = { starts: dto.startsOn, ends: dto.endsOn };
    } else {
      // первый спринт — с этой недели (п. 0: «Включить и создать Спринт 48»), дальше — после предыдущего
      const weeks = space.duration_weeks === 2 ? 2 : 1;
      const from = dto.from ?? (last ? addDays(day(last.ends_on), 1) : null);
      range = from ? sprintRange({ from, startDow: space.start_dow, weeks }) : firstSprint(today(), space.start_dow, weeks);
    }
    const near = await this.db.many<{ starts_on: string; ends_on: string; name: string }>(
      `SELECT starts_on::text, ends_on::text, name FROM sprints WHERE space_id = $1 AND starts_on <= $3::date AND ends_on >= $2::date`, [space.id, range.starts, range.ends]);
    const clash = near.find((n) => overlaps(range, { starts: day(n.starts_on), ends: day(n.ends_on) }));
    if (clash) throw AppException.conflict(`Даты пересекаются со спринтом «${clash.name}» (${day(clash.starts_on)} — ${day(clash.ends_on)})`);
    const seq = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sprints WHERE space_id = $1`, [space.id]))!.n + 1;
    const name = (dto.name ?? '').trim() || sprintName(space.name_template, range.starts, { seq, ends: range.ends });
    const status = range.starts <= today() && range.ends >= today() ? 'active' : 'planned';
    const row = await this.db.one<SprintRow>(
      `INSERT INTO sprints (tenant_id, space_id, number, name, starts_on, ends_on, goal, status, created_by, started_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8::varchar, $9, CASE WHEN $8::varchar = 'active' THEN now() END) RETURNING *`,
      [space.tenant_id, space.id, isoWeek(range.starts), name.slice(0, 120), range.starts, range.ends, dto.goal?.trim() || null, status, actorId]);
    let pos = 0;
    for (const kr of (dto.keyResults ?? []).filter((k) => k.title?.trim()).slice(0, 10)) {
      await this.db.query(`INSERT INTO sprint_key_results (sprint_id, title, owner_id, pos) VALUES ($1, $2, $3, $4)`, [row!.id, kr.title.trim().slice(0, 300), kr.ownerId || null, pos++]);
    }
    return this.norm(row!);
  }

  async updateSprint(v: Viewer, id: string, dto: { name?: string; goal?: string | null; startsOn?: string; endsOn?: string; reviewNotes?: string | null; keyResults?: { id?: string; title: string; ownerId?: string | null; done?: boolean }[] }) {
    const { sprint, space } = await this.sprint(v, id);
    if (dto.startsOn || dto.endsOn) {
      const s = dto.startsOn ?? sprint.starts_on; const e = dto.endsOn ?? sprint.ends_on;
      if (e < s) throw AppException.validation('Конец спринта раньше начала');
      const near = await this.db.many<{ starts_on: string; ends_on: string; name: string }>(
        `SELECT starts_on::text, ends_on::text, name FROM sprints WHERE space_id = $1 AND id <> $2`, [space.id, sprint.id]);
      const clash = near.find((n) => overlaps({ starts: s, ends: e }, { starts: day(n.starts_on), ends: day(n.ends_on) }));
      if (clash) throw AppException.conflict(`Даты пересекаются со спринтом «${clash.name}»`);
    }
    await this.db.query(
      `UPDATE sprints SET name = COALESCE($2, name), goal = CASE WHEN $3::boolean THEN $4 ELSE goal END,
              starts_on = COALESCE($5::date, starts_on), ends_on = COALESCE($6::date, ends_on),
              review_notes = CASE WHEN $7::boolean THEN $8 ELSE review_notes END WHERE id = $1`,
      [sprint.id, dto.name?.trim() || null, dto.goal !== undefined, dto.goal?.trim() || null, dto.startsOn ?? null, dto.endsOn ?? null,
        dto.reviewNotes !== undefined, dto.reviewNotes ?? null]);
    if (dto.keyResults) {
      const keep: string[] = [];
      let pos = 0;
      for (const kr of dto.keyResults.filter((k) => k.title?.trim()).slice(0, 10)) {
        if (kr.id) {
          await this.db.query(`UPDATE sprint_key_results SET title = $3, owner_id = $4, done = $5, pos = $6 WHERE id = $2 AND sprint_id = $1`,
            [sprint.id, kr.id, kr.title.trim().slice(0, 300), kr.ownerId || null, !!kr.done, pos++]);
          keep.push(String(kr.id));
        } else {
          const r = await this.db.one<{ id: string }>(`INSERT INTO sprint_key_results (sprint_id, title, owner_id, done, pos) VALUES ($1,$2,$3,$4,$5) RETURNING id::text`,
            [sprint.id, kr.title.trim().slice(0, 300), kr.ownerId || null, !!kr.done, pos++]);
          keep.push(r!.id);
        }
      }
      await this.db.query(`DELETE FROM sprint_key_results WHERE sprint_id = $1 AND NOT (id = ANY($2::bigint[]))`, [sprint.id, keep]);
    }
    return this.detail(v, id);
  }

  async toggleKeyResult(v: Viewer, sprintId: string, krId: string, done: boolean) {
    const { sprint } = await this.sprint(v, sprintId);
    await this.db.query(`UPDATE sprint_key_results SET done = $3 WHERE id = $2 AND sprint_id = $1`, [sprint.id, krId, done]);
    return { ok: true };
  }

  // ── задачи спринта ──

  private taskSelect(where: string) {
    return `SELECT t.id::text, t.title, t.project_id::text, p.name AS project_name, t.assignee_id::text, u.full_name AS assignee_name,
                   t.deadline_at, t.priority, t.closed_at, t.column_id::text, bc.name AS column_name, ${stageSql('t')} AS stage,
                   EXISTS (SELECT 1 FROM sprints rs WHERE rs.retro_task_id = t.id) AS retro, t.story_points, t.backlog_rank, t.sprint_id::text, t.description, t.created_at, t.position,
                   (SELECT max(tr.changed_at) FROM task_status_transitions tr WHERE tr.task_id = t.id) AS stage_at
              FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN users u ON u.id = t.assignee_id
              LEFT JOIN board_columns bc ON bc.id = t.column_id
             WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND ${where}`;
  }

  private taskOut(r: Record<string, any>, space: SpaceRow) {
    return {
      id: r.id, title: r.title, projectId: r.project_id, projectName: r.project_name, assigneeId: r.assignee_id, assigneeName: r.assignee_name,
      deadlineAt: r.deadline_at, priority: r.priority, done: !!r.closed_at, columnId: r.column_id, columnName: r.column_name, stage: r.stage,
      points: r.story_points != null ? Number(r.story_points) : null, rank: r.backlog_rank != null ? Number(r.backlog_rank) : null,
      sprintId: r.sprint_id,
      /** задача из вывода прошлого спринта: оценку у неё не просим (#5660 п. 9) */
      retro: !!r.retro, readiness: space.scrum && !r.retro ? readiness({ description: r.description, points: r.story_points }, space.estimate_mode) : null,
      waitingSince: r.stage === 'testing' || r.stage === 'review' || r.stage === 'approval' ? (r.stage_at ?? null) : null,
    };
  }

  /** Темп людей за 4 недели (как в Пульсе) и velocity по очкам за 5 спринтов. */
  private async tempo(space: SpaceRow, userIds: string[]) {
    const ids = [...new Set(userIds.filter(Boolean))];
    const tasks = ids.length ? await this.db.many<{ uid: string; n: number }>(
      `SELECT assignee_id::text AS uid, count(*)::int AS n FROM tasks
        WHERE tenant_id = $1 AND assignee_id = ANY($2::bigint[]) AND closed_at > now() - interval '28 days' AND deleted_at IS NULL GROUP BY 1`,
      [space.tenant_id, ids]) : [];
    const points = ids.length ? await this.db.many<{ uid: string; n: number }>(
      `WITH last AS (SELECT id FROM sprints WHERE space_id = $1 AND status = 'closed' ORDER BY ends_on DESC LIMIT 5)
       SELECT t.assignee_id::text AS uid, (sum(COALESCE(t.story_points, 0)) / GREATEST(1, (SELECT count(*) FROM last)))::int AS n
         FROM tasks t WHERE t.sprint_id IN (SELECT id FROM last) AND t.closed_at IS NOT NULL AND t.assignee_id = ANY($2::bigint[]) GROUP BY 1`,
      [space.id, ids]) : [];
    const byTask = new Map(tasks.map((r) => [r.uid, tempoFromClosed(r.n)]));
    const byPts = new Map(points.filter((r) => r.n > 0).map((r) => [r.uid, r.n]));
    return { perUser: (id: string) => byTask.get(id) ?? 1, velocityUser: (id: string) => byPts.get(id) ?? null };
  }

  /** Темп команды: задач в неделю за 4 недели по проектам пространства — план по умолчанию. */
  /**
   * Темп команды — план спринта по умолчанию (п. 2.1). 30.11 (баг 2): считали закрытое в самом
   * проекте за 4 недели — у нового проекта выходило «план 1», хотя полосы показывали темп 2 и 6.
   * Теперь — сумма темпов людей, чьи задачи в спринте и бэклоге (тот же расчёт, что у полос).
   */
  private async teamTempo(space: SpaceRow, people: string[] = []): Promise<number> {
    if (people.length) {
      const tp = await this.tempo(space, people);
      return Math.max(1, people.reduce((n, id) => n + tp.perUser(id), 0));
    }
    const pids = await this.projectIdsOf(space);
    const r = await this.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM tasks WHERE tenant_id = $1 AND project_id = ANY($2::bigint[]) AND closed_at > now() - interval '28 days' AND deleted_at IS NULL`,
      [space.tenant_id, pids]);
    return tempoFromClosed(r?.n ?? 0);
  }

  /**
   * Velocity команды — среднее очков за последние 5 завершённых спринтов. 01.12 (п. 4):
   * считается после ПЕРВОГО завершённого спринта, даже если очков закрыто 0 (раньше ноль
   * превращался в «velocity появится после первого завершённого спринта» при уже закрытом).
   */
  private async teamVelocity(space: SpaceRow): Promise<number | null> {
    const rows = await this.db.many<{ pts: number }>(
      `SELECT COALESCE((summary->>'donePoints')::int, 0) AS pts FROM sprints WHERE space_id = $1 AND status = 'closed' ORDER BY ends_on DESC LIMIT 5`, [space.id]);
    if (!rows.length) return null;
    return average(rows.map((r) => Number(r.pts)).reverse()) ?? null;
  }

  private async closedCount(space: SpaceRow): Promise<number> {
    const r = await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sprints WHERE space_id = $1 AND status = 'closed'`, [space.id]);
    return r?.n ?? 0;
  }

  /** Всё для вкладок «Планирование» и «Доска спринта» одним запросом. */
  async detail(v: Viewer, id: string) {
    const { sprint, space } = await this.sprint(v, id);
    const pids = await this.projectIdsOf(space);
    const tasks = (await this.db.many(this.taskSelect(`t.sprint_id = $2`) + ` ORDER BY t.position`, [v.tenantId, sprint.id])).map((r) => this.taskOut(r, space));
    const backlogRows = await this.db.many(
      this.taskSelect(`t.project_id = ANY($2::bigint[]) AND t.closed_at IS NULL
        AND (t.sprint_id IS NULL OR t.sprint_id IN (SELECT id FROM sprints WHERE status = 'closed'))`)
      + (space.scrum ? ` ORDER BY t.backlog_rank NULLS LAST, t.created_at` : ` ORDER BY CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.deadline_at NULLS LAST, t.created_at`)
      + ` LIMIT 400`, [v.tenantId, pids]);
    const backlog = backlogRows.map((r) => this.taskOut(r, space));
    const krs = await this.db.many<{ id: string; title: string; owner_id: string | null; owner_name: string | null; done: boolean }>(
      `SELECT k.id::text, k.title, k.owner_id::text, u.full_name AS owner_name, k.done FROM sprint_key_results k LEFT JOIN users u ON u.id = k.owner_id
        WHERE k.sprint_id = $1 ORDER BY k.pos, k.id`, [sprint.id]);
    const byPoints = space.scrum && space.estimate_mode !== 'none';
    const done = tasks.filter((t) => t.done);
    const total = byPoints ? tasks.reduce((n, t) => n + (t.points ?? 0), 0) : tasks.length;
    const doneN = byPoints ? done.reduce((n, t) => n + (t.points ?? 0), 0) : done.length;
    // полосы загрузки (п. 2.1 / 12.2): по людям в спринте
    const people = [...new Set(tasks.map((t) => t.assigneeId).filter((x): x is string => !!x))];
    const tp = await this.tempo(space, people);
    const load = people.map((uid) => {
      const mine = tasks.filter((t) => t.assigneeId === uid);
      const planned = byPoints ? mine.reduce((n, t) => n + (t.points ?? 0), 0) : mine.length;
      // баг 3: velocity человека ещё нет (не было завершённых спринтов с очками) — не «из 0», а без шкалы
      const cap = byPoints ? tp.velocityUser(uid) : tp.perUser(uid);
      return { userId: uid, name: mine[0]?.assigneeName ?? '—', planned, capacity: cap, ...(cap == null ? { tone: 'ok' as const, over: 0 } : loadTone(planned, cap)) };
    }).sort((a, b) => a.name.localeCompare(b.name, 'ru'));
    const teamTempo = await this.teamTempo(space, [...new Set([...tasks, ...backlog].map((x) => x.assigneeId).filter((x): x is string => !!x))]);
    const velocity = byPoints ? await this.teamVelocity(space) : null;
    const closedSprints = await this.closedCount(space);
    const t = today();
    return {
      space: this.spaceOut(space),
      sprint: {
        id: sprint.id, name: sprint.name, number: sprint.number, startsOn: sprint.starts_on, endsOn: sprint.ends_on, goal: sprint.goal,
        status: sprint.status, reviewNotes: sprint.review_notes, retro: sprint.retro, summary: sprint.summary,
        daysLeft: daysLeft(sprint.ends_on, t), started: sprint.starts_on <= t,
      },
      keyResults: krs.map((k) => ({ id: k.id, title: k.title, ownerId: k.owner_id, ownerName: k.owner_name, done: k.done })),
      tasks, backlog, load,
      progress: { done: doneN, total, unit: byPoints ? 'points' : 'tasks' },
      // velocity 0 (очков ещё не закрывали) планом быть не может — ориентир по темпу в задачах
      plan: byPoints ? (velocity || null) : (sprint.planned_count ?? teamTempo),
      teamTempo, velocity, closedSprints,
      columns: await this.columns(space),
      canManage: this.canManage(v, space),
      isProductOwner: !space.product_owner_id || String(space.product_owner_id) === String(v.userId) || isBoss(v),
    };
  }

  /** Колонки доски спринта — те же, что у проекта (у команды — колонки по этапам первого проекта каждого этапа). */
  private async columns(space: SpaceRow) {
    if (space.kind === 'project') {
      return this.db.many<{ id: string; name: string; stage: string | null }>(
        `SELECT id::text, name, stage_type AS stage FROM board_columns WHERE project_id = $1 ORDER BY position`, [space.project_id]);
    }
    return [] as { id: string; name: string; stage: string | null }[];
  }

  /**
   * Задачи — в спринт / из спринта (перетаскивание и массово, п. 2.1). В режиме Scrum
   * задачу без оценки не добавляем (п. 12.2). Задача — только в одном спринте: при
   * переносе из другого (командного) спринта нужно подтверждение `force`.
   */
  async moveTasks(v: Viewer, sprintId: string | null, taskIds: string[], opts: { spaceId?: string; force?: boolean } = {}) {
    const ids = [...new Set(taskIds.map(String))].filter((x) => /^\d+$/.test(x)).slice(0, 300);
    if (!ids.length) return { moved: 0 };
    let space: SpaceRow;
    if (sprintId) {
      const r = await this.sprint(v, sprintId);
      space = r.space;
      if (r.sprint.status === 'closed') throw AppException.conflict('Спринт уже завершён');
    } else {
      if (!opts.spaceId) throw AppException.validation('Не указан проект спринтов');
      space = await this.space(v, opts.spaceId);
    }
    const pids = await this.projectIdsOf(space);
    const rows = await this.db.many<{ id: string; project_id: string; sprint_id: string | null; story_points: number | null; title: string; other_space: string | null; retro: boolean }>(
      `SELECT t.id::text, t.project_id::text, t.sprint_id::text, t.story_points, t.title, EXISTS (SELECT 1 FROM sprints rs WHERE rs.retro_task_id = t.id) AS retro,
              (SELECT s.space_id::text FROM sprints s WHERE s.id = t.sprint_id AND s.status <> 'closed') AS other_space
         FROM tasks t WHERE t.tenant_id = $1 AND t.id = ANY($2::bigint[]) AND t.deleted_at IS NULL`, [v.tenantId, ids]);
    const foreign = rows.filter((r) => !pids.includes(r.project_id));
    if (foreign.length) throw AppException.validation(`Задача «${foreign[0].title}» не из этого проекта`);
    if (sprintId && space.scrum && space.estimate_mode !== 'none') {
      const noEst = rows.filter((r) => !r.retro && (r.story_points == null || r.story_points <= 0));
      if (noEst.length) throw AppException.validation(`Задачи без оценки в спринт не добавляются: «${noEst[0].title}» — поставьте оценку в карточке`);
    }
    if (sprintId && !opts.force) {
      const busy = rows.filter((r) => r.sprint_id && r.sprint_id !== sprintId && r.other_space && r.other_space !== String(space.id));
      if (busy.length) throw AppException.conflict(`«${busy[0].title}» уже в другом спринте. Убрать её оттуда и добавить сюда?`, { needForce: true });
    }
    let moved = 0;
    for (const r of rows) {
      if ((r.sprint_id ?? null) === (sprintId ?? null)) continue;
      await this.setTaskSprint(v.tenantId, r.id, sprintId, v.userId, { silent: true });
      moved++;
    }
    this.realtime?.emitToTenant(v.tenantId, 'sprint.changed', { sprintId });
    return { moved };
  }

  /** Поле «Спринт» в карточке (п. 3) — то же действие, с записью в историю задачи. */
  async setTaskSprint(tenantId: string, taskId: string, sprintId: string | null, actorId: string | null, o: { silent?: boolean } = {}) {
    const cur = await this.db.one<{ sprint_id: string | null; project_id: string; from_name: string | null; from_status: string | null; from_starts: string | null }>(
      `SELECT t.sprint_id::text, t.project_id::text, s.name AS from_name, s.status AS from_status, s.starts_on::text AS from_starts
         FROM tasks t LEFT JOIN sprints s ON s.id = t.sprint_id WHERE t.tenant_id = $1 AND t.id = $2`, [tenantId, taskId]);
    if (!cur) throw AppException.notFound('Задача не найдена');
    if ((cur.sprint_id ?? null) === (sprintId ?? null)) return { ok: true };
    let to: { name: string; status: string; starts_on: string } | null = null;
    if (sprintId) {
      to = await this.db.one(`SELECT name, status, starts_on::text FROM sprints WHERE tenant_id = $1 AND id = $2`, [tenantId, sprintId]);
      if (!to) throw AppException.notFound('Спринт не найден');
    }
    await this.db.query(`UPDATE tasks SET sprint_id = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [tenantId, taskId, sprintId]);
    const t = today();
    if (cur.sprint_id && cur.from_status !== 'closed') {
      await this.db.query(`INSERT INTO sprint_task_events (sprint_id, task_id, kind, after_start, actor_id) VALUES ($1, $2, 'removed', $3, $4)`,
        [cur.sprint_id, taskId, !!cur.from_starts && cur.from_starts <= t && cur.from_status === 'active', actorId]);
    }
    if (sprintId && to) {
      await this.db.query(`INSERT INTO sprint_task_events (sprint_id, task_id, kind, after_start, actor_id) VALUES ($1, $2, 'added', $3, $4)`,
        [sprintId, taskId, to.status === 'active' && day(to.starts_on) < t, actorId]);
    }
    // история задачи показывает перенос между спринтами (п. 3)
    await this.db.query(`INSERT INTO task_activity (tenant_id, task_id, actor_id, kind, detail) VALUES ($1, $2, $3, 'sprint_changed', $4::jsonb)`,
      [tenantId, taskId, actorId, JSON.stringify({ from: cur.from_name ?? null, to: to?.name ?? null })]);
    if (!o.silent) this.realtime?.emitToTenant(tenantId, 'sprint.changed', { taskId, sprintId });
    return { ok: true };
  }

  /** Варианты для поля «Спринт» в карточке: текущий, следующий, «Без спринта (бэклог)». */
  async forTask(v: Viewer, taskId: string) {
    const t = await this.db.one<{ project_id: string; sprint_id: string | null; story_points: number | null }>(
      `SELECT project_id::text, sprint_id::text, story_points FROM tasks WHERE tenant_id = $1 AND id = $2 AND deleted_at IS NULL`, [v.tenantId, taskId]);
    if (!t) throw AppException.notFound('Задача не найдена');
    const space = await this.spaceForProject(v.tenantId, t.project_id);
    if (!space) return { enabled: false };
    const cur = await this.currentSprint(space);
    const next = cur ? await this.nextSprint(space, false) : null;
    const options = [cur, next].filter((x): x is SprintRow => !!x).map((s) => ({
      id: s.id, name: s.name, startsOn: s.starts_on, endsOn: s.ends_on, current: s.id === cur?.id, started: s.status !== 'planned',
      label: this.labelOf(s, cur, next),
    }));
    let selected = null;
    if (t.sprint_id && !options.some((o) => o.id === t.sprint_id)) {
      const s = await this.db.one<{ id: string; name: string; starts_on: string; ends_on: string }>(`SELECT id::text, name, starts_on::text, ends_on::text FROM sprints WHERE id = $1`, [t.sprint_id]);
      if (s) selected = { id: s.id, name: s.name, startsOn: day(s.starts_on), endsOn: day(s.ends_on), current: false, label: null };
    }
    return {
      enabled: true, spaceId: String(space.id), sprintId: t.sprint_id, options: selected ? [...options, selected] : options,
      scrum: space.scrum, estimateMode: space.estimate_mode, scale: space.scale, points: t.story_points,
    };
  }

  /** Спринты проекта — для фильтра «Спринт» доски и колонки в «Списке» (п. 3). */
  async forProject(v: Viewer, projectId: string) {
    if (!(await this.projects.canSee(v.tenantId, projectId, v))) return { enabled: false, sprints: [] };
    const space = await this.spaceForProject(v.tenantId, projectId);
    if (!space) return { enabled: false, sprints: [] };
    const cur = await this.currentSprint(space);
    const next = cur ? await this.nextSprint(space, false) : null;
    const rows = await this.db.many<{ id: string; name: string; starts_on: string; ends_on: string; status: string }>(
      `SELECT id::text, name, starts_on::text, ends_on::text, status FROM sprints WHERE space_id = $1 ORDER BY starts_on DESC LIMIT 12`, [space.id]);
    return { enabled: true, sprints: rows.map((r) => ({ id: r.id, name: r.name, startsOn: day(r.starts_on), endsOn: day(r.ends_on), status: r.status, current: r.id === cur?.id, label: this.labelOf(r, cur, next) })) };
  }

  async setPoints(v: Viewer, taskId: string, points: number | null) {
    const t = await this.db.one<{ project_id: string }>(`SELECT project_id::text FROM tasks WHERE tenant_id = $1 AND id = $2`, [v.tenantId, taskId]);
    if (!t) throw AppException.notFound('Задача не найдена');
    if (!(await this.projects.canSee(v.tenantId, t.project_id, v))) throw AppException.forbidden('Задача вам недоступна');
    const p = points == null ? null : Math.max(0, Math.min(999, Math.round(points)));
    await this.db.query(`UPDATE tasks SET story_points = $3, updated_at = now() WHERE tenant_id = $1 AND id = $2`, [v.tenantId, taskId, p]);
    await this.db.query(`INSERT INTO task_activity (tenant_id, task_id, actor_id, kind, detail) VALUES ($1, $2, $3, 'estimate_changed', $4::jsonb)`,
      [v.tenantId, taskId, v.userId, JSON.stringify({ points: p })]);
    return { points: p };
  }

  /** Порядок бэклога продукта (п. 12.2) — меняет только владелец продукта. */
  async reorderBacklog(v: Viewer, spaceId: string, taskIds: string[]) {
    const space = await this.space(v, spaceId);
    if (space.product_owner_id && String(space.product_owner_id) !== String(v.userId) && !isBoss(v)) {
      throw AppException.forbidden('Порядок бэклога задаёт владелец продукта — предложите изменение комментарием');
    }
    const pids = await this.projectIdsOf(space);
    let rank = 1;
    for (const id of taskIds.map(String).filter((x) => /^\d+$/.test(x)).slice(0, 500)) {
      await this.db.query(`UPDATE tasks SET backlog_rank = $3 WHERE tenant_id = $1 AND id = $2 AND project_id = ANY($4::bigint[])`, [v.tenantId, id, rank++, pids]);
    }
    return { ok: true };
  }

  // ── п. 5: график и цифры ──

  async chart(v: Viewer, id: string, unit: 'tasks' | 'points' = 'tasks') {
    const { sprint, space } = await this.sprint(v, id);
    const byPoints = unit === 'points' && space.scrum;
    const rows = await this.db.many<{ task_id: string; points: number | null; closed_at: Date | null; still: boolean; added: Date | null; removed: Date | null; after_start: boolean }>(
      `WITH ev AS (
         SELECT task_id, min(at) FILTER (WHERE kind = 'added') AS added, max(at) FILTER (WHERE kind = 'removed') AS removed,
                bool_or(after_start) FILTER (WHERE kind = 'added') AS after_start
           FROM sprint_task_events WHERE sprint_id = $1 GROUP BY task_id
       )
       SELECT t.id::text AS task_id, t.story_points AS points, t.closed_at, (t.sprint_id = $1) AS still, ev.added, ev.removed, COALESCE(ev.after_start, false) AS after_start
         FROM tasks t LEFT JOIN ev ON ev.task_id = t.id
        WHERE t.deleted_at IS NULL AND (t.sprint_id = $1 OR ev.task_id IS NOT NULL)`, [sprint.id]);
    const days = sprintDays(sprint.starts_on, sprint.ends_on);
    const t = sprint.status === 'closed' && sprint.closed_at ? day(sprint.closed_at) : today();
    const tasks = rows.map((r) => ({
      addedOn: r.after_start && r.added ? day(r.added) : null,
      removedOn: !r.still && r.removed ? day(r.removed) : null,
      doneOn: r.closed_at ? day(r.closed_at) : null,
      points: r.points,
    }));
    const inSprint = rows.filter((r) => r.still);
    const w = (r: { points: number | null }) => (byPoints ? Number(r.points ?? 0) : 1);
    /*
      01.12 (п. 5): «запланировано» — задачи, которые сейчас в спринте и были в нём к старту.
      Раньше брали число, зафиксированное в момент старта: убрали задачу из спринта — на
      графике и в окне завершения оставалось «7 запланировано», а в спринте 6.
      Добавленные после старта считаются отдельно («добавлено в ходе спринта»).
    */
    const planned = inSprint.filter((r) => !r.after_start).reduce((n, r) => n + w(r), 0);
    const series = burndown({ days, today: t, tasks, planned, byPoints });
    const waiting = await this.db.one<{ n: number }>(
      `SELECT count(*)::int AS n FROM tasks t WHERE t.sprint_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND ${stageSql('t')} IN ('testing', 'review', 'approval')
          AND COALESCE((SELECT max(tr.changed_at) FROM task_status_transitions tr WHERE tr.task_id = t.id), t.updated_at) < now() - interval '1 day'`, [sprint.id]);
    const stuck = await this.db.one<{ title: string; name: string | null; days: number }>(
      `SELECT t.title, u.full_name AS name, floor(extract(epoch FROM now() - COALESCE((SELECT max(tr.changed_at) FROM task_status_transitions tr WHERE tr.task_id = t.id), t.updated_at)) / 86400)::int AS days
         FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.sprint_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL
        ORDER BY COALESCE((SELECT max(tr.changed_at) FROM task_status_transitions tr WHERE tr.task_id = t.id), t.updated_at) LIMIT 1`, [sprint.id]);
    const left = forecastLeft(series);
    const dowName = ['', 'понедельнику', 'вторнику', 'среде', 'четвергу', 'пятнице', 'субботе', 'воскресенью'];
    const endDow = ((new Date(`${sprint.ends_on}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
    /*
      01.12 (п. 8): подсказка по рискам — с первого дня, а не заглушка «прогноз появится со
      второго дня». Прогноз по темпу действительно нужен второй день, но перегруз людей,
      задачи без исполнителя и объём выше темпа видны сразу.
    */
    const d = sprint.status === 'closed' ? null : await this.detail(v, id);
    const over = (d?.load ?? []).filter((l) => l.tone === 'over');
    // #5197 п. 5: системная задача «Ретро Спринт N» — не работа без исполнителя
    const noOne = (d?.tasks ?? []).filter((x) => !x.done && !x.assigneeId && !x.retro).length;
    // #5197 п. 10: риск объёма — по числу задач и в режиме «очки» (темп команды — в задачах)
    const all = d?.tasks.length ?? 0;
    const conclusions = (d?.tasks ?? []).filter((x) => x.retro).length;
    // #5660 п. 4: называем то же число, что на доске и в окне завершения, и говорим, что в нём выводы
    const tooMuch = d && all - conclusions > Math.ceil(d.teamTempo * 1.2) ? all : 0;
    const risks = [
      over.length ? `Перегруз: ${over.map((l) => `${l.name} (+${l.over})`).join(', ')} — часть задач лучше передать или перенести.` : null,
      noOne ? `Без исполнителя: ${noOne} ${plural(noOne, 'задача', 'задачи', 'задач')} — такие обычно остаются в спринте.` : null,
      tooMuch ? `В спринте ${tooMuch} ${plural(tooMuch, 'задача', 'задачи', 'задач')}${conclusions ? ` (из них выводы прошлых спринтов: ${conclusions})` : ''} при темпе команды ${d!.teamTempo} в неделю — риск не успеть.` : null,
      // #5197 п. 5: дни простоя считаются как на доске спринта — полные сутки с последнего перехода
      stuck && stuck.days >= 2 ? `«${stuck.title}»${stuck.name ? ` у ${stuck.name}` : ''} ждёт ${stuck.days} ${plural(stuck.days, 'день', 'дня', 'дней')} без движения.` : null,
    ].filter(Boolean) as string[];
    const hint = [
      // #5197 п. 10: в режиме «очки» график и прогноз в очках — так и пишем
      left !== null ? (left > 0 ? `По текущему темпу к ${dowName[endDow]} останется ${left} ${byPoints ? plural(left, 'очко', 'очка', 'очков') : plural(left, 'задача', 'задачи', 'задач')}.` : 'По текущему темпу спринт закроется вовремя.') : null,
      risks.length ? `Риски: ${risks.join(' ')}` : (d ? 'Рисков пока не видно: нагрузка в норме, у всех задач есть исполнитель.' : null),
      left === null && sprint.status !== 'closed' ? 'Прогноз по темпу — со второго дня спринта.' : null,
    ].filter(Boolean).join(' ');
    return {
      planned, done: inSprint.filter((r) => r.closed_at).reduce((n, r) => n + w(r), 0),
      added: rows.filter((r) => r.after_start && r.still).reduce((n, r) => n + w(r), 0),
      waitingOverDay: waiting?.n ?? 0, series, hint, unit: byPoints ? 'points' : 'tasks',
    };
  }

  // ── п. 6: завершение ──

  async closePreview(v: Viewer, id: string) {
    const d = await this.detail(v, id);
    const unfinished = d.tasks.filter((t) => !t.done);
    const space = await this.space(v, d.space.id);
    const next = await this.db.one<{ name: string }>(
      `SELECT name FROM sprints WHERE space_id = $1 AND status = 'planned' AND starts_on > $2::date ORDER BY starts_on LIMIT 1`, [space.id, d.sprint.endsOn]);
    const nextRange = sprintRange({ from: addDays(d.sprint.endsOn, 1), startDow: space.start_dow, weeks: space.duration_weeks === 2 ? 2 : 1 });
    const seq = (await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sprints WHERE space_id = $1`, [space.id]))!.n + 1;
    const nextName = next?.name ?? sprintName(space.name_template, nextRange.starts, { seq, ends: nextRange.ends });
    return {
      sprint: d.sprint, done: d.tasks.filter((t) => t.done).length, total: d.tasks.length, notDone: unfinished.length,
      keyResults: { done: d.keyResults.filter((k) => k.done).length, total: d.keyResults.length },
      unfinished, nextName, carryOver: space.carry_over, autoCreate: space.auto_create, retro: d.sprint.retro,
    };
  }

  /**
   * «Завершить и начать Спринт 49»: незавершённое — куда выбрали, следующий спринт создаётся
   * (если включено), «Что меняем» из ретро — задача нового спринта. Итоги остаются в истории.
   */
  async close(v: Viewer, id: string, dto: { moves?: { taskId: string; to: 'next' | 'backlog' }[]; defaultTo?: 'next' | 'backlog'; retro?: { helped?: string; hindered?: string; change?: string }; startNext?: boolean }, createTask?: (projectId: string, title: string, sprintId: string) => Promise<string | null>) {
    const { sprint, space } = await this.sprint(v, id);
    if (sprint.status === 'closed') throw AppException.conflict('Спринт уже завершён');
    if (sprint.starts_on > today()) throw AppException.conflict('Спринт ещё не начался — завершить его можно после старта');
    const d = await this.detail(v, id);
    const chart = await this.chart(v, id, space.scrum ? 'points' : 'tasks');
    let next: SprintRow | null = null;
    const wantNext = dto.startNext !== false && (space.auto_create || dto.startNext === true || (dto.moves ?? []).some((m) => m.to === 'next') || dto.defaultTo === 'next');
    if (wantNext) {
      next = (await this.db.one<SprintRow>(`SELECT * FROM sprints WHERE space_id = $1 AND status = 'planned' AND starts_on > $2::date ORDER BY starts_on LIMIT 1`, [space.id, sprint.ends_on])) ?? null;
      if (next) next = this.norm(next);
      else next = await this.createSprintRaw(space, v.userId, { from: addDays(sprint.ends_on, 1) });
    }
    const moveOf = new Map((dto.moves ?? []).map((m) => [String(m.taskId), m.to]));
    const def = dto.defaultTo ?? (space.carry_over === 'backlog' ? 'backlog' : 'next');
    for (const t of d.tasks.filter((x) => !x.done)) {
      const to = moveOf.get(t.id) ?? def;
      await this.setTaskSprint(v.tenantId, t.id, to === 'next' && next ? next.id : null, v.userId, { silent: true });
    }
    const retro = dto.retro ? {
      helped: String(dto.retro.helped ?? '').slice(0, 2000), hindered: String(dto.retro.hindered ?? '').slice(0, 2000), change: String(dto.retro.change ?? '').slice(0, 2000),
    } : sprint.retro;
    const donePoints = d.tasks.filter((t) => t.done).reduce((n, t) => n + (t.points ?? 0), 0);
    const plannedPoints = d.tasks.reduce((n, t) => n + (t.points ?? 0), 0);
    const onTime = d.tasks.filter((t) => t.done && (!t.deadlineAt || true)).length;
    const summary = {
      done: d.tasks.filter((t) => t.done).length, total: d.tasks.length, planned: chart.planned, added: chart.added,
      donePoints, plannedPoints, keyResultsDone: d.keyResults.filter((k) => k.done).length, keyResultsTotal: d.keyResults.length,
      onTime, goalReached: d.keyResults.length ? d.keyResults.every((k) => k.done) : d.tasks.length > 0 && d.tasks.every((t) => t.done),
      impediments: Number((await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sprint_impediments WHERE sprint_id = $1`, [sprint.id]))?.n ?? 0),
      impedimentsResolved: Number((await this.db.one<{ n: number }>(`SELECT count(*)::int AS n FROM sprint_impediments WHERE sprint_id = $1 AND status = 'resolved'`, [sprint.id]))?.n ?? 0),
      movedNext: d.tasks.filter((t) => !t.done && (moveOf.get(t.id) ?? def) === 'next').length,
    };
    await this.db.query(`UPDATE sprints SET status = 'closed', closed_at = now(), retro = $2::jsonb, summary = $3::jsonb WHERE id = $1`,
      [sprint.id, retro ? JSON.stringify(retro) : null, JSON.stringify(summary)]);
    // «Что меняем» → задача нового спринта
    if (next && retro?.change?.trim() && createTask && space.kind === 'project') {
      // #5660 п. 1: такой вывод уже лежит незакрытой задачей — вторую не заводим
      const open = await this.db.many<{ id: string; title: string }>(
        `SELECT DISTINCT t.id::text, t.title FROM sprints s JOIN tasks t ON t.id = s.retro_task_id
          WHERE s.space_id = $1 AND t.closed_at IS NULL AND t.deleted_at IS NULL`, [space.id]);
      const change = retro.change.trim();
      const same = open.find((t) => sameConclusion(t.title.replace(/^[^:]{1,140}:\s*/, ''), change));
      const taskId = same?.id ?? await createTask(String(space.project_id), `Вывод «${sprint.name}»: ${change}`.slice(0, 250), next.id).catch(() => null);
      if (taskId) await this.db.query(`UPDATE sprints SET retro_task_id = $2 WHERE id = $1`, [sprint.id, taskId]);
    }
    if (next && next.status === 'planned' && next.starts_on <= today()) await this.start(next.id);
    this.realtime?.emitToTenant(v.tenantId, 'sprint.changed', { sprintId: sprint.id });
    return { closed: sprint.id, nextId: next?.id ?? null, summary };
  }

  /** Старт: фиксируем «запланировано», статус — идёт. */
  async start(sprintId: string) {
    await this.db.query(
      `UPDATE sprints s SET status = 'active', started_at = COALESCE(started_at, now()),
              planned_count = COALESCE(planned_count, (SELECT count(*) FROM tasks t WHERE t.sprint_id = s.id AND t.deleted_at IS NULL)),
              planned_points = COALESCE(planned_points, (SELECT COALESCE(sum(story_points), 0) FROM tasks t WHERE t.sprint_id = s.id AND t.deleted_at IS NULL))
        WHERE id = $1 AND status = 'planned'`, [sprintId]);
  }

  // ── п. 7: итоги ──

  async results(v: Viewer, spaceId: string, unit: 'tasks' | 'points' = 'tasks') {
    const space = await this.space(v, spaceId);
    const byPoints = unit === 'points' && space.scrum;
    const rows = (await this.db.many<SprintRow>(`SELECT * FROM sprints WHERE space_id = $1 AND status = 'closed' ORDER BY ends_on DESC LIMIT 8`, [space.id])).map((r) => this.norm(r)).reverse();
    const bars = rows.map((r) => {
      const s = (r.summary ?? {}) as Record<string, number>;
      return { id: r.id, number: r.number, name: r.name, done: byPoints ? (s.donePoints ?? 0) : (s.done ?? 0), planned: byPoints ? (s.plannedPoints ?? 0) : (s.total ?? 0), goalReached: !!s.goalReached };
    });
    const last = rows[rows.length - 1];
    const lastS = (last?.summary ?? {}) as Record<string, number>;
    const waitRow = await this.db.one<{ avg: number | null }>(
      `SELECT avg(extract(epoch FROM t.closed_at - tr.changed_at) / 86400) AS avg
         FROM tasks t JOIN LATERAL (SELECT min(changed_at) AS changed_at FROM task_status_transitions x WHERE x.task_id = t.id AND x.to_stage IN ('testing', 'review')) tr ON tr.changed_at IS NOT NULL
        WHERE t.sprint_id = ANY($1::bigint[]) AND t.closed_at IS NOT NULL`, [rows.map((r) => r.id)]);
    const onTime = await this.db.one<{ ok: number; all: number }>(
      `SELECT count(*) FILTER (WHERE t.deadline_at IS NULL OR t.closed_at <= t.deadline_at)::int AS ok, count(*)::int AS all
         FROM tasks t WHERE t.sprint_id = $1 AND t.closed_at IS NOT NULL`, [last?.id ?? null]);
    const doneSeq = bars.map((b) => b.done);
    const withGoal = rows.filter((r) => !!r.goal || Number((r.summary as Record<string, unknown> | null)?.keyResultsTotal ?? 0) > 0);
    const goals = withGoal.filter((r) => (r.summary as Record<string, unknown> | null)?.goalReached).length;
    // п. 11: у команды — итоги по каждому проекту отдельно (последний спринт)
    const byProject = space.kind === 'team' && last ? await this.db.many<{ name: string; done: number; total: number }>(
      `SELECT p.name, count(*) FILTER (WHERE t.closed_at IS NOT NULL)::int AS done, count(*)::int AS total
         FROM tasks t JOIN projects p ON p.id = t.project_id
        WHERE t.deleted_at IS NULL AND (t.sprint_id = $1 OR t.id IN (SELECT task_id FROM sprint_task_events WHERE sprint_id = $1 AND kind = 'added'))
        GROUP BY p.name ORDER BY p.name`, [last.id]) : [];
    return {
      unit: byPoints ? 'points' : 'tasks',
      last: last ? {
        name: last.name, number: last.number, done: byPoints ? (lastS.donePoints ?? 0) : (lastS.done ?? 0), total: byPoints ? (lastS.plannedPoints ?? 0) : (lastS.total ?? 0),
        retro: last.retro, reviewNotes: last.review_notes, impediments: lastS.impediments ?? 0, impedimentsResolved: lastS.impedimentsResolved ?? 0,
      } : null,
      avg: average(doneSeq), onTime: onTime ? { ok: onTime.ok, all: onTime.all } : null,
      avgWaitDays: waitRow?.avg != null ? Math.round(Number(waitRow.avg) * 10) / 10 : null,
      goals: { reached: goals, total: withGoal.length },
      bars, advice: sizeAdvice(doneSeq, byPoints ? 'очков' : 'задач') ?? (rows.length ? 'Совет по объёму следующего спринта появится после двух завершённых спринтов.' : null), byProject,
      // 01.12 (п. 4): подпись «среднее за N спринтов» — по реальному числу, а не «за 5»
      sprints: rows.length,
    };
  }
}
