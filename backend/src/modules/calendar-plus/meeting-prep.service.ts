import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import { AiService } from '../ai/ai.service';
import { CalendarMailService } from '../calendar/calendar-mail.service';
import { CalendarService } from '../calendar/calendar.service';
import { InboxRepository } from '../notifications/inbox.repository';
import { protocolReport, reminderKind } from './protocol-rules';
import { RealtimeService } from '../realtime/realtime.service';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import { CalendarPlusRepository } from './calendar-plus.repository';
import { CalendarPlusService, topicWords } from './calendar-plus.service';

type Viewer = { userId: string; role: string };

const AGENDA_SYSTEM = [
  'Ты секретарь встречи. По фактам ниже составь повестку на русском.',
  'Правила: только данные факты, ничего не выдумывай; 3–5 пунктов, нумерованных «1. »;',
  'номера задач (#123) и пометки «просрочено» сохраняй; последний пункт — «Кто и к какому сроку»;',
  'без вступлений и выводов.',
].join('\n');

interface EventView {
  id: string; title: string; description: string | null; startsAt: string | Date; endsAt: string | Date; canEdit: boolean;
  meetRoomId: string | null; sourceChatId?: string | null;
  meeting: { publicId: string; url: string | null } | null;
  participants: { userId: string; fullName: string | null; status: string; isOrganizer: boolean }[];
}

/**
 * Карточка встречи = подготовка (#4892, п. 6): «Войти в звонок», участники, повестка от
 * ИИ (из обсуждения в чате, открытых и просроченных задач по теме — её можно править),
 * итоги прошлой встречи с теми же людьми и материалы. За N минут до начала (по умолчанию
 * 10) — подготовка в QEVO и в Telegram с кнопкой «Войти». Повестка участникам уходит
 * только по кнопке «Отправить повестку».
 */
@Injectable()
export class MeetingPrepService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('MeetingPrep');
  private timer?: NodeJS.Timeout;
  private busy = false;
  /** счётчик минут: напоминания по протоколу — раз в 15 минут */
  private minute = 0;

  constructor(
    private readonly db: DbService,
    private readonly repo: CalendarPlusRepository,
    private readonly calendar: CalendarService,
    private readonly ai: AiService,
    private readonly realtime: RealtimeService,
    private readonly inbox: InboxRepository,
    private readonly tg: TelegramService,
    private readonly sender: TelegramSender,
    private readonly mail: CalendarMailService,
  ) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    this.timer = setInterval(() => { void this.tick(); if (++this.minute % 15 === 0) void this.protocolReminders(); }, 60_000);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  /** Ссылка из Telegram открывает звонок сразу, без лишних экранов (?join=1). */
  private joinUrl(publicId: string | null): string | null {
    const url = this.mail.meetUrl(publicId);
    return url ? `${url}?join=1` : null;
  }

  async card(tenantId: string, user: Viewer, eventId: string) {
    const ev = await this.calendar.details(tenantId, user, eventId) as unknown as EventView;
    const peopleIds = ev.participants.filter((p) => p.status !== 'declined').map((p) => String(p.userId));
    const [agenda, prev, files, linked] = await Promise.all([
      this.repo.agenda(tenantId, eventId),
      this.repo.previousMeeting(tenantId, eventId, ev.title, peopleIds),
      this.repo.eventFiles(tenantId, eventId),
      this.db.many<{ id: string; title: string; project_id: string }>(
        `SELECT t.id::text, t.title, t.project_id::text FROM calendar_event_tasks l JOIN tasks t ON t.id = l.task_id AND t.deleted_at IS NULL
          WHERE l.tenant_id = $1 AND l.event_id = $2 ORDER BY l.created_at LIMIT 8`, [tenantId, eventId]),
    ]);
    const agreements = prev ? await this.repo.meetingAgreements(tenantId, prev.meeting_id) : [];
    const prefs = await this.repo.prefs(tenantId, user.userId);
    return {
      eventId, title: ev.title, startsAt: ev.startsAt, endsAt: ev.endsAt, canEdit: ev.canEdit,
      people: ev.participants.filter((p) => p.status !== 'declined').map((p) => (String(p.userId) === String(user.userId) ? 'вы' : (p.fullName ?? '').split(' ')[0])),
      publicId: ev.meeting?.publicId ?? null, meetRoomId: ev.meetRoomId,
      agenda: agenda ? { body: agenda.body, auto: !agenda.edited_by, sentAt: agenda.sent_at, source: this.sourceOf(agenda.facts) } : null,
      previous: prev ? {
        meetingId: prev.meeting_id, title: prev.title, date: prev.happened_at,
        items: agreements.map((a) => ({ title: a.title, assignee: a.assignee, deadlineAt: a.deadline_at, done: a.done, taskId: a.task_id, projectId: a.project_id })),
      } : null,
      materials: [
        ...files.map((f) => ({ kind: 'doc' as const, title: f.title, url: f.url })),
        ...(prev ? [{ kind: 'protocol' as const, title: `протокол ${new Date(prev.happened_at).toLocaleDateString('ru-RU', { day: '2-digit', month: '2-digit' })}`, meetingId: prev.meeting_id }] : []),
        ...linked.map((t) => ({ kind: 'task' as const, title: `задача #${t.id}`, taskId: t.id, projectId: t.project_id, hint: t.title })),
      ],
      prepMin: prefs?.prep_min ?? 10,
    };
  }

  private sourceOf(facts: unknown): string {
    const list = Array.isArray(facts) ? facts as { kind?: string }[] : [];
    const chat = list.some((f) => f.kind === 'chat');
    const task = list.some((f) => f.kind === 'task' || f.kind === 'overdue');
    return chat && task ? 'собрана из обсуждения в чате и открытых задач' : chat ? 'собрана из обсуждения в чате' : task ? 'собрана из открытых задач по теме' : 'собрана по встрече';
  }

  /** Факты для повестки: задачи темы (просроченные первыми), невыполненное с прошлой встречи, обсуждение в чате. */
  async collect(tenantId: string, user: Viewer, ev: EventView) {
    const peopleIds = ev.participants.filter((p) => p.status !== 'declined').map((p) => String(p.userId));
    const tasks = await this.repo.tasksByTopic(tenantId, user.userId, user.role === 'owner' || user.role === 'manager',
      topicWords(ev.title), peopleIds, 4);
    const prev = await this.repo.previousMeeting(tenantId, String(ev.id), ev.title, peopleIds);
    const undone = prev ? (await this.repo.meetingAgreements(tenantId, prev.meeting_id)).filter((a) => !a.done) : [];
    const chatId = ev.sourceChatId ?? null;
    const lines = chatId ? (await this.repo.chatLines(tenantId, chatId, 15)).reverse() : [];
    const facts = [
      ...tasks.map((t) => ({ kind: t.overdue_days ? 'overdue' : 'task', id: t.id, text: `${t.title} — #${t.id}${t.overdue_days ? ` (просрочено ${t.overdue_days} дн.)` : ''}` })),
      ...undone.map((a) => ({ kind: 'previous', text: `${a.assignee ?? 'Кто-то'} — ${a.title}: с прошлой встречи не сделано` })),
      ...lines.map((l) => ({ kind: 'chat', text: `${l.author ?? ''}: ${l.body.slice(0, 300)}` })),
    ];
    return { facts, tasks };
  }

  /** Собрать повестку (ИИ формулирует, без него — факты правилами). Сохраняется только по save. */
  async generate(tenantId: string, user: Viewer, eventId: string, save: boolean) {
    const ev = await this.calendar.details(tenantId, user, eventId) as unknown as EventView;
    const { facts, tasks } = await this.collect(tenantId, user, ev);
    const rules = [
      ...facts.filter((f) => f.kind !== 'chat').slice(0, 4).map((f, i) => `${i + 1}. ${f.text}`),
    ];
    let body = rules.length ? [...rules, `${rules.length + 1}. Кто и к какому сроку`].join('\n') : '';
    if (facts.some((f) => f.kind === 'chat') || !body) {
      try {
        const answer = await this.ai.generate(tenantId, AGENDA_SYSTEM,
          [`Встреча: ${ev.title}`, ev.description ? `Описание: ${ev.description}` : '', 'Факты:', ...facts.map((f) => `- ${f.text}`)].filter(Boolean).join('\n'),
          'meeting_agenda', { promptKey: 'meeting.agenda_prep', promptTitle: 'Повестка — подготовка к встрече' });
        const clean = answer.trim();
        if (clean && /^\s*1[.)]/.test(clean) && clean.length < 2000) body = clean;
      } catch (e) {
        this.log.warn(`повестка ${eventId}: модель не ответила — ${(e as Error).message}`);
      }
    }
    if (!body) body = `1. Цель встречи «${ev.title}»\n2. Что мешает\n3. Кто и к какому сроку`;
    if (save) {
      if (!ev.canEdit) throw AppException.forbidden('Повестку меняет организатор встречи');
      await this.repo.saveAgenda(tenantId, eventId, new Date(ev.startsAt), body, facts.map((f) => ({ kind: f.kind, id: (f as { id?: string }).id })), null);
      for (const t of tasks) {
        await this.db.query(
          `INSERT INTO calendar_event_tasks (tenant_id, event_id, task_id, source, created_by) VALUES ($1, $2, $3, 'linked', $4)
           ON CONFLICT (event_id, task_id) DO NOTHING`, [tenantId, eventId, t.id, user.userId]).catch(() => undefined);
      }
    }
    return { body, facts: facts.length };
  }

  async saveAgenda(tenantId: string, user: Viewer, eventId: string, body: string) {
    const ev = await this.calendar.details(tenantId, user, eventId) as unknown as EventView;
    if (!ev.canEdit) throw AppException.forbidden('Повестку меняет организатор встречи');
    const text = (body ?? '').trim().slice(0, 4000);
    if (!text) throw AppException.validation('Повестка пустая');
    const prev = await this.repo.agenda(tenantId, eventId);
    await this.repo.saveAgenda(tenantId, eventId, new Date(ev.startsAt), text, prev?.facts ?? [], user.userId);
    return this.card(tenantId, user, eventId);
  }

  /** «Отправить повестку» — участникам в QEVO и в Telegram. Сама не уходит. */
  async sendAgenda(tenantId: string, user: Viewer, eventId: string) {
    const ev = await this.calendar.details(tenantId, user, eventId) as unknown as EventView;
    if (!ev.canEdit) throw AppException.forbidden('Повестку отправляет организатор встречи');
    const agenda = await this.repo.agenda(tenantId, eventId);
    if (!agenda) throw AppException.validation('Сначала соберите повестку');
    const to = ev.participants.filter((p) => p.status !== 'declined' && String(p.userId) !== String(user.userId)).map((p) => String(p.userId));
    const when = new Date(ev.startsAt).toLocaleString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' });
    for (const uid of to) {
      await this.inbox.record({
        tenantId, userId: uid, mailId: null, eventKey: 'calendar.agenda', title: `Повестка: ${ev.title}`.slice(0, 255),
        body: agenda.body.slice(0, 500), path: `/calendar?event=${eventId}`, details: { eventId },
      }).catch(() => undefined);
      void this.telegram(tenantId, uid, `Повестка встречи «${ev.title}» (${when})\n\n${agenda.body}`, ev.meeting?.publicId ?? null).catch(() => undefined);
    }
    this.realtime.emitToUsers(tenantId, to, 'calendar.agenda', { eventId, title: ev.title, startsAt: ev.startsAt, body: agenda.body });
    await this.repo.markAgendaSent(tenantId, eventId);
    return { sent: to.length };
  }

  private async telegram(tenantId: string, userId: string, text: string, publicId: string | null): Promise<boolean> {
    if (!this.sender.enabled) return false;
    const chatId = await this.tg.chatIdOf(tenantId, userId).catch(() => null);
    if (!chatId) return false;
    const url = this.joinUrl(publicId);
    await this.sender.sendMessage(chatId, text.slice(0, 3800), url ? { inline_keyboard: [[{ text: 'Войти в звонок', url }]] } : undefined);
    return true;
  }

  /** Раз в минуту: подготовка к встречам, до которых осталось prep_min минут. */
  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let n = 0;
    try {
      for (const r of await this.repo.duePrep()) {
        try {
          await this.repo.markPrepSent(r.event_id, r.user_id, r.starts_at);
          const agenda = await this.repo.agenda(r.tenant_id, r.event_id);
          const prev = await this.db.one<{ n: number }>(
            `SELECT count(*)::int AS n FROM calendar_event_tasks WHERE event_id = $1`, [r.event_id]);
          const lines = (agenda?.body ?? '').split('\n').filter(Boolean).slice(0, 3);
          // #4920: часы — в поясе получателя, а не всегда по Москве
          const tz = r.tz || 'Europe/Moscow';
          const time = `${r.starts_at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: tz })}–${r.ends_at.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: tz })}`;
          const prep0 = lines.length ? lines.join(' · ') : prev?.n ? `связанных задач: ${prev.n}` : 'повестки нет — откройте карточку встречи';
          // #5080 п. 2c-2: перед следующей встречей той же команды — как исполнены пункты прошлого протокола
          const people = (await this.db.many<{ u: string }>(
            `SELECT user_id::text AS u FROM calendar_participants WHERE event_id = $1 AND status <> 'declined'`, [r.event_id])).map((x) => x.u);
          const pm = await this.repo.previousMeeting(r.tenant_id, String(r.event_id), r.title, people).catch(() => null);
          const report = pm ? protocolReport(await this.repo.meetingAgreements(r.tenant_id, pm.meeting_id), new Date(), pm.happened_at, this.base()) : null;
          const prep = report ? `${report.line}. ${prep0}` : prep0;
          this.realtime.emitToUsers(r.tenant_id, [r.user_id], 'calendar.reminder', {
            eventId: r.event_id, title: r.title, startsAt: r.starts_at, minutesBefore: r.prep_min, location: null,
            publicId: r.public_id ?? null, prep,
          });
          await this.inbox.record({
            tenantId: r.tenant_id, userId: r.user_id, mailId: null, eventKey: 'calendar.prep',
            title: `Через ${r.prep_min} мин: ${r.title}`.slice(0, 255), body: prep.slice(0, 500),
            path: r.public_id ? `/meet/${r.public_id}` : `/calendar?event=${r.event_id}`,
            details: { eventId: r.event_id, ...(report ? { fields: [['Прошлый протокол', report.line], ...report.rows.map((x, i) => [`${i + 1}`, x])], links: report.links } : {}) },
          }).catch(() => undefined);
          const text = [`Через ${r.prep_min} минут: ${r.title} · ${time}`, ...(lines.length ? ['', 'Повестка:', ...lines] : []),
            ...(report ? ['', `${report.line}:`, ...report.rows] : [])].join('\n');
          await this.telegram(r.tenant_id, r.user_id, text, r.public_id).catch(() => false);
          n++;
        } catch (e) {
          this.log.warn(`подготовка ${r.event_id}: ${(e as Error).message}`);
        }
      }
    } finally {
      this.busy = false;
    }
    return n;
  }

  /**
   * #5080 п. 2c-1: напоминание исполнителю о поручении со встречи — накануне и в день срока,
   * со ссылкой на задачу и на фрагмент записи, где поручение прозвучало.
   */
  private remindBusy = false;
  async protocolReminders(): Promise<number> {
    if (this.remindBusy) return 0;
    this.remindBusy = true;
    let n = 0;
    try {
      const rows = await this.db.many<{ tenant_id: string; task_id: string; title: string; project_id: string; deadline_at: Date; user_id: string; tz: string | null; meeting_id: string; source_sec: number | null; meeting_title: string | null }>(
        `SELECT t.tenant_id::text, t.id::text AS task_id, t.title, t.project_id::text, t.deadline_at, t.assignee_id::text AS user_id, u.timezone AS tz,
                d.meeting_id::text, d.source_sec, m.title AS meeting_title
           FROM meeting_task_drafts d
           JOIN tasks t ON t.id = d.task_id AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.deadline_at IS NOT NULL AND t.assignee_id IS NOT NULL
           JOIN users u ON u.id = t.assignee_id AND u.is_active
           JOIN meetings m ON m.id = d.meeting_id
          WHERE t.deadline_at BETWEEN now() AND now() + interval '48 hours'`);
      const now = new Date();
      for (const r of rows) {
        const tz = r.tz || 'Europe/Moscow';
        const kind = reminderKind(new Date(r.deadline_at), now, tz);
        if (!kind) continue;
        const ins = await this.db.one<{ ok: boolean }>(
          `INSERT INTO meeting_task_reminders (task_id, kind, deadline) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING RETURNING TRUE AS ok`,
          [r.task_id, kind, r.deadline_at]);
        if (!ins) continue;
        const at = new Date(r.deadline_at).toLocaleString('ru-RU', { timeZone: tz, day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
        const sec = r.source_sec != null ? Math.max(0, Math.floor(Number(r.source_sec))) : null;
        const stamp = sec != null ? `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}` : '';
        const title = `${kind === 'due_day' ? 'Сегодня срок' : 'Завтра срок'}: ${r.title}`.slice(0, 255);
        const body = `Поручение со встречи «${r.meeting_title ?? 'созвон'}»${stamp ? `, прозвучало на ${stamp}` : ''}. Срок — ${at}.`;
        const taskPath = `/projects/${r.project_id}/task/${r.task_id}`;
        const fragPath = `/meetings/${r.meeting_id}${sec != null ? `?t=${sec}` : ''}`;
        await this.inbox.record({
          tenantId: r.tenant_id, userId: r.user_id, mailId: null, eventKey: 'meeting.task_due', title, body, path: taskPath,
          details: { taskId: r.task_id, fields: [['Фрагмент записи', `${this.base()}${fragPath}`]] },
        }).catch(() => undefined);
        this.realtime.emitToUsers(r.tenant_id, [r.user_id], 'inbox.item', { eventKey: 'meeting.task_due' });
        if (this.sender.enabled) {
          const chatId = await this.tg.chatIdOf(r.tenant_id, r.user_id).catch(() => null);
          if (chatId) {
            await this.sender.sendMessage(chatId, `${title}\n${body}`, { inline_keyboard: [[
              { text: 'Открыть задачу', url: `${this.base()}${taskPath}` },
              ...(sec != null ? [{ text: '▶ Фрагмент записи', url: `${this.base()}${fragPath}` }] : []),
            ]] }).catch(() => undefined);
          }
        }
        n++;
      }
    } catch (e) {
      this.log.warn(`напоминания по протоколу: ${(e as Error).message}`);
    } finally {
      this.remindBusy = false;
    }
    return n;
  }

  private base(): string { return (process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, ''); }

  /** Повестка правилами из задач темы — для встреч, созданных фразой и «Найти время». */
  agendaFromTasks = CalendarPlusService.agendaFromTasks;
}
