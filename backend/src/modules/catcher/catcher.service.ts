import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { AiService } from '../ai/ai.service';
import { ChatMessageChanged, ChatText, onChatMessageChanged, onChatText } from '../chats/chat-hooks';
import { ChatsRepository, ChatRow } from '../chats/chats.repository';
import { NlService } from '../nl/nl.service';
import { RealtimeService } from '../realtime/realtime.service';
import { WorkCalendar } from './catcher-dates';
import { Person } from './catcher-names';
import { Agreement, detectAgreements, isAck } from './catcher-rules';

/** Сколько ждём модель, причёсывающую название: плашка — не позже 3 секунд (Б1). */
const MODEL_BUDGET_MS = 2000;
/** «Не то» в 30 % случаев и чаще за неделю — порог поднимается сам (А5). */
const DISMISS_SHARE = 0.3;
const DISMISS_MIN = 5;
/** Похожая задача — за 14 дней (Б4). */
const SIMILAR_DAYS = 14;
const REASONS = new Set(['not_agreement', 'wrong_person', 'wrong_due', 'has_task', 'skip']);
export const CATCHER_FEATURE = 'catcher';

const REFINE_SYSTEM = [
  'Ты проверяешь договорённость из рабочего чата и называешь задачу.',
  'Вход: фраза и до трёх сообщений перед ней. Ответ строго JSON: {"ok":true|false,"title":"..."}.',
  'ok=false — если это шутка, вопрос без поручения, прошлое или неуверенное «может быть».',
  'title — глагол и объект, до 60 знаков, без вежливости, имён и срока; объект бери из переписки, если во фразе он неполный',
  '(«Вась, скинь макет к пятнице» после разговора про лендинг акции → «Скинуть макет лендинга акции»). Ничего не выдумывай.',
].join('\n');

interface FactRow {
  id: string; chat_id: string; message_id: string; seq: number; title: string; quote: string;
  author_id: string | null; assignee_id: string | null; candidates: string[]; due_at: Date | null; due_label: string | null;
  uncertain: boolean; project_id: string | null; project_guess: boolean; mode: string; similar_task_id: string | null;
  status: string; task_id: string | null; dismiss_reason: string | null; created_at: Date;
}
type Viewer = { userId: string; role: string };

const tokens = (s: string) => new Set(s.toLowerCase().replace(/ё/g, 'е').split(/[^а-яa-z0-9]+/).filter((w) => w.length >= 4).map((w) => w.slice(0, 5)));
/** Похожесть названий: доля общих основ слов. */
export function similarity(a: string, b: string): number {
  const x = tokens(a); const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let n = 0; for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size);
}

/**
 * #5228, часть Б: «Ловец договорённостей». Сообщение человека → правила находят
 * договорённость, исполнителя и срок → факт с источником (А1) → плашка автору и исполнителю.
 * Задача создаётся только нажатием (А5): «Создать задачу» / «Взять себе», кто первый.
 */
@Injectable()
export class CatcherService implements OnModuleInit {
  private readonly log = new Logger('Catcher');

  constructor(
    private readonly db: DbService,
    private readonly chats: ChatsRepository,
    private readonly nl: NlService,
    private readonly realtime: RealtimeService,
    private readonly ai: AiService,
  ) {}

  onModuleInit(): void {
    if (process.env.CATCHER_ENABLED === '0') return;
    onChatText((m) => this.onText(m));
    onChatMessageChanged((m) => this.onChanged(m));
  }

  // ───────────── разбор нового сообщения ─────────────

  /** Этап 1: текстовые чаты, без клиентских; каналы-объявления и чат с собой — тоже нет. */
  private eligible(chat: ChatRow | null): chat is ChatRow {
    return !!chat && !chat.is_external && !chat.client_id && !['external', 'channel', 'self', 'support'].includes(chat.kind);
  }

  /**
   * Пилот (раздел «Как проверяем качество»): команда QEVO и 3–5 дружественных команд, 2 недели —
   * только пространства из CATCHER_TENANTS (по умолчанию QEVO TEAM и тестовое), «*» — все.
   */
  private pilot(tenantId: string): boolean {
    const list = (process.env.CATCHER_TENANTS ?? '2,148').split(',').map((x) => x.trim()).filter(Boolean);
    return list.includes('*') || list.includes(String(tenantId));
  }

  private async onText(m: ChatText): Promise<void> {
    if (!this.pilot(m.tenantId)) return;
    const chat = await this.chats.get(m.tenantId, m.chatId);
    if (!this.eligible(chat)) return;
    const author = await this.db.one<{ role: string; tz: string | null }>(
      `SELECT r.code AS role, u.timezone AS tz FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id=$1 AND u.id=$2`, [m.tenantId, m.authorId]);
    if (!author || author.role === 'client') return;
    if (isAck(m.text)) { await this.noticeAck(m); return; }
    await this.detect(m.tenantId, chat, m.messageId, m.authorId, m.text, author.tz ?? m.authorTz ?? 'Europe/Moscow');
  }

  private async onChanged(m: ChatMessageChanged): Promise<void> {
    if (!this.pilot(m.tenantId)) return;
    // удалили или переписали источник — открытые плашки уходят, правка разбирается заново (А1)
    const gone = await this.db.many<{ id: string; author_id: string | null; assignee_id: string | null; candidates: string[] }>(
      `UPDATE ai_facts SET status='removed' WHERE tenant_id=$1 AND message_id=$2 AND status='open'
       RETURNING id::text, author_id::text, assignee_id::text, candidates::text[]`, [m.tenantId, m.messageId]);
    for (const g of gone) this.emit(m.tenantId, this.viewersOf(g), 'catcher.gone', { id: g.id, chatId: m.chatId, messageId: m.messageId });
    if (m.text === null) return;
    const chat = await this.chats.get(m.tenantId, m.chatId);
    if (!this.eligible(chat)) return;
    const tz = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [m.tenantId, m.authorId]))?.tz ?? 'Europe/Moscow';
    await this.detect(m.tenantId, chat, m.messageId, m.authorId, m.text, tz);
  }

  /** Участники чата: для чата проекта — вся команда (как и рассылка событий). */
  private async members(tenantId: string, chat: ChatRow): Promise<(Person & { role: string })[]> {
    return this.db.many<Person & { role: string }>(
      chat.kind === 'project'
        ? `SELECT u.id::text, u.full_name AS name, r.code AS role FROM users u JOIN roles r ON r.id=u.role_id
            WHERE u.tenant_id=$1 AND u.is_active AND NOT u.is_service AND r.code <> 'client'`
        : `SELECT u.id::text, u.full_name AS name, r.code AS role FROM chat_members cm JOIN users u ON u.id=cm.user_id JOIN roles r ON r.id=u.role_id
            WHERE cm.chat_id=$2 AND u.tenant_id=$1 AND u.is_active AND NOT u.is_service`,
      chat.kind === 'project' ? [tenantId] : [tenantId, chat.id]);
  }

  private async calendar(tenantId: string): Promise<WorkCalendar> {
    const r = await this.db.one<{ work_end: string | null; weekend_days: number[] | null; holidays: string[] | null }>(
      `SELECT work_end::text, weekend_days, holidays::text[] AS holidays FROM org_work_settings WHERE tenant_id=$1`, [tenantId]).catch(() => null);
    return { workEnd: r?.work_end ?? '18:00', weekendDays: r?.weekend_days ?? [0, 6], holidays: r?.holidays ?? [] };
  }

  /** Строже для человека: выключил Ловца, «реже в этом чате» или много «Не то» за неделю (А5). */
  private async mood(tenantId: string, userId: string, chatId: string): Promise<'off' | 'strict' | 'normal'> {
    const p = await this.db.one<{ catcher_on: boolean; rare: boolean }>(
      `SELECT catcher_on, $3::bigint = ANY(rare_chats) AS rare FROM ai_help_prefs WHERE tenant_id=$1 AND user_id=$2`, [tenantId, userId, chatId]);
    if (p && !p.catcher_on) return 'off';
    if (p?.rare) return 'strict';
    const w = await this.db.one<{ yes: number; no: number }>(
      `SELECT count(*) FILTER (WHERE status='accepted')::int AS yes, count(*) FILTER (WHERE status='dismissed' AND dismiss_reason IS DISTINCT FROM 'model')::int AS no
         FROM ai_facts WHERE tenant_id=$1 AND author_id=$2 AND decided_at > now() - interval '7 days'`, [tenantId, userId]);
    const total = (w?.yes ?? 0) + (w?.no ?? 0);
    return total >= DISMISS_MIN && (w?.no ?? 0) / total >= DISMISS_SHARE ? 'strict' : 'normal';
  }

  private async detect(tenantId: string, chat: ChatRow, messageId: string, authorId: string, text: string, tz: string): Promise<void> {
    const mood = await this.mood(tenantId, authorId, chat.id);
    if (mood === 'off') return;
    // уже задача из этого сообщения — плашка не нужна (Б4)
    const linked = await this.db.one<{ task_id: string | null }>(`SELECT task_id::text FROM chat_messages WHERE tenant_id=$1 AND id=$2`, [tenantId, messageId]);
    if (linked?.task_id) return;
    const members = await this.members(tenantId, chat);
    const found = detectAgreements(text, {
      authorId, members, dm: chat.kind === 'dm', now: new Date(), tz, cal: await this.calendar(tenantId), strict: mood === 'strict',
    });
    if (!found.length) return;
    const refined = await this.refine(tenantId, chat.id, messageId, text, found);
    const project = await this.projectFor(tenantId, chat, authorId);
    const roles = new Map(members.map((p) => [p.id, p.role]));
    for (const [seq, a] of refined.entries()) {
      // исполнитель — клиент: задачу ему не ставим, предлагаем автору напоминание (Б3)
      const mode = a.assigneeId && roles.get(a.assigneeId) === 'client' ? 'remind' : 'task';
      const similar = mode === 'task' ? await this.similarTask(tenantId, project?.id ?? null, a.assigneeId, a.title) : null;
      const row = await this.db.one<{ id: string }>(
        `INSERT INTO ai_facts (tenant_id, kind, feature, title, quote, author_id, assignee_id, candidates, due_at, due_label, uncertain,
                               project_id, project_guess, mode, source_kind, chat_id, message_id, seq, similar_task_id)
         VALUES ($1,'agreement','catcher',$2,$3,$4,$5,$6::bigint[],$7,$8,$9,$10,$11,$12,'message',$13,$14,$15,$16) RETURNING id::text`,
        [tenantId, a.title, a.quote, authorId, a.assigneeId, a.candidates, a.due?.at ?? null, a.due?.phrase ?? null, a.uncertain,
          project?.id ?? null, project?.guess ?? false, mode, chat.id, messageId, seq, similar?.id ?? null]);
      if (!row) continue;
      const fact = await this.fact(tenantId, row.id);
      if (fact) this.emit(tenantId, this.viewersOf(fact), 'catcher.card', { chatId: chat.id, messageId });
    }
  }

  /** Модель — только причесать название и отсеять шутки; не успела — правила как есть. */
  private async refine(tenantId: string, chatId: string, messageId: string, text: string, found: Agreement[]): Promise<Agreement[]> {
    if (!(await this.ai.hasModel(tenantId).catch(() => false))) return found;
    const prev = await this.db.many<{ body: string }>(
      `SELECT body FROM chat_messages WHERE tenant_id=$1 AND chat_id=$2 AND id < $3 AND deleted_at IS NULL AND body <> '' ORDER BY id DESC LIMIT 3`,
      [tenantId, chatId, messageId]).catch(() => []);
    const ctx = prev.reverse().map((r) => r.body.slice(0, 300)).join('\n');
    const out: Agreement[] = [];
    for (const a of found) {
      try {
        const raw = await Promise.race([
          this.ai.generate(tenantId, REFINE_SYSTEM, JSON.stringify({ phrase: a.quote, before: ctx }), CATCHER_FEATURE, { fast: true, maxTokens: 120, timeoutMs: MODEL_BUDGET_MS }),
          new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), MODEL_BUDGET_MS)),
        ]);
        const j = JSON.parse(String(raw).replace(/^[^{]*/, '').replace(/[^}]*$/, '')) as { ok?: boolean; title?: string };
        if (j.ok === false) continue;
        const t = String(j.title ?? '').trim().replace(/[.«»"]+$/g, '');
        out.push(t.length >= 3 && t.length <= 70 ? { ...a, title: t.slice(0, 60) } : a);
      } catch { out.push(a); }
    }
    void text;
    return out;
  }

  /** Проект чата; нет — последний проект автора, с пометкой «можно сменить» (Б1). */
  private async projectFor(tenantId: string, chat: ChatRow, authorId: string): Promise<{ id: string; guess: boolean } | null> {
    const own = chat.project_id ?? chat.linked_project_id ?? null;
    if (own) return { id: String(own), guess: false };
    const last = await this.db.one<{ id: string }>(
      `SELECT t.project_id::text AS id FROM tasks t JOIN projects p ON p.id=t.project_id
        WHERE t.tenant_id=$1 AND (t.created_by=$2 OR t.assignee_id=$2) AND t.deleted_at IS NULL AND p.status <> 'archived' AND NOT p.is_demo
        ORDER BY t.updated_at DESC LIMIT 1`, [tenantId, authorId]);
    return last ? { id: last.id, guess: true } : null;
  }

  /** Открытая похожая задача того же человека в том же проекте за 14 дней (Б4). */
  private async similarTask(tenantId: string, projectId: string | null, assigneeId: string | null, title: string) {
    if (!projectId || !assigneeId) return null;
    const rows = await this.db.many<{ id: string; title: string }>(
      `SELECT id::text, title FROM tasks WHERE tenant_id=$1 AND project_id=$2 AND assignee_id=$3 AND closed_at IS NULL AND deleted_at IS NULL
          AND created_at > now() - make_interval(days => $4) ORDER BY created_at DESC LIMIT 50`, [tenantId, projectId, assigneeId, SIMILAR_DAYS]);
    let best: { id: string; title: string; s: number } | null = null;
    for (const r of rows) { const s = similarity(title, r.title); if (s >= 0.5 && (!best || s > best.s)) best = { ...r, s }; }
    return best;
  }

  /** «Ок, сделаю» от исполнителя — к последней договорённости с ним в этом чате (Б5). */
  private async noticeAck(m: ChatText): Promise<void> {
    await this.db.query(
      `UPDATE ai_facts SET reply_message_id=$4 WHERE id = (
         SELECT id FROM ai_facts WHERE tenant_id=$1 AND chat_id=$2 AND reply_message_id IS NULL AND status IN ('open','accepted')
            AND (assignee_id=$3 OR $3 = ANY(candidates)) AND created_at > now() - interval '2 hours'
          ORDER BY created_at DESC LIMIT 1)`, [m.tenantId, m.chatId, m.authorId, m.messageId]);
  }

  // ───────────── плашки и решения ─────────────

  private viewersOf(f: { author_id: string | null; assignee_id: string | null; candidates?: string[] | null }): string[] {
    return [...new Set([f.author_id, f.assignee_id, ...(f.candidates ?? [])].filter(Boolean).map(String))];
  }
  private emit(tenantId: string, to: string[], event: string, payload: Record<string, unknown>) {
    if (to.length) this.realtime.emitToUsers(tenantId, to, event, payload);
  }

  private fact(tenantId: string, id: string) {
    return this.db.one<FactRow>(
      `SELECT id::text, chat_id::text, message_id::text, seq, title, quote, author_id::text, assignee_id::text, candidates::text[],
              due_at, due_label, uncertain, project_id::text, project_guess, mode, similar_task_id::text, status, task_id::text, dismiss_reason, created_at
         FROM ai_facts WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
  }

  /** Источник может открыть только участник чата (А1): проверка — здесь, на каждом источнике. */
  private async canOpen(tenantId: string, chatId: string, viewer: Viewer): Promise<boolean> {
    if (viewer.role === 'client') return false;
    const chat = await this.chats.get(tenantId, chatId);
    if (!chat) return false;
    return chat.kind === 'project' || !!(await this.chats.isMember(chatId, viewer.userId));
  }

  /** Плашки этого человека в чате: открытые и свёрнутые в серую точку за 14 дней. */
  async forChat(tenantId: string, chatId: string, viewer: Viewer) {
    if (!(await this.canOpen(tenantId, chatId, viewer))) throw AppException.forbidden('Вы не участник этого чата');
    const rows = await this.db.many<FactRow>(
      `SELECT id::text, chat_id::text, message_id::text, seq, title, quote, author_id::text, assignee_id::text, candidates::text[],
              due_at, due_label, uncertain, project_id::text, project_guess, mode, similar_task_id::text, status, task_id::text, dismiss_reason, created_at
         FROM ai_facts
        WHERE tenant_id=$1 AND chat_id=$2 AND status IN ('open','dismissed') AND created_at > now() - interval '14 days'
          AND (author_id=$3 OR assignee_id=$3 OR $3 = ANY(candidates))
        ORDER BY message_id, seq`, [tenantId, chatId, viewer.userId]);
    return { items: await this.views(tenantId, rows.filter((r) => r.dismiss_reason !== 'model'), viewer) };
  }

  private async views(tenantId: string, rows: FactRow[], viewer: Viewer) {
    const ids = [...new Set(rows.flatMap((r) => [r.author_id, r.assignee_id, ...r.candidates]).filter(Boolean) as string[])];
    const pids = [...new Set(rows.map((r) => r.project_id).filter(Boolean) as string[])];
    const tids = [...new Set(rows.map((r) => r.similar_task_id).filter(Boolean) as string[])];
    const [people, projects, similar] = await Promise.all([
      ids.length ? this.db.many<{ id: string; name: string }>(`SELECT id::text, full_name AS name FROM users WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, ids]) : [],
      pids.length ? this.db.many<{ id: string; name: string }>(`SELECT id::text, name FROM projects WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, pids]) : [],
      tids.length ? this.db.many<{ id: string; title: string }>(`SELECT id::text, title FROM tasks WHERE tenant_id=$1 AND id = ANY($2::bigint[]) AND closed_at IS NULL AND deleted_at IS NULL`, [tenantId, tids]) : [],
    ]);
    const name = (id: string | null) => (id ? people.find((p) => p.id === id)?.name ?? null : null);
    const totals = new Map<string, number>();
    for (const r of rows) if (r.status === 'open') totals.set(r.message_id, (totals.get(r.message_id) ?? 0) + 1);
    return rows.map((r) => {
      const others = this.viewersOf(r).filter((id) => id !== String(viewer.userId)).map((id) => name(id)).filter(Boolean) as string[];
      const sim = similar.find((t) => t.id === r.similar_task_id);
      return {
        id: r.id, chatId: r.chat_id, messageId: r.message_id, seq: r.seq, siblings: totals.get(r.message_id) ?? 1,
        title: r.title, quote: r.quote, status: r.status, mode: r.mode, uncertain: r.uncertain,
        author: r.author_id ? { id: r.author_id, name: name(r.author_id) } : null,
        assignee: r.assignee_id ? { id: r.assignee_id, name: name(r.assignee_id) } : null,
        candidates: r.candidates.map((id) => ({ id, name: name(id) })),
        dueAt: r.due_at, dueLabel: r.due_label,
        project: r.project_id ? { id: r.project_id, name: projects.find((p) => p.id === r.project_id)?.name ?? null, guess: r.project_guess } : null,
        similar: sim ? { id: sim.id, title: sim.title } : null,
        // автор — «Создать задачу», исполнитель — «Взять себе»
        role: String(r.author_id) === String(viewer.userId) ? 'author' : 'assignee',
        seenBy: others,
      };
    });
  }

  private async mine(tenantId: string, id: string, viewer: Viewer): Promise<FactRow> {
    const f = await this.fact(tenantId, id);
    if (!f || !this.viewersOf(f).includes(String(viewer.userId)) || !(await this.canOpen(tenantId, f.chat_id, viewer))) {
      throw AppException.notFound('Предложение не найдено');
    }
    return f;
  }

  /**
   * «Создать задачу» (автор) или «Взять себе» (исполнитель). Кто нажал первым, тот и
   * создал: второй получает ту же задачу, вторая не заводится.
   */
  async accept(tenantId: string, id: string, viewer: Viewer, patch: { assigneeId?: string | null; title?: string; dueAt?: string | null; projectId?: string | null; take?: boolean } = {}) {
    const f = await this.mine(tenantId, id, viewer);
    if (f.status === 'accepted' && f.task_id) return { taskId: f.task_id, already: true };
    if (f.status !== 'open') throw AppException.conflict('Предложение уже разобрано');
    const claim = await this.db.one<{ id: string }>(
      `UPDATE ai_facts SET status='accepting', decided_by=$3, decided_at=now() WHERE tenant_id=$1 AND id=$2 AND status='open' RETURNING id::text`,
      [tenantId, id, viewer.userId]);
    if (!claim) {
      const again = await this.fact(tenantId, id);
      if (again?.task_id) return { taskId: again.task_id, already: true };
      throw AppException.conflict('Задачу по этой договорённости уже создают');
    }
    try {
      const projectId = patch.projectId ?? f.project_id;
      if (!projectId) throw AppException.validation('Выберите проект — нажмите «Изменить»');
      const assigneeId = patch.take ? String(viewer.userId) : (patch.assigneeId !== undefined ? patch.assigneeId : f.assignee_id);
      const author = await this.db.one<{ name: string }>(`SELECT full_name AS name FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, f.author_id]);
      const when = new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'Europe/Moscow' }).format(new Date(f.created_at));
      const res: any = await this.nl.apply(tenantId, viewer.userId, {
        intent: 'create_task',
        task: {
          projectId, title: (patch.title ?? f.title).slice(0, 200),
          description: `Создано из договорённости в чате: «${f.quote}» — ${author?.name ?? 'участник чата'}, ${when}.`,
          assigneeId: assigneeId ?? undefined,
          // точный момент из фразы («к пятнице» — пятница 18:00): nl.apply ждёт его в deadlineAt
          deadlineAt: patch.dueAt !== undefined ? patch.dueAt ?? undefined : f.due_at ? new Date(f.due_at).toISOString() : undefined,
        },
      }, { confirm: 'chat_message' });
      const taskId = String(res?.task?.id ?? '');
      if (!taskId) throw AppException.conflict('Задача не создалась — попробуйте ещё раз');
      await this.finishAccepted(tenantId, f, taskId, viewer.userId);
      return { taskId, already: false };
    } catch (e) {
      await this.db.query(`UPDATE ai_facts SET status='open', decided_by=NULL, decided_at=NULL WHERE tenant_id=$1 AND id=$2 AND status='accepting'`, [tenantId, id]);
      throw e;
    }
  }

  /** Связать задачу с сообщением, записать в историю, погасить плашку у обоих (Б5). Нужен и окну «Изменить». */
  async finishAccepted(tenantId: string, f: Pick<FactRow, 'id' | 'chat_id' | 'message_id' | 'author_id' | 'assignee_id' | 'candidates' | 'title'>, taskId: string, actorId: string) {
    await this.db.query(`UPDATE ai_facts SET status='accepted', task_id=$3, decided_by=$4, decided_at=now() WHERE tenant_id=$1 AND id=$2`, [tenantId, f.id, taskId, actorId]);
    const msg = await this.chats.messageBody(tenantId, f.message_id);
    if (!msg?.task_id) await this.chats.linkTask(tenantId, f.message_id, taskId);
    await this.chats.link({ tenantId, chatId: f.chat_id, entityType: 'task', entityId: taskId, relation: 'created_from', actorId });
    await this.db.query(
      `INSERT INTO task_activity (tenant_id, task_id, actor_id, kind, detail) VALUES ($1,$2,$3,'from_agreement',$4::jsonb)`,
      [tenantId, taskId, actorId, JSON.stringify({ chatId: f.chat_id, messageId: f.message_id, factId: f.id })]);
    // остальные договорённости того же сообщения по-прежнему ждут; эта гаснет у всех её видевших
    this.emit(tenantId, this.viewersOf(f), 'catcher.done', { id: f.id, chatId: f.chat_id, messageId: f.message_id, taskId, title: f.title });
    const chat = await this.chats.get(tenantId, f.chat_id);
    if (chat) {
      const to = chat.kind === 'project' ? await this.chats.teamIds(tenantId) : await this.chats.memberIds(f.chat_id);
      this.emit(tenantId, to, 'chat.task_linked', { chatId: f.chat_id, messageId: f.message_id, taskId, title: f.title });
    }
  }

  /** «Не задача»: плашка сворачивается в серую точку; причина — для настройки качества (А2, Б8). */
  async dismiss(tenantId: string, id: string, viewer: Viewer, reason?: string | null) {
    const f = await this.mine(tenantId, id, viewer);
    if (f.status === 'accepted') throw AppException.conflict('По этой договорённости уже есть задача');
    const why = reason && REASONS.has(reason) ? reason : null;
    await this.db.query(`UPDATE ai_facts SET status='dismissed', dismiss_reason=$3, decided_by=$4, decided_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, why, viewer.userId]);
    this.emit(tenantId, this.viewersOf(f).filter((u) => u !== String(viewer.userId)), 'catcher.gone', { id, chatId: f.chat_id, messageId: f.message_id });
    // три «Не задача» подряд в этом чате — предложить «Показывать реже?» (один раз на чат)
    const last = await this.db.many<{ status: string }>(
      `SELECT status FROM ai_facts WHERE tenant_id=$1 AND chat_id=$2 AND decided_by=$3 AND status IN ('accepted','dismissed')
        ORDER BY decided_at DESC LIMIT 3`, [tenantId, f.chat_id, viewer.userId]);
    const asked = await this.db.one<{ asked: boolean }>(
      `SELECT $3::bigint = ANY(asked_chats) AS asked FROM ai_help_prefs WHERE tenant_id=$1 AND user_id=$2`, [tenantId, viewer.userId, f.chat_id]);
    return { askLess: last.length === 3 && last.every((x) => x.status === 'dismissed') && !asked?.asked };
  }

  /** Серая точка → снова плашка. */
  async restore(tenantId: string, id: string, viewer: Viewer) {
    const f = await this.mine(tenantId, id, viewer);
    if (f.status !== 'dismissed') return { ok: true };
    await this.db.query(`UPDATE ai_facts SET status='open', dismiss_reason=NULL, decided_by=NULL, decided_at=NULL WHERE tenant_id=$1 AND id=$2`, [tenantId, id]);
    return { ok: true };
  }

  /** Ответ на «Показывать реже в этом чате?». */
  async rare(tenantId: string, viewer: Viewer, chatId: string, yes: boolean) {
    if (!(await this.canOpen(tenantId, chatId, viewer))) throw AppException.forbidden('Вы не участник этого чата');
    await this.db.query(
      `INSERT INTO ai_help_prefs (tenant_id, user_id, rare_chats, asked_chats) VALUES ($1,$2, CASE WHEN $4 THEN ARRAY[$3::bigint] ELSE '{}' END, ARRAY[$3::bigint])
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET
         rare_chats = CASE WHEN $4 AND NOT ($3::bigint = ANY(ai_help_prefs.rare_chats)) THEN ai_help_prefs.rare_chats || $3::bigint
                           WHEN NOT $4 THEN array_remove(ai_help_prefs.rare_chats, $3::bigint) ELSE ai_help_prefs.rare_chats END,
         asked_chats = CASE WHEN $3::bigint = ANY(ai_help_prefs.asked_chats) THEN ai_help_prefs.asked_chats ELSE ai_help_prefs.asked_chats || $3::bigint END,
         updated_at = now()`, [tenantId, viewer.userId, chatId, yes]);
    return { rare: yes };
  }

  /** Источник задачи для карточки: договорённость, ответ исполнителя, кто подтвердил (Б5). */
  async ofTask(tenantId: string, taskId: string, viewer: Viewer) {
    const r = await this.db.one<{ fact_id: string; chat_id: string; reply_body: string | null; reply_author: string | null; decided_by_name: string | null }>(
      `SELECT f.id::text AS fact_id, f.chat_id::text, rm.body AS reply_body, ru.full_name AS reply_author, du.full_name AS decided_by_name
         FROM ai_facts f
    LEFT JOIN chat_messages rm ON rm.id = f.reply_message_id AND rm.deleted_at IS NULL
    LEFT JOIN users ru ON ru.id = rm.author_id
    LEFT JOIN users du ON du.id = f.decided_by
        WHERE f.tenant_id=$1 AND f.task_id=$2 ORDER BY f.id DESC LIMIT 1`, [tenantId, taskId]);
    if (!r) return null;
    // ответ из чата — только тем, кто этот чат может открыть (А1)
    const open = await this.canOpen(tenantId, r.chat_id, viewer);
    return { fact_id: r.fact_id, reply_body: open ? r.reply_body : null, reply_author: open ? r.reply_author : null, decided_by_name: r.decided_by_name };
  }

  /** Данные для окна «Изменить»: поля плашки → черновик задачи из сообщения. */
  async editData(tenantId: string, id: string, viewer: Viewer) {
    const f = await this.mine(tenantId, id, viewer);
    if (f.status !== 'open') throw AppException.conflict('Предложение уже разобрано');
    return {
      factId: f.id, chatId: f.chat_id, messageId: f.message_id, title: f.title, assigneeId: f.assignee_id,
      deadline: f.due_at ? new Date(f.due_at).toISOString() : null, projectId: f.project_id, similarTaskId: f.similar_task_id,
    };
  }
}
