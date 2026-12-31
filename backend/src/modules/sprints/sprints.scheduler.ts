import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { TasksService } from '../tasks/tasks.service';
import { SprintsService, SpaceRow, Viewer } from './sprints.service';
import { SprintsReportService, sprintPath } from './sprints-report.service';
import { SprintsScrumService } from './sprints-scrum.service';
import { SprintsAiService } from './sprints-ai.service';
import { addDays, plural } from './sprint-rules';
import { nowIn } from '../../common/time/human';

const TICK_MS = 5 * 60_000;
const minus = (hm: string, min: number) => { const [h, m] = hm.split(':').map(Number); const t = Math.max(0, h * 60 + m - min); return `${String(Math.floor(t / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; };

/**
 * Расписание спринтов (#5079): автосоздание следующего спринта, старт в день начала,
 * напоминание ответственному за 30 минут до старта (п. 0), «Спринт начался» и «до конца
 * остался день» (п. 8), завершение по дате (п. 6), стендап в назначенное время и одно
 * напоминание через 30 минут (п. 12.3).
 */
@Injectable()
export class SprintsScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('SprintsScheduler');
  private timer: NodeJS.Timeout | null = null;
  private busy = false;
  constructor(
    private readonly db: DbService,
    private readonly sprints: SprintsService,
    private readonly report: SprintsReportService,
    private readonly scrum: SprintsScrumService,
    private readonly ai: SprintsAiService,
    private readonly tasks: TasksService,
  ) {}

  onModuleInit() {
    if (!runsBackground() || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      const spaces = await this.db.many<SpaceRow>(`SELECT s.*, s.project_ids::text[] AS project_ids, p.name AS project_name FROM sprint_spaces s LEFT JOIN projects p ON p.id = s.project_id WHERE s.is_active`);
      for (const s of spaces) await this.space(s).catch((e) => this.log.warn(`спринты пространства ${s.id}: ${(e as Error).message}`));
    } finally { this.busy = false; }
  }

  private system(s: SpaceRow): Viewer {
    return { tenantId: String(s.tenant_id), userId: String(s.planner_user_id ?? s.scrum_master_id ?? s.product_owner_id ?? s.created_by ?? ''), role: 'owner' };
  }

  private async space(s: SpaceRow) {
    // #5517 п. 2: часы — по поясу пространства (раньше всегда московские: в Нью-Йорке стендап приходил в 2 ночи)
    const orgTz = (await this.db.one<{ timezone: string | null }>(`SELECT timezone FROM tenants WHERE id = $1`, [s.tenant_id]))?.timezone || 'Europe/Moscow';
    const now = nowIn(orgTz);
    const v = this.system(s);
    if (!v.userId) return;
    // завершение по дате (п. 6): кончился, а не закрыт
    const overdue = await this.db.many<{ id: string; name: string }>(
      `SELECT id::text, name FROM sprints WHERE space_id = $1 AND status <> 'closed' AND ends_on < $2::date ORDER BY ends_on`, [s.id, now.day]);
    for (const sp of overdue) {
      if (s.carry_over === 'ask') {
        const planner = s.planner_user_id ? await this.db.one<{ id: string; email: string }>(`SELECT id::text, email FROM users WHERE id = $1`, [s.planner_user_id]) : null;
        if (planner) await this.report.notify(v.tenantId, sp.id, planner, 'end_ask', {
          title: `${sp.name} закончился`, body: 'Завершите спринт и решите, куда перенести незавершённые задачи.',
          path: sprintPath(sp.id, 'board', s.scrum), buttons: [{ text: 'Завершить спринт', path: sprintPath(sp.id, 'board', s.scrum) + '&close=1' }],
        });
        continue;
      }
      const retro = await this.ai.retroDraft(v, sp.id).catch(() => null);
      await this.sprints.close(v, sp.id, { defaultTo: s.carry_over === 'backlog' ? 'backlog' : 'next', retro: retro ?? undefined, startNext: s.auto_create }, async (projectId, title, sprintId) => {
        const t = await this.tasks.create(v.tenantId, { projectId, title, assigneeId: v.userId, confirmedWithoutTags: true } as never, v.userId);
        await this.sprints.setTaskSprint(v.tenantId, String(t.id), sprintId, v.userId);
        return String(t.id);
      });
      await this.report.afterClose(v, sp.id).catch(() => undefined);
    }
    // текущий спринт есть всегда, если включено автосоздание
    let cur = await this.sprints.currentSprint(s);
    if (!cur && s.auto_create) cur = await this.sprints.createSprintRaw(s, null, {});
    if (!cur) return;
    // старт в день начала
    if (cur.status === 'planned' && cur.starts_on <= now.day && now.hm >= (s.start_time || '10:00')) {
      await this.sprints.start(cur.id);
      cur = (await this.sprints.currentSprint(s)) ?? cur;
    }
    // напоминание ответственному за 30 минут до старта (п. 0). 01.12: не в момент включения спринтов —
    // спринт, созданный меньше получаса назад, человек и так видит перед собой
    const justCreated = !!cur.created_at && Date.now() - new Date(cur.created_at).getTime() < 30 * 60_000;
    if (cur.status === 'planned' && cur.starts_on === now.day && now.hm >= minus(s.start_time || '10:00', 30) && now.hm < (s.start_time || '10:00') && s.planner_user_id && !justCreated) {
      const p = await this.db.one<{ id: string; email: string }>(`SELECT id::text, email FROM users WHERE id = $1`, [s.planner_user_id]);
      if (p) await this.report.notify(v.tenantId, cur.id, p, 'plan_soon', {
        title: `Через 30 минут — ${cur.name}`, body: 'Пора спланировать спринт: цель, задачи из бэклога и загрузка людей.',
        path: sprintPath(cur.id, 'planning', s.scrum), buttons: [{ text: 'Спланировать', path: sprintPath(cur.id, 'planning', s.scrum) }],
      });
    }
    // «Спринт 48 начался» — каждому его задачи (п. 8)
    if (cur.status === 'active' && cur.starts_on <= now.day && now.hm >= (s.start_time || '10:00')) {
      for (const u of await this.report.people(s, cur.id)) {
        const mine = await this.db.many<{ title: string; deadline_at: Date | null }>(
          `SELECT title, deadline_at FROM tasks WHERE sprint_id = $1 AND assignee_id = $2 AND deleted_at IS NULL AND closed_at IS NULL ORDER BY deadline_at NULLS LAST`, [cur.id, u.id]);
        const first = mine[0];
        const tz = (await this.db.one<{ timezone: string | null }>(`SELECT timezone FROM users WHERE id = $1`, [u.id]))?.timezone || 'Europe/Moscow';
        // #5197 п. 2–5: срок — днём без часов (часы в письме и в карточке расходились поясами),
        // прошедший — «просрочена»; в списке все задачи, а не первые пять при «У вас 6 задач»
        const dueTxt = first ? startDueText(first.deadline_at, tz) : '';
        const list = [...mine.slice(0, 8).map((x) => `— ${x.title}${x.deadline_at && new Date(x.deadline_at).getTime() < Date.now() ? ' (просрочена)' : ''}`), ...(mine.length > 8 ? [`и ещё ${mine.length - 8}`] : [])].join('\n');
        await this.report.notify(v.tenantId, cur.id, u, 'started', {
          title: `🚀 ${cur.name} начался`,
          body: [cur.goal ? `Цель: ${cur.goal}` : 'Цель спринта не задана', mine.length ? `У вас ${mine.length} ${plural(mine.length, 'задача', 'задачи', 'задач')}, первая: «${first.title}»${dueTxt}` : 'Ваших задач в спринте пока нет.', list || null].filter(Boolean).join('\n'),
          path: sprintPath(cur.id, 'board', s.scrum),
          buttons: [{ text: 'Мои задачи', path: '/tasks' }, { text: 'Доска спринта', path: sprintPath(cur.id, 'board', s.scrum) }],
        });
      }
    }
    // за день до конца (п. 8): в работе и ждёт его проверки
    if (cur.status === 'active' && addDays(cur.ends_on, -1) === now.day && now.hm >= '17:00') {
      const next = await this.sprints.nextSprint(s, false);
      for (const u of await this.report.people(s, cur.id)) {
        const c = await this.db.one<{ work: number; review: number }>(
          `SELECT count(*) FILTER (WHERE assignee_id = $2 AND closed_at IS NULL)::int AS work,
                  count(*) FILTER (WHERE created_by = $2 AND closed_at IS NULL AND task_stage(column_id, approval_state, closed_at) IN ('testing', 'review', 'approval'))::int AS review
             FROM tasks WHERE sprint_id = $1 AND deleted_at IS NULL`, [cur.id, u.id]);
        if (!c || (c.work === 0 && c.review === 0)) continue;
        const nextNum = next?.name.match(/\d+/)?.[0] ?? '';
        await this.report.notify(v.tenantId, cur.id, u, 'day_left', {
          title: `До конца ${cur.name.replace(/^Спринт/, 'Спринта')} остался 1 день`,
          body: `В работе ${c.work} ${plural(c.work, 'задача', 'задачи', 'задач')}${c.review ? `, ${c.review} ждёт проверки у вас` : ''}.`,
          path: sprintPath(cur.id, 'board', s.scrum),
          buttons: [{ text: 'Открыть', path: sprintPath(cur.id, 'board', s.scrum) }, ...(next ? [{ text: `Перенести в ${nextNum || next.name}`, path: sprintPath(cur.id, 'board', s.scrum) + '&close=1' }] : [])],
        });
      }
    }
    // стендап (п. 12.3): черновик в назначенное время, одно напоминание через 30 минут
    if (s.scrum && s.standup_enabled && cur.status === 'active') {
      for (const u of await this.report.people(s, cur.id)) {
        // стендап — в назначенный час у самого человека
        const mineTz = (await this.db.one<{ timezone: string | null }>(`SELECT timezone FROM users WHERE id = $1`, [u.id]))?.timezone || orgTz;
        const now = nowIn(mineTz);
        if (!(s.standup_days ?? []).includes(now.dow) || now.hm < (s.standup_time || '10:00')) continue;
        const d = await this.scrum.draftFor(s, cur.id, u.id, now.day);
        if (d.status === 'sent') continue;
        await this.report.notify(v.tenantId, cur.id, u, `standup:${now.day}`, {
          title: `Стендап, ${['', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'][now.dow]}`,
          body: `Черновик по вашей работе, поправьте, если нужно.\nВчера: ${d.yesterday}\nСегодня: ${d.today}${d.blockers ? `\nМешает: ${d.blockers}` : ''}`,
          path: sprintPath(cur.id, 'board', true) + '&standup=1',
          buttons: [{ text: 'Отправить', path: sprintPath(cur.id, 'board', true) + '&standup=send' }, { text: 'Исправить', path: sprintPath(cur.id, 'board', true) + '&standup=1' }, { text: 'Голосом', path: sprintPath(cur.id, 'board', true) + '&standup=voice' }],
        });
        if (now.hm >= minus(addMin(s.standup_time || '10:00', 30), 0)) {
          const r = await this.db.one(`UPDATE sprint_standups SET reminded_at = now() WHERE sprint_id = $1 AND user_id = $2 AND day = $3::date AND reminded_at IS NULL AND status = 'draft' RETURNING id`, [cur.id, u.id, now.day]);
          if (r) await this.report.notify(v.tenantId, cur.id, u, `standup_remind:${now.day}`, {
            title: 'Напоминание: стендап',
            body: `Подтвердите черновик стендапа — команда ждёт.\nВчера: ${d.yesterday}\nСегодня: ${d.today}${d.blockers ? `\nМешает: ${d.blockers}` : ''}`,
            path: sprintPath(cur.id, 'board', true) + '&standup=1',
            buttons: [{ text: 'Открыть', path: sprintPath(cur.id, 'board', true) + '&standup=1' }],
          });
        }
      }
    }
  }
}

/** « до чт, 10 дек.» — в поясе профиля; срок прошёл — «, просрочена с 3 дек.». */
export function startDueText(deadline: Date | string | null, tz: string, nowMs = Date.now()): string {
  if (!deadline) return '';
  const d = new Date(deadline);
  if (d.getTime() < nowMs) return `, просрочена с ${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'short', timeZone: tz })}`;
  return ` до ${d.toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'short', timeZone: tz })}`;
}

function addMin(hm: string, min: number) { const [h, m] = hm.split(':').map(Number); const t = h * 60 + m + min; return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`; }
