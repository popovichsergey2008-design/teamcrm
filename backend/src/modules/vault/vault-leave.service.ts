import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AuthUser } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { onChecklistDone } from '../tasks/task-hooks';
import { TasksService } from '../tasks/tasks.service';
import { onAfterLeave, onBeforeLeave } from '../users/leave-hooks';
import { UsersService } from '../users/users.service';
import { VaultService } from './vault.service';
import { ACTION_TEXT, LeaveAction, leaveActions, leaveLines, markOf, NONE } from './vault-rules';

export interface LeaveRow {
  id: string; service: string; sectionId: string; owner: { id: string; name: string };
  isOwner: boolean; isUser: boolean; mail: boolean; phone: boolean; seenAt: Date | null; actions: LeaveAction[];
}
const TASK_DAYS = 3;

/** #5682, п. 5: сотрудник уходит — какие доступы под угрозой, кому их передать, чек-лист новому владельцу. */
@Injectable()
export class VaultLeaveService implements OnModuleInit {
  private readonly log = new Logger('VaultLeave');

  constructor(private readonly db: DbService, private readonly vault: VaultService, private readonly users: UsersService, private readonly tasks: TasksService) {}

  onModuleInit() {
    onBeforeLeave(async (tenantId, userId) => {
      if (!this.vault.enabled(tenantId)) return;
      const n = (await this.touched(tenantId, userId)).length;
      if (n) throw AppException.conflict(`На сотруднике доступы компании: ${n}. Сначала передайте их в окне «Что будет с доступами»`, { vaultLeave: true, count: n });
      this.orphans.set(userId, await this.sectionsOf(tenantId, userId));
    });
    // доступов на человеке не было, но за раздел он отвечал — владелец должен об этом узнать
    onAfterLeave(async (tenantId, userId) => {
      const sections = this.orphans.get(userId) ?? [];
      this.orphans.delete(userId);
      if (sections.length) await this.tellLeave(tenantId, userId, [], sections);
    });
    onChecklistDone((c) => this.done(c));
  }

  /** За какие разделы отвечал уходящий: триггер базы снимет его при отключении, поэтому узнаём заранее. */
  private readonly orphans = new Map<string, { id: string; name: string }[]>();
  private sectionsOf(tenantId: string, userId: string) {
    return this.db.many<{ id: string; name: string }>(`SELECT id::text, name FROM vault_sections WHERE tenant_id=$1 AND responsible_user_id=$2::bigint ORDER BY position, id`, [tenantId, userId]);
  }

  /**
   * #5698 п. 2, #5701: кто ушёл, какими доступами владел, какие пароли видел, что сменить и кто теперь отвечает.
   * Ответственному за раздел; не назначен или ушёл он сам — владельцам. Тому, кто отключал, тоже: это список дел.
   */
  private async tellLeave(tenantId: string, userId: string, list: { row: LeaveRow; next: string }[], orphans: { id: string; name: string }[]) {
    try {
      const people = new Map((await this.db.many<{ id: string; full_name: string }>(
        `SELECT id::text, full_name FROM users WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, [userId, ...list.map((x) => x.next)]])).map((x) => [x.id, x.full_name]));
      const gone = people.get(String(userId)) ?? 'сотрудник';
      const watch = await this.vault.watchers(tenantId, [...new Set(list.map((x) => x.row.sectionId))]);
      const by = new Map<string, { row: LeaveRow; next: string }[]>();
      for (const x of list) for (const to of watch.get(x.row.sectionId) ?? []) by.set(to, [...(by.get(to) ?? []), x]);
      const owners = orphans.length ? await this.vault.owners(tenantId) : [];
      for (const to of new Set([...by.keys(), ...owners])) {
        const mine = by.get(to) ?? [];
        const lines = leaveLines(mine.map(({ row, next }) => ({ service: row.service, isOwner: row.isOwner, seen: !!row.seenAt, actions: row.actions, next: people.get(next) ?? '' })));
        if (owners.includes(to)) lines.push(`Без ответственного: ${orphans.map((s) => `«${s.name}»`).join(', ')}. Назначьте нового в правах раздела.`);
        const n = mine.filter((x) => x.row.actions.includes('password')).length;
        const one = new Set(mine.map((x) => x.row.sectionId));
        await this.vault.tell(tenantId, [to], {
          eventKey: 'vault.leave', path: one.size === 1 ? `/vault/${[...one][0]}` : '/vault',
          title: n ? `Отключён сотрудник ${gone}. Сменить паролей: ${n}` : `Отключён сотрудник ${gone}: проверьте доступы`, body: lines.join('\n'),
        });
      }
    } catch (e) { this.log.warn(`уведомление об уходе ${userId}: ${(e as Error).message}`); }
  }

  /** Все доступы, к которым человек имел отношение. */
  private async touched(tenantId: string, userId: string): Promise<LeaveRow[]> {
    const [rows, ctx, seen] = await Promise.all([
      this.vault.rows(tenantId), this.vault.context(tenantId),
      // пароль знает и тот, кто его открывал, и тот, кто сам его внёс
      this.db.many<{ item_id: string; at: Date }>(
        `SELECT item_id::text, max(at) AS at FROM vault_log WHERE tenant_id=$1 AND user_id=$2::bigint AND item_id IS NOT NULL
            AND (action IN ('show','copy','create') OR (action='update' AND details @> '{"changes":[{"field":"пароль"}]}'::jsonb)) GROUP BY item_id`, [tenantId, userId]),
    ]);
    const seenAt = new Map(seen.map((s) => [s.item_id, s.at]));
    return rows.map((r): LeaveRow => {
      const mine = (kind: 'email' | 'phone') => (r.contacts ?? []).some((c) => c.kind === kind
        && markOf({ kind, value: c.value, isPersonal: c.is_personal, personalUserId: c.personal_user_id }, ctx.company, ctx.people).person?.id === String(userId));
      const at = r.password_enc ? seenAt.get(r.id) ?? null : null;
      const f = { isOwner: r.owner_user_id === String(userId), isUser: r.user_ids.includes(String(userId)), mail: mine('email'), phone: mine('phone') };
      const actual = at && (!r.password_changed_at || at >= r.password_changed_at) ? at : null;
      return { id: r.id, service: r.service, sectionId: r.section_id, owner: { id: r.owner_user_id, name: r.owner_name }, ...f, seenAt: actual,
        actions: leaveActions({ ...f, seenAt: at, hasPassword: !!r.password_enc, passwordChangedAt: r.password_changed_at }) };
    }).filter((x) => x.actions.length > 0);
  }

  private async mayRemove(u: AuthUser) {
    const a = await this.vault.access(u);
    const r = await this.db.one<{ code: string }>(`SELECT r.code FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND u.id=$2::bigint`, [u.tenantId, u.userId]);
    if (r?.code !== 'owner' && r?.code !== 'manager') throw AppException.forbidden('Сотрудников отключает руководитель');
    return { a, role: r.code };
  }

  /** Окно перед удалением. Разделы, которые руководителю не открыты, — только числом. */
  async plan(u: AuthUser, userId: string) {
    const { a } = await this.mayRemove(u);
    const all = await this.touched(u.tenantId, userId);
    const items = all.filter((x) => (a.perms.get(x.sectionId) ?? NONE).list);
    return { items, hidden: all.length - items.length };
  }

  async leave(u: AuthUser, userId: string, p: { owners: Record<string, string>; createTask: boolean }) {
    const { a, role } = await this.mayRemove(u);
    if (!/^\d+$/.test(userId)) throw AppException.notFound('Сотрудник не найден');
    const all = await this.touched(u.tenantId, userId);
    const boss = await this.db.one<{ id: string }>(
      `SELECT u.id::text FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND r.code='owner' AND u.is_active AND u.id <> $2::bigint ORDER BY u.id LIMIT 1`, [u.tenantId, userId]);
    const next = new Map<string, string>();
    for (const x of all) {
      const visible = (a.perms.get(x.sectionId) ?? NONE).list;
      // закрытый для руководителя раздел — владельцу пространства; без выбора — нынешнему владельцу карточки
      const to = visible ? p.owners[x.id] ?? (x.isOwner ? undefined : x.owner.id) : x.isOwner ? boss?.id : x.owner.id;
      if (!to || to === String(userId)) throw AppException.validation(`Выберите нового владельца: ${visible ? x.service : 'доступы закрытых разделов'}`, { itemId: visible ? x.id : null });
      next.set(x.id, String(to));
    }
    const ids = [...new Set(next.values())];
    const live = await this.db.many<{ id: string }>(
      `SELECT u.id::text FROM users u JOIN roles r ON r.id=u.role_id WHERE u.tenant_id=$1 AND u.is_active AND r.code <> 'client' AND u.id = ANY($2::bigint[])`, [u.tenantId, ids]);
    const chosen = all.filter((x) => p.owners[x.id] || x.isOwner).map((x) => next.get(x.id)!);
    if (chosen.some((id) => !live.some((l) => l.id === id))) throw AppException.validation('Новый владелец должен быть действующим сотрудником');
    const gone = await this.db.one<{ full_name: string }>(`SELECT full_name FROM users WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, userId]);

    const orphans = await this.sectionsOf(u.tenantId, userId);
    // отключаем первым: не дали отключить (последний владелец, основатель) — доступы не тронуты; права закрывает триггер базы
    await this.users.updateUser(u.tenantId, userId, { isActive: false }, { actorId: u.userId, actorRole: role, leaveHandled: true });
    await this.db.withTransaction(async (c) => {
      for (const x of all) {
        if (x.isOwner) await c.query(`UPDATE vault_items SET owner_user_id=$3::bigint, updated_at=now() WHERE tenant_id=$1 AND id=$2::bigint`, [u.tenantId, x.id, next.get(x.id)]);
        await this.vault.write(c, u, a.name, 'leave', x, { whom: gone?.full_name ?? '', actions: x.actions });
      }
    });
    void this.tellLeave(u.tenantId, userId, all.map((row) => ({ row, next: next.get(row.id)! })), orphans);
    const tasks: { id: string; projectId: string }[] = [];
    let taskError: string | null = null;
    if (p.createTask) {
      const by = new Map<string, LeaveRow[]>();
      for (const x of all) { const to = live.some((l) => l.id === next.get(x.id)) ? next.get(x.id)! : boss?.id ?? u.userId; by.set(to, [...(by.get(to) ?? []), x]); }
      for (const [to, list] of by) {
        try { tasks.push(await this.checklist(u, to, gone?.full_name ?? 'сотрудника', list)); } catch (e) { taskError = (e as Error).message; }
      }
    }
    return { tasks, taskError }; // без «ok»: с ним общая обёртка ответа не кладёт поля в data
  }

  private async checklist(u: AuthUser, to: string, name: string, list: LeaveRow[]) {
    const project = await this.db.one<{ id: string }>(
      `SELECT p.id::text FROM projects p WHERE p.tenant_id=$1 AND p.status <> 'archived'
        ORDER BY (p.owner_user_id = $2::bigint OR EXISTS (SELECT 1 FROM project_members m WHERE m.project_id=p.id AND m.user_id=$2::bigint)) DESC NULLS LAST, p.id LIMIT 1`, [u.tenantId, to]);
    if (!project) throw AppException.validation('В пространстве нет проекта для задачи');
    const steps = list.flatMap((x) => x.actions.map((action) => ({ itemId: x.id, action, text: `${x.service}: ${ACTION_TEXT[action]}` })));
    const t = await this.tasks.create(u.tenantId, {
      projectId: project.id, title: `Доступы после ухода: ${name}`.slice(0, 200), assigneeId: to,
      description: 'Создана при отключении сотрудника. Отметьте пункт, когда сделали, — карточка в «Доступах» обновится.',
      deadlineAt: new Date(Date.now() + TASK_DAYS * 86_400_000).toISOString(), checklist: steps.map((s) => s.text), requiresApproval: false,
    }, u.userId, { exactChecklist: true, workloadChecked: true });
    const saved = await this.db.many<{ id: string }>(`SELECT id::text FROM task_checklist_items WHERE tenant_id=$1 AND task_id=$2 ORDER BY position, id`, [u.tenantId, t.id]);
    for (const [i, s] of steps.entries()) {
      if (saved[i]) await this.db.query(`INSERT INTO vault_checklist (checklist_item_id, item_id, action) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING`, [saved[i].id, s.itemId, s.action]);
    }
    return { id: String(t.id), projectId: project.id };
  }

  /** Пункт отметили — карточка обновилась. Только если отметил исполнитель задачи или владелец пространства. */
  private async done(c: { tenantId: string; taskId: string; itemId: string; userId: string }) {
    const r = await this.db.one<{ id: string; service: string; action: LeaveAction; name: string }>(
      `SELECT i.id::text, i.service, v.action, w.full_name AS name
         FROM vault_checklist v JOIN task_checklist_items k ON k.id=v.checklist_item_id JOIN tasks t ON t.id=k.task_id
         JOIN vault_items i ON i.id=v.item_id AND i.deleted_at IS NULL AND i.tenant_id=$1
         JOIN users w ON w.id=$4::bigint AND w.tenant_id=$1 AND w.is_active JOIN roles r ON r.id=w.role_id
        WHERE v.checklist_item_id=$2::bigint AND t.id=$3::bigint AND t.tenant_id=$1 AND (t.assignee_id=w.id OR r.code='owner')`, [c.tenantId, c.itemId, c.taskId, c.userId]);
    if (!r) return;
    await this.db.withTransaction(async (q) => {
      if (r.action === 'password') await q.query(`UPDATE vault_items SET password_changed_at=now(), updated_at=now() WHERE id=$1::bigint`, [r.id]);
      await this.vault.write(q, c, r.name, r.action === 'password' ? 'password_changed' : 'checklist', r, { step: ACTION_TEXT[r.action] });
    });
    if (r.action === 'password') void this.vault.tellChange(c, r.name, r.id, 'password');
  }
}
