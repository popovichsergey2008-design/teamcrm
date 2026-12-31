import { nowIn } from '../../common/time/human';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { AppException } from '../../common/http/app-exception';
import { AiService } from '../ai/ai.service';
import { ChatsRepository } from '../chats/chats.repository';
import { RealtimeService } from '../realtime/realtime.service';
import { TasksService } from '../tasks/tasks.service';
import { SprintsService, SpaceRow, Viewer } from './sprints.service';
import { SprintsReportService, sprintPath } from './sprints-report.service';



/**
 * Режим Scrum (#5079 п. 12, #5078): ежедневный стендап от QEVO Bot. Черновик «Вчера /
 * Сегодня / Мешает» собирается из задач и чатов за прошлый рабочий день; человек
 * подтверждает или правит — без подтверждения ничего не публикуется. Препятствия уходят
 * скрам-мастеру с кнопками «Создать задачу» и «Написать».
 */
@Injectable()
export class SprintsScrumService {
  private readonly log = new Logger('SprintsScrum');
  constructor(
    private readonly db: DbService,
    private readonly sprints: SprintsService,
    private readonly report: SprintsReportService,
    private readonly chats: ChatsRepository,
    private readonly tasks: TasksService,
    @Optional() private readonly ai?: AiService,
    @Optional() private readonly realtime?: RealtimeService,
  ) {}

  /** Сегодня у человека: пояс профиля, потом пространства. */
  private async todayFor(tenantId: string, userId: string): Promise<string> {
    return nowIn(await this.sprints.tzOf({ tenantId, userId, role: 'owner' })).day;
  }

  /** Черновик стендапа человека за день (создаётся, если ещё нет). */
  async draftFor(space: SpaceRow, sprintId: string, userId: string, onDay?: string) {
    const day = onDay ?? await this.todayFor(space.tenant_id, userId);
    const have = await this.db.one<{ id: string; yesterday: string | null; today: string | null; blockers: string | null; status: string }>(
      `SELECT id::text, yesterday, today, blockers, status FROM sprint_standups WHERE sprint_id = $1 AND user_id = $2 AND day = $3::date`, [sprintId, userId, day]);
    if (have) return have;
    const prev = await this.db.one<{ d: string }>(`SELECT (CASE extract(isodow FROM $1::date) WHEN 1 THEN $1::date - 3 ELSE $1::date - 1 END)::text AS d`, [day]);
    const since = prev?.d ?? day;
    const closed = await this.db.many<{ title: string }>(
      `SELECT title FROM tasks WHERE tenant_id = $1 AND assignee_id = $2 AND closed_at::date >= $3::date AND closed_at::date < $4::date AND deleted_at IS NULL
          AND sprint_id = $5 LIMIT 8`,
      [space.tenant_id, userId, since, day, sprintId]);
    const moved = await this.db.many<{ title: string; to_stage: string }>(
      `SELECT DISTINCT ON (t.id) t.title, tr.to_stage FROM task_status_transitions tr JOIN tasks t ON t.id = tr.task_id
        WHERE tr.tenant_id = $1 AND tr.actor_user_id = $2 AND tr.changed_at::date >= $3::date AND tr.changed_at::date < $4::date AND t.closed_at IS NULL
          AND t.sprint_id = $5
        ORDER BY t.id, tr.changed_at DESC LIMIT 8`, [space.tenant_id, userId, since, day, sprintId]).catch(() => []);
    const inWork = await this.db.many<{ title: string }>(
      `SELECT title FROM tasks WHERE sprint_id = $1 AND assignee_id = $2 AND closed_at IS NULL AND deleted_at IS NULL ORDER BY deadline_at NULLS LAST LIMIT 6`, [sprintId, userId]);
    const problems = await this.db.many<{ body: string; at: string }>(
      `SELECT left(m.body, 200) AS body, to_char(m.created_at AT TIME ZONE 'Europe/Moscow', 'Dy HH24:MI') AS at FROM chat_messages m
         JOIN chats c ON c.id = m.chat_id
        WHERE m.tenant_id = $1 AND m.author_id = $2 AND m.created_at::date >= $3::date AND m.created_at::date <= $4::date AND m.deleted_at IS NULL
          AND (c.project_id = ANY($5::bigint[]) OR c.linked_project_id = ANY($5::bigint[])
               OR m.task_id IN (SELECT id FROM tasks WHERE sprint_id = $6))
          AND m.body ~* '(не могу|нет доступа|мешает|блок|завис|не работает|жду|ошибк|сломал)' ORDER BY m.created_at DESC LIMIT 3`,
      [space.tenant_id, userId, since, day, await this.sprints.projectIdsOf(space), sprintId]).catch(() => []);
    const yesterday = [
      closed.length ? `закрыл ${closed.map((t) => `«${t.title}»`).join(', ')}` : null,
      ...moved.filter((m) => ['testing', 'review'].includes(m.to_stage)).map((m) => `отправил на проверку «${m.title}»`),
    ].filter(Boolean).join(', ') || 'задачи не закрывались';
    const today = inWork.length ? inWork.map((t) => t.title).join(', ') : 'задач в спринте нет';
    let blockers = problems.length ? `${problems[0].body} (из чата, ${problems[0].at})` : '';
    if (problems.length && this.ai) {
      try {
        const raw = await this.ai.generate(space.tenant_id, 'Из сообщений человека выдели одно препятствие в работе, коротко (до 15 слов). Если препятствия нет — ответь пустой строкой.',
          problems.map((p) => `${p.at}: ${p.body}`).join('\n'), 'sprint_standup', { promptKey: 'sprint.standup_blocker', promptTitle: 'Спринты: препятствие из стендапа' });
        const t = String(raw ?? '').trim().replace(/^["«]|["»]$/g, '');
        blockers = t ? `${t} (из чата, ${problems[0].at})` : '';
      } catch { /* без модели — как есть */ }
    }
    const row = await this.db.one<{ id: string; yesterday: string; today: string; blockers: string; status: string }>(
      `INSERT INTO sprint_standups (tenant_id, sprint_id, user_id, day, yesterday, today, blockers) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT (sprint_id, user_id, day) DO UPDATE SET day = EXCLUDED.day RETURNING id::text, yesterday, today, blockers, status`,
      [space.tenant_id, sprintId, userId, day, yesterday, today, blockers || null]);
    return row!;
  }

  async myDraft(v: Viewer, sprintId: string) {
    const { space } = await this.sprints.sprint(v, sprintId);
    if (!space.scrum) throw AppException.validation('Стендап есть только в режиме Scrum');
    return this.draftFor(space, sprintId, v.userId);
  }

  /** «Отправить»: публикуем в чат проекта (или фиксируем для Telegram); препятствие — скрам-мастеру. */
  async send(v: Viewer, sprintId: string, dto: { yesterday?: string; today?: string; blockers?: string }) {
    const { space, sprint } = await this.sprints.sprint(v, sprintId);
    const d = await this.draftFor(space, sprintId, v.userId);
    if (d.status === 'sent') return { ok: true, already: true };
    const y = String(dto.yesterday ?? d.yesterday ?? '').slice(0, 1000);
    const t = String(dto.today ?? d.today ?? '').slice(0, 1000);
    const b = String(dto.blockers ?? d.blockers ?? '').slice(0, 1000).trim();
    await this.db.query(`UPDATE sprint_standups SET yesterday = $2, today = $3, blockers = $4, status = 'sent', sent_at = now() WHERE id = $1`, [d.id, y, t, b || null]);
    // #5746: отправил — черновик во «Входящих» больше не нужен
    await this.db.query(
      `UPDATE notification_inbox SET done_at = now(), read_at = COALESCE(read_at, now())
        WHERE tenant_id = $1 AND user_id = $2 AND event_key = 'sprint' AND path LIKE '%standup=%' AND done_at IS NULL`, [v.tenantId, v.userId]).catch(() => undefined);
    const me = await this.db.one<{ name: string }>(`SELECT full_name AS name FROM users WHERE id = $1`, [v.userId]);
    if (space.standup_channel === 'chat' && space.kind === 'project' && space.project_id) {
      const chat = await this.chats.ensureProjectChat(v.tenantId, String(space.project_id));
      const body = `🗓 Стендап · ${me?.name ?? ''}\nВчера: ${y}\nСегодня: ${t}${b ? `\nМешает: ${b}` : ''}`;
      const message = await this.chats.addMessage({ tenantId: v.tenantId, chatId: String(chat.id), authorId: v.userId, body, fileId: null, isAi: false });
      this.realtime?.emitToUsers(v.tenantId, await this.chats.teamIds(v.tenantId), 'chat.message', { chatId: String(chat.id), message });
    }
    if (b) {
      const imp = await this.db.one<{ id: string }>(
        `INSERT INTO sprint_impediments (tenant_id, sprint_id, user_id, standup_id, text) VALUES ($1, $2, $3, $4, $5) RETURNING id::text`,
        [v.tenantId, sprintId, v.userId, d.id, b]);
      const sm = space.scrum_master_id ? await this.db.one<{ id: string; email: string }>(`SELECT id::text, email FROM users WHERE id = $1`, [space.scrum_master_id]) : null;
      if (sm) {
        await this.report.notify(v.tenantId, sprintId, sm, `imp:${imp!.id}`, {
          title: `Препятствие · ${sprint.name}`, body: `${b} · ${me?.name ?? ''}`, path: sprintPath(sprintId, 'board', true) + '&standup=1',
          buttons: [{ text: 'Создать задачу', path: sprintPath(sprintId, 'board', true) + `&imp=${imp!.id}` }, { text: 'Написать', path: '/chat' }],
        });
      }
    }
    return { ok: true };
  }

  /** Сводка стендапа команды (видит вся команда): кто что делает, препятствия, кто не ответил. */
  async teamStandup(v: Viewer, spaceId: string, day?: string) {
    const space = await this.sprints.space(v, spaceId);
    const cur = await this.sprints.currentSprint(space);
    if (!cur) return { sprint: null, rows: [], impediments: [] };
    const d = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : await this.todayFor(v.tenantId, v.userId);
    const people = await this.report.people(space, cur.id);
    const rows = await this.db.many<{ user_id: string; today: string | null; blockers: string | null; status: string; reminded_at: Date | null }>(
      `SELECT user_id::text, today, blockers, status, reminded_at FROM sprint_standups WHERE sprint_id = $1 AND day = $2::date`, [cur.id, d]);
    const by = new Map(rows.map((r) => [r.user_id, r]));
    const imps = await this.db.many<{ id: string; text: string; status: string; name: string | null; task_id: string | null; user_id: string | null }>(
      `SELECT i.id::text, i.text, i.status, u.full_name AS name, i.task_id::text, i.user_id::text FROM sprint_impediments i LEFT JOIN users u ON u.id = i.user_id
        WHERE i.sprint_id = $1 ORDER BY (i.status = 'open') DESC, i.created_at DESC LIMIT 30`, [cur.id]);
    const sm = space.scrum_master_id ? await this.db.one<{ name: string }>(`SELECT full_name AS name FROM users WHERE id = $1`, [space.scrum_master_id]) : null;
    const [hh, mm] = (space.standup_time || '10:00').split(':').map(Number);
    const remindAt = `${String(hh + Math.floor((mm + 30) / 60)).padStart(2, '0')}:${String((mm + 30) % 60).padStart(2, '0')}`;
    return {
      sprint: { id: cur.id, name: cur.name }, day: d, scrumMaster: sm?.name ?? null,
      // 01.12 (п. 11): стендап выключен — напоминаний не будет, и обещать их нельзя
      enabled: space.standup_enabled,
      rows: people.map((p) => {
        const r = by.get(p.id);
        return {
          userId: p.id, name: p.name, sent: r?.status === 'sent', today: r?.status === 'sent' ? r.today : null,
          blockers: r?.status === 'sent' ? r.blockers : null, remindAt: r?.status === 'sent' || !space.standup_enabled ? null : remindAt,
        };
      }),
      impediments: imps.map((i) => ({ id: i.id, text: i.text, status: i.status, name: i.name, taskId: i.task_id, userId: i.user_id })),
    };
  }

  async impedimentToTask(v: Viewer, sprintId: string, impId: string) {
    const { space } = await this.sprints.sprint(v, sprintId);
    const imp = await this.db.one<{ text: string; user_id: string | null; task_id: string | null }>(
      `SELECT text, user_id::text, task_id::text FROM sprint_impediments WHERE id = $1 AND sprint_id = $2`, [impId, sprintId]);
    if (!imp) throw AppException.notFound('Препятствие не найдено');
    if (imp.task_id) return { taskId: imp.task_id };
    if (!space.project_id) throw AppException.validation('Выберите проект задачи');
    const t = await this.tasks.create(v.tenantId, {
      projectId: String(space.project_id), title: `Снять препятствие: ${imp.text}`.slice(0, 250), assigneeId: v.userId, confirmedWithoutTags: true,
      description: `Препятствие со стендапа${imp.user_id ? '' : ''}. Спринт: ${sprintId}.`,
    } as never, v.userId);
    await this.sprints.setTaskSprint(v.tenantId, String(t.id), sprintId, v.userId);
    await this.db.query(`UPDATE sprint_impediments SET task_id = $2 WHERE id = $1`, [impId, t.id]);
    return { taskId: String(t.id), projectId: String(space.project_id) };
  }

  async resolveImpediment(v: Viewer, sprintId: string, impId: string) {
    await this.sprints.sprint(v, sprintId);
    await this.db.query(`UPDATE sprint_impediments SET status = 'resolved', resolved_at = now() WHERE id = $1 AND sprint_id = $2`, [impId, sprintId]);
    return { ok: true };
  }
}
