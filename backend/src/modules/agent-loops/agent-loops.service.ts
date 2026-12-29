import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';
import { runsBackground } from '../../common/process-role';
import { maskSecrets } from '../../common/secrets';
import { rowUsd } from '../ai/ai-spend-rules';
import { isMockModel } from '../ai/usage-catalog';
import { AiService } from '../ai/ai.service';
import { AnthillRepository } from '../anthill/anthill.repository';
import { AnthillService } from '../anthill/anthill.service';
import { BotDelivery } from '../anthill/bot-delivery.service';
import { BotPromptsService } from '../anthill/bot-prompts.service';
import { NextButton } from '../anthill/next-steps';
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import { cityZone } from '../calendar-plus/phrase-rules';
import { ChatsRepository } from '../chats/chats.repository';
import { ChatText, onChatText } from '../chats/chat-hooks';
import { KnowledgeService } from '../knowledge/knowledge.service';
import { MeetingRecap, onMeetingRecap } from '../meetings/meeting-hooks';
import { numeralsToDigits, pickDay, pickTime } from '../nl/event-draft';
import { ProactiveScheduler } from '../proactive/proactive.scheduler';
import { RealtimeService } from '../realtime/realtime.service';
import { onTaskChanged, onTaskComment, onTaskCreated, TaskChanged, TaskComment } from '../tasks/task-hooks';
import {
  alreadySaid, bothTimes, COALESCE_MS, dailyRef, deliveryPlan, deliversTo, DetectorButton, DetectorOutput, dmReminderText, effectiveMode, enforceButtons, estimateTokens, EventType,
  isStubRecipient, LocalNow, LoopMode, nextWorkStart, normalizeLoopKey, parseDetectorOutput, parseWhere, prefilter, quoteFound, remindText, resolveRecipient, roleRu, SAID_DAYS, silentSince,
  waitsForAnswer, WorkHours, isBlockerText, mergedText, needsHourCache, slimInput, TASK_MAX_MIN, TASK_QUIET_MIN,
} from './agent-loops-rules';
import { genitive } from '../../common/text/ru-names';
import { AgentLoopsRepository, LoopRow, MessageRow, Person } from './agent-loops.repository';

/** Событие для детектора: откуда, кто, что сказано. */
interface LoopEvent {
  tenantId: string;
  /** ключ повтора в журнале: m:<msgId>, c:<commentId>, q:<msgId>, overdue:<task>:<day>, … */
  ref: string;
  type: EventType;
  text: string;
  authorId: string | null;
  authorTz?: string | null;
  where: { kind: 'chat' | 'task' | 'meeting'; id: string; title: string | null; chatKind?: string | null; projectId?: string | null };
  source: 'live' | 'timer';
  /** #5703: просрочка или сдача — своё дело со своим ключом: одно сообщение, старая переписка по задаче его не глушит */
  onceKey?: string;
  /** #5697: событие отобрано очередью задачи — фильтр и «ждём час» уже пройдены */
  ready?: boolean;
  /** первое сообщение склейки — история чата берётся до него */
  firstMessageId?: string | null;
}

interface Context {
  people: Person[];
  owner: { id: string; name: string } | null;
  tenantTz: string;
  work: WorkHours;
  /** все тексты, в которых может быть цитата */
  haystacks: string[];
  /** участники личного чата — получатели только из них */
  dmMembers: string[] | null;
  chatMembers: string[];
  task: { id: string; project_id: string; assignee_id: string | null; creator_id: string | null; reviewer_id: string | null } | null;
  projectId: string | null;
  input: Record<string, unknown>;
}

const FEATURE = 'agent_loops';
const MAX_TIMER_EVENTS = 3;
const DAY_MS = 86_400_000;

/**
 * #5176: фоновый помощник QEVO-бота.
 *
 * Слушает события (сообщения, комментарии, пункты итогов встреч, изменения задач и
 * таймеры), зовёт детектор (промпт agent.loops), проверяет его ответ правилами, которым
 * модель не доверяем (схема, цитата, приватность, «Да» на чужое, частота, тишина), и
 * доставляет сообщение в личный чат с ботом, в задачу или в групповой чат. Каждый прогон
 * — строка журнала для консоли обучения; режим «тень» пишет журнал и ничего не шлёт.
 */
@Injectable()
export class AgentLoopsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('AgentLoops');
  /** склейка реплик одного автора в одном месте (ТЗ п. 9) */
  private readonly pending = new Map<string, { timer: NodeJS.Timeout; ev: LoopEvent; texts: string[] }>();
  private queueTimer: NodeJS.Timeout | null = null;
  private queueBusy = false;
  private readonly modeCache = new Map<string, { at: number; mode: LoopMode; single: string | null }>();

  constructor(
    private readonly repo: AgentLoopsRepository,
    private readonly ai: AiService,
    private readonly prompts: BotPromptsService,
    private readonly anthillRepo: AnthillRepository,
    private readonly anthill: AnthillService,
    private readonly delivery: BotDelivery,
    private readonly chats: ChatsRepository,
    private readonly realtime: RealtimeService,
    private readonly scheduler: ProactiveScheduler,
    private readonly knowledge: KnowledgeService,
  ) {}

  onModuleInit(): void {
    onChatText((m) => this.onChat(m));
    onTaskComment((c) => this.onComment(c));
    onTaskChanged((c) => this.onChanged(c));
    onTaskCreated(async (t) => { if (t.actorId) await this.repo.closeByTask(t.tenantId, String(t.actorId)); });
    onMeetingRecap((r) => this.onRecap(r));
    this.scheduler.add('фоновый помощник', () => this.tick());
    if (!runsBackground() || process.env.NODE_ENV === 'test') return;
    this.queueTimer = setInterval(() => { void this.flushDue().catch((e) => this.log.warn(`очередь событий: ${(e as Error).message}`)); }, 60_000);
    this.queueTimer.unref?.();
  }
  onModuleDestroy(): void { if (this.queueTimer) clearInterval(this.queueTimer); }

  // ───────────── режимы ─────────────

  async modeOf(tenantId: string): Promise<{ mode: LoopMode; single: string | null }> {
    const c = this.modeCache.get(tenantId);
    if (c && Date.now() - c.at < 60_000) return c;
    const rows = await this.repo.modes(tenantId);
    const t = rows.find((r) => r.tenant_id !== null) ?? null;
    const g = rows.find((r) => r.tenant_id === null) ?? null;
    const v = { at: Date.now(), mode: effectiveMode(t?.mode ?? null, g?.mode ?? null), single: t?.single_user_id ?? null };
    this.modeCache.set(tenantId, v);
    return v;
  }

  async modes(tenantId: string) {
    const rows = await this.repo.modes(tenantId);
    const t = rows.find((r) => r.tenant_id !== null) ?? null;
    const g = rows.find((r) => r.tenant_id === null) ?? null;
    const people = await this.repo.people(tenantId);
    return {
      tenant: t ? { mode: t.mode, singleUserId: t.single_user_id, updatedAt: t.updated_at, updatedBy: t.updated_by } : null,
      global: g ? { mode: g.mode, updatedAt: g.updated_at, updatedBy: g.updated_by } : null,
      effective: effectiveMode(t?.mode ?? null, g?.mode ?? null),
      people: people.map((p) => ({ id: p.id, name: p.name, role: p.role })),
      stats: await this.repo.stats(tenantId, 7),
      days: await this.days(tenantId, 14),
    };
  }

  /** #5697: деньги, платные обращения и дошедшие сообщения по дням. */
  async days(tenantId: string, n: number) {
    const [use, sent] = await Promise.all([this.repo.usageByDay(tenantId, n), this.repo.sentByDay(tenantId, n)]);
    const out = new Map<string, { day: string; usd: number; calls: number; sent: number; exact: boolean }>();
    const at = (day: string) => out.get(day) ?? out.set(day, { day, usd: 0, calls: 0, sent: 0, exact: day > '2026-12-29' }).get(day)!;
    for (const u of use) {
      if (isMockModel(u.model)) continue;
      const d = at(u.day);
      d.usd += rowUsd({ model: u.model, input: Number(u.input), output: Number(u.output), stored: Number(u.stored), cached: Number(u.cached ?? 0), hour: Number(u.hour ?? 0) });
      d.calls += u.calls;
    }
    for (const s of sent) at(s.day).sent = s.n;
    return [...out.values()].sort((a, b) => b.day.localeCompare(a.day));
  }

  async setTenantMode(tenantId: string, mode: LoopMode, singleUserId: string | null, by: string | null) {
    if (mode === 'all') throw AppException.validation('«Для всех» включается отдельной кнопкой владельца');
    if (mode === 'single' && !singleUserId) throw AppException.validation('Выберите человека для режима «одному»');
    await this.repo.setMode(tenantId, mode, mode === 'single' ? singleUserId : null, by);
    this.modeCache.delete(tenantId);
  }

  async setGlobal(on: boolean, by: string | null) {
    await this.repo.setMode(null, on ? 'all' : 'off', null, by);
    this.modeCache.clear();
  }

  // ───────────── события ─────────────

  private async onChat(m: ChatText): Promise<void> {
    if (m.chatKind === 'channel' || m.chatKind === 'external') return;
    if ((await this.modeOf(m.tenantId)).mode === 'off') return;
    // ответ человека там, где его ждали, закрывает петлю (ТЗ п. 20)
    await this.repo.closeByReply(m.tenantId, m.authorId, 'chat', m.chatId, 'ответил в чате').catch(() => undefined);
    // #5191 п. 9: личную переписку детектор не читает; вопрос без ответа час — шаблон по таймеру
    if (m.chatKind === 'dm') return;
    const text = m.text.trim();
    if (!text) return;
    this.coalesce(`${m.tenantId}:chat:${m.chatId}:${m.authorId}`, {
      tenantId: m.tenantId, ref: `m:${m.messageId}`, type: 'сообщение', text, authorId: m.authorId, authorTz: m.authorTz ?? null,
      where: { kind: 'chat', id: m.chatId, title: m.chatTitle, chatKind: m.chatKind }, source: 'live', firstMessageId: m.messageId,
    });
  }

  private async onComment(c: TaskComment): Promise<void> {
    if ((await this.modeOf(c.tenantId)).mode === 'off') return;
    await this.repo.closeByReply(c.tenantId, c.authorId, 'task', c.taskId, 'ответил в задаче').catch(() => undefined);
    const text = c.text.trim();
    if (!text) return;
    await this.queueTask({
      tenantId: c.tenantId, ref: `c:${c.commentId}`, type: 'комментарий', text, authorId: c.authorId, authorTz: c.authorTz ?? null,
      where: { kind: 'task', id: c.taskId, title: null, projectId: c.projectId }, source: 'live',
    });
  }

  private async onChanged(c: TaskChanged): Promise<void> {
    // название уточнил сам ИИ (#5623), а не человек, — обсуждать нечего
    if (!c.actorId && c.fields?.length === 1 && c.fields[0] === 'title') return;
    if ((await this.modeOf(c.tenantId)).mode === 'off') return;
    await this.queueTask({
      tenantId: c.tenantId, ref: `tc:${c.taskId}:${Date.now()}`, type: 'изменение задачи', text: c.summary, authorId: c.actorId,
      where: { kind: 'task', id: c.taskId, title: null, projectId: c.projectId }, source: 'live',
    });
  }

  // ── #5697: события одной задачи разбираются вместе ──

  private async queueTask(ev: LoopEvent): Promise<void> {
    const text = maskSecrets(ev.text);
    await this.repo.enqueue(ev.tenantId, ev.where.id, { ...ev, text });
    if (prefilter(text, ev.type).skip) return;
    if ((ev.type === 'комментарий' && isBlockerText(text)) || await this.dueToday(ev)) await this.flushTask(ev.tenantId, ev.where.id);
  }

  /** Срок задачи сегодня — разбираем сразу; если только что разбирали, следующие события ждут вместе. */
  private async dueToday(ev: LoopEvent): Promise<boolean> {
    if (ev.type === 'комментарий' && waitsForAnswer(ev.text)) return false;
    const t = await this.repo.task(ev.tenantId, ev.where.id);
    if (!t?.deadline_at || t.closed_at) return false;
    const { timezone } = await this.repo.tenant(ev.tenantId);
    if (this.localNow(new Date(t.deadline_at).getTime(), timezone).date !== this.localNow(Date.now(), timezone).date) return false;
    return !(await this.repo.paidRecently(ev.tenantId, this.whereLabel(ev), 30));
  }

  async flushDue(): Promise<void> {
    if (this.queueBusy) return;
    this.queueBusy = true;
    try {
      const due = await this.repo.dueQueue(TASK_QUIET_MIN, TASK_MAX_MIN);
      let i = 0;
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (i < due.length) {
          const g = due[i++];
          await this.flushTask(g.tenant_id, g.task_id).catch((e) => this.log.warn(`события задачи ${g.task_id}: ${(e as Error).message}`));
        }
      }));
    } finally { this.queueBusy = false; }
  }

  private async flushTask(tenantId: string, taskId: string): Promise<void> {
    const rows = await this.repo.claimQueue<LoopEvent>(tenantId, taskId);
    if (!rows.length) return;
    const waits = (e: LoopEvent) => e.type === 'комментарий' && waitsForAnswer(e.text) && !isBlockerText(e.text);
    const main = rows.filter((x) => !prefilter(x.event.text, x.event.type).skip && !waits(x.event));
    if (!main.length) {
      // модель не нужна: каждое событие — своей строкой журнала с причиной
      for (const x of rows) await this.run(x.event);
    } else {
      const [people, tenant] = await Promise.all([this.repo.people(tenantId), this.repo.tenant(tenantId)]);
      const last = main[main.length - 1].event;
      const text = mergedText(rows.map((x) => ({
        type: x.event.type, text: x.event.text, author: people.find((p) => p.id === x.event.authorId)?.name ?? null, waiting: waits(x.event),
        time: new Date(x.created_at).toLocaleTimeString('ru-RU', { timeZone: tenant.timezone, hour: '2-digit', minute: '2-digit' }),
      })));
      await this.run({ ...last, type: main.some((x) => x.event.type === 'комментарий') ? 'комментарий' : last.type, text, ready: true });
    }
    await this.repo.dropQueue(rows.map((x) => x.id));
  }

  private async onRecap(r: MeetingRecap): Promise<void> {
    if ((await this.modeOf(r.tenantId)).mode === 'off') return;
    let i = 0;
    for (const it of r.items) {
      i += 1;
      const kind = it.kind === 'decision' ? 'решение' : it.kind === 'draft' ? 'черновик задачи' : 'открытый вопрос';
      const text = `${kind}: ${it.text}${it.assignee ? ` — ${it.assignee}` : ''}${it.quote ? `\nЦитата: «${it.quote}»` : ''}`;
      await this.run({
        tenantId: r.tenantId, ref: `rc:${r.meetingId}:${i}`, type: 'итог встречи', text, authorId: null,
        where: { kind: 'meeting', id: r.meetingId, title: r.title, projectId: r.projectId }, source: 'live',
      }).catch((e) => this.log.warn(`итог встречи ${r.meetingId}/${i}: ${(e as Error).message}`));
    }
  }

  private coalesce(key: string, ev: LoopEvent): void {
    const cur = this.pending.get(key);
    if (cur) {
      clearTimeout(cur.timer);
      cur.texts.push(ev.text);
      cur.ev.ref = ev.ref; // журнал — по последнему сообщению; история — до первого
      cur.timer = setTimeout(() => this.flush(key), COALESCE_MS);
      cur.timer.unref?.();
      return;
    }
    const timer = setTimeout(() => this.flush(key), COALESCE_MS);
    timer.unref?.();
    this.pending.set(key, { timer, ev, texts: [ev.text] });
  }

  private flush(key: string): void {
    const p = this.pending.get(key);
    if (!p) return;
    this.pending.delete(key);
    const ev = { ...p.ev, text: p.texts.join('\n') };
    void this.run(ev).catch((e) => this.log.warn(`событие ${ev.ref}: ${(e as Error).message}`));
  }

  // ───────────── прогон ─────────────

  private async run(ev0: LoopEvent): Promise<void> {
    // пароли, ключи, карты из переписки в модель не уходят (PROJECT_MEMORY: любой новый путь текста в ИИ — через maskSecrets)
    const ev: LoopEvent = { ...ev0, text: maskSecrets(ev0.text) };
    const { mode, single } = await this.modeOf(ev.tenantId);
    if (mode === 'off') return;
    if (ev.source === 'timer' && await this.repo.processed(ev.tenantId, ev.ref)) return;

    const pf = prefilter(ev.text, ev.type);
    if (pf.skip && !ev.ready) {
      await this.repo.insertRun({
        tenantId: ev.tenantId, source: ev.source, eventRef: ev.ref, eventType: ev.type, eventWhere: this.whereLabel(ev), eventText: ev.text,
        authorId: ev.authorId, action: 'none', whySilent: `фильтр: ${pf.reason}`, delivered: 'none', mode, ms: 0,
      });
      return;
    }
    // #5191 п. 8: свежий вопрос или @-упоминание адресат видит сам — детектор позовёт таймер через час без ответа
    if (!ev.ready && ev.source === 'live' && (ev.type === 'сообщение' || ev.type === 'комментарий') && waitsForAnswer(ev.text)) {
      await this.repo.insertRun({
        tenantId: ev.tenantId, source: ev.source, eventRef: ev.ref, eventType: ev.type, eventWhere: this.whereLabel(ev), eventText: ev.text,
        authorId: ev.authorId, action: 'none', whySilent: 'свежий вопрос или упоминание — ждём ответа час', delivered: 'none', mode, ms: 0, reason: 'wait_hour',
      });
      return;
    }

    // #5618: та же просрочка или приёмка, о которой уже сказано, — без модели
    const daily = ev.source === 'timer' ? dailyRef(ev.ref) : null;
    if (daily) {
      const runs = await this.repo.saidRuns(ev.tenantId, daily, SAID_DAYS);
      const text = ev.text.slice(0, 2000);
      const said = alreadySaid(runs, text, mode);
      // #5703: модель дважды промолчала — снова зовём, только если с тех пор был комментарий или сменился этап
      const silent = said ? null : silentSince(runs, text);
      if (said || (silent && !(await this.repo.taskTouchedSince(ev.tenantId, ev.where.id, silent)))) {
        await this.repo.insertRun({
          tenantId: ev.tenantId, source: ev.source, eventRef: ev.ref, eventType: ev.type, eventWhere: this.whereLabel(ev), eventText: ev.text,
          authorId: ev.authorId, action: 'none', whySilent: said ? 'об этом уже сказано, ничего не изменилось' : 'в задаче ничего нового', delivered: 'none', mode, ms: 0,
          reason: said ? 'already_said' : 'nothing_new',
        });
        return;
      }
    }

    const ctx = await this.context(ev);
    const prompt = await this.prompts.get(ev.tenantId, 'agent.loops');
    const t0 = Date.now();
    const userJson = JSON.stringify(ctx.input);
    let raw = '';
    let model = '';
    let degraded = false;
    let usage: { cached?: number; hour?: number } | undefined;
    try {
      const cacheHour = needsHourCache(await this.repo.lastPaid(ev.tenantId, prompt.version ?? null));
      const r = await this.ai.generateWithModel(ev.tenantId, prompt.text, userJson, FEATURE, { maxTokens: 1200, timeoutMs: 90_000, promptVersionId: prompt.versionId, cacheHour });
      raw = r.text; model = r.model; degraded = r.degraded; usage = r.usage;
    } catch (e) {
      await this.repo.insertRun({
        tenantId: ev.tenantId, source: ev.source, eventRef: ev.ref, eventType: ev.type, eventWhere: this.whereLabel(ev), eventText: ev.text, authorId: ev.authorId,
        input: ctx.input, delivered: 'error', error: `модель: ${(e as Error).message}`, mode, ms: Date.now() - t0, promptVersion: prompt.version ?? null,
      });
      return;
    }
    const ms = Date.now() - t0;
    const base = {
      tenantId: ev.tenantId, source: ev.source, eventRef: ev.ref, eventType: ev.type, eventWhere: this.whereLabel(ev), eventText: ev.text, authorId: ev.authorId,
      input: ctx.input, outputRaw: raw, mode, ms, model, promptVersion: prompt.version ?? null, tokensIn: estimateTokens(prompt.text + userJson), tokensOut: estimateTokens(raw), cachedTokens: usage?.cached ?? null, cacheHourTokens: usage?.hour ?? null,
    };
    // #5270: у пространства нет ключа ИИ — отвечает заглушка; это не сбой, а «молчим», без ошибки в журнале
    if (degraded || /^mock/.test(model)) {
      await this.repo.insertRun({ ...base, action: 'none', delivered: 'none', whySilent: 'нет ключа ИИ — детектор не запускался', reason: 'no_ai' });
      return;
    }
    const parsed = parseDetectorOutput(raw);
    if (!parsed.ok || !parsed.value) {
      await this.repo.insertRun({ ...base, output: parsed.value, action: parsed.value?.action ?? null, delivered: 'error', error: `ответ отклонён: ${parsed.errors.join('; ')}`, reason: 'rejected_by_check:schema' });
      return;
    }
    let out = parsed.value;
    // #5191 п. 5: модель вернула несколько ответов — работаем с первым, причина в журнале
    const multipleNote = parsed.multiple ? 'multiple' : null;
    if (out.action === 'none' || out.action === 'close') {
      if (out.action === 'close' && out.loop_id) {
        const key = normalizeLoopKey(out.loop_id, out.text);
        const l = await this.repo.loop(ev.tenantId, key);
        if (l) await this.repo.closeLoop(l.id, 'детектор: закрыто');
      }
      await this.repo.insertRun({ ...base, output: out, action: out.action, loop: out.loop, loopKey: out.loop_id || null, confidence: out.confidence, whySilent: out.why_silent ?? (out.action === 'close' ? 'петля закрыта' : null), delivered: 'none', reason: multipleNote });
      return;
    }

    // ── проверки, которым модель не доверяем ──
    const errors: string[] = [];
    let reason: string | null = null;
    if (!out.source?.quote || !quoteFound(out.source.quote, ctx.haystacks)) { errors.push('цитата не найдена в данных события и контекста'); reason = 'rejected_by_check:quote'; }
    const special = {
      authorId: ev.authorId, ownerId: ctx.owner?.id ?? null, creatorId: ctx.task?.creator_id ?? null, assigneeId: ctx.task?.assignee_id ?? null,
    };
    const peopleForNames = ctx.people.map((p) => ({ id: p.id, name: p.name, role: p.role }));
    const resolved = (out.action === 'ask_owner' && ctx.owner ? [{ name: ctx.owner.name, why: out.recipients[0]?.why ?? 'нужно решение руководителя' }] : out.recipients)
      .map((r) => ({ ...r, id: resolveRecipient(r.name, peopleForNames, special) }));
    const unresolved = resolved.filter((r) => !r.id);
    let recipients = resolved.filter((r): r is { name: string; why: string; id: string } => !!r.id);
    // приватность личного чата (ТЗ п. 10): получатели — только его участники
    if (ctx.dmMembers) {
      const leaked = recipients.filter((r) => !ctx.dmMembers!.includes(r.id));
      if (leaked.length) { errors.push(`получатели вне личного чата: ${leaked.map((r) => r.name).join(', ')}`); reason = reason ?? 'not_participant'; }
      recipients = recipients.filter((r) => ctx.dmMembers!.includes(r.id));
    }
    // уникальные
    recipients = recipients.filter((r, i, a) => a.findIndex((x) => x.id === r.id) === i);
    /*
      #5191 п. 6: получатель-заглушка («Команда», «Участники встречи», «Неизвестно») или
      человек не из пространства — сообщение не уходит. Вместо него автору события (без
      автора — руководителю) вопрос «Кому поручить: …?», в журнал bad_recipient.
    */
    if (!errors.length && out.action !== 'ask_owner' && (unresolved.length || !recipients.length)) {
      const askId = (ev.authorId && ctx.people.some((p) => p.id === ev.authorId) ? ev.authorId : null) ?? ctx.owner?.id ?? null;
      const asked = askId ? ctx.people.find((p) => p.id === askId) : null;
      const names = unresolved.map((r) => `«${r.name}»${isStubRecipient(r.name) ? '' : ' (нет в пространстве)'}`).join(', ');
      if (!asked) {
        errors.push(`получатель не найден среди людей пространства: ${names}`);
      } else {
        const topic = out.text.split('\n')[0].trim().replace(/[.!?]+$/, '');
        out = { ...out, action: 'ask_owner', text: `Кому поручить: ${topic.charAt(0).toLowerCase()}${topic.slice(1)}?`, buttons: [] };
        recipients = [{ name: asked.name, why: `модель указала получателя ${names || 'без имени'} — нужно ваше решение`, id: asked.id }];
      }
      reason = 'bad_recipient';
    }
    if (!recipients.length && !errors.length) { errors.push('получатель не найден среди людей пространства'); reason = 'bad_recipient'; }
    if (errors.length) {
      await this.repo.insertRun({ ...base, output: out, action: out.action, loop: out.loop, loopKey: out.loop_id || null, confidence: out.confidence, recipients: out.recipients, delivered: 'error', error: errors.join('; '), reason });
      return;
    }

    const modelKey = normalizeLoopKey(out.loop_id, out.text);
    const loopKey = ev.onceKey ? normalizeLoopKey(ev.onceKey, out.text) : modelKey;
    // тему этой задачи человек отключил — новый ключ отказ не обходит
    const muted = ev.onceKey ? (await this.repo.loopStatus(ev.tenantId, modelKey)) === 'muted' : false;
    const owner = recipients[0].id;
    const loop = await this.repo.upsertLoop({ tenantId: ev.tenantId, key: loopKey, loop: out.loop, ownerId: owner });
    const recJson = recipients.map((r) => ({ id: r.id, name: r.name, why: r.why }));
    if (muted || loop.status !== 'open') {
      await this.repo.insertRun({ ...base, output: out, action: out.action, loop: out.loop, loopKey, confidence: out.confidence, recipients: recJson, whySilent: muted || loop.status === 'muted' ? 'тема отключена человеком' : 'петля уже закрыта', delivered: 'none', reason: 'loop_closed' });
      return;
    }
    if (loop.messages >= 2 || (loop.messages >= 1 && out.action !== 'remind')) {
      await this.repo.insertRun({ ...base, output: out, action: out.action, loop: out.loop, loopKey, confidence: out.confidence, recipients: recJson, whySilent: loop.messages >= 2 ? 'по петле уже два сообщения' : 'по петле уже написано, ждём напоминание', delivered: 'none', reason: 'duplicate_loop' });
      return;
    }

    const buttons = enforceButtons(out.buttons);
    const text = this.withBothTimes(out.text, ev, ctx, recipients[0].id);
    const runId = await this.repo.insertRun({ ...base, output: { ...out, buttons }, action: out.action, loop: out.loop, loopKey, confidence: out.confidence, recipients: recJson, delivered: 'none', reason: reason ?? multipleNote });

    // ── куда и кому ──
    // #5191 п. 16: в общий (групповой) чат помощник не пишет никогда, даже если модель так
    // указала, — только в личку получателю или в задачу
    const where = parseWhere(out.where);
    let whereKind: 'dm' | 'task' = 'dm';
    let whereId: string | null = null;
    if (where.kind === 'task') { whereKind = 'task'; whereId = where.id; }
    if (whereKind === 'task' && whereId && ev.where.kind === 'task' && whereId !== ev.where.id && !(await this.repo.task(ev.tenantId, whereId))) {
      whereKind = 'dm'; whereId = null;
    }

    const now = Date.now();
    const sentAny: string[] = [];
    let delivered: string = 'none';
    // #5191 п. 4: первая причина недоставки — кодом в журнал
    let skip: string | null = null;
    const source = { ...out.source, whereKind: ev.where.kind, whereId: ev.where.id, eventRef: ev.ref, projectId: ctx.projectId };
    for (const r of recipients) {
      const person = ctx.people.find((p) => p.id === r.id);
      const prefs = await this.repo.prefs(ev.tenantId, r.id);
      const why = { why: r.why, loop: out.loop, loopKey, event: ev.ref };
      if (!prefs.enabled) { await this.note(runId, 'blocked', `${r.name}: помощник выключен`); skip = skip ?? 'user_off'; delivered = delivered === 'none' ? 'blocked' : delivered; continue; }
      if (prefs.muted.some((m) => (m.loop && m.loop === out.loop && m.topic === loopKey) || m.topic === loopKey || m.topic === modelKey)) { await this.note(runId, 'blocked', `${r.name}: тема отключена`); skip = skip ?? 'loop_closed'; delivered = delivered === 'none' ? 'blocked' : delivered; continue; }
      if (!deliversTo(mode, r.id, single)) {
        await this.repo.insertMessage({ tenantId: ev.tenantId, runId, loopId: loop.id, userId: r.id, kind: 'send', whereKind, whereId, text, source, buttons, why, scheduledAt: null });
        delivered = delivered === 'none' ? 'shadow' : delivered;
        continue;
      }
      const tz = person?.timezone || ctx.tenantTz;
      const local = this.localNow(now, tz);
      const sentToday = await this.repo.sentSince(ev.tenantId, r.id, this.startOfLocalDay(now, tz));
      const plan = deliveryPlan({
        loop: out.loop, text, local, quiet: { from: person?.quiet_from ?? null, to: person?.quiet_to ?? null }, work: ctx.work,
        sentToday, dailyLimit: prefs.daily_limit, modelDelayUntil: out.delay_until, nowMs: now,
      });
      if (plan.when === 'digest') {
        await this.repo.insertMessage({ tenantId: ev.tenantId, runId, loopId: loop.id, userId: r.id, kind: 'digest', whereKind, whereId, text, source, buttons, why: { ...why, reason: plan.reason }, scheduledAt: null });
        delivered = 'digest';
        skip = skip ?? 'limit_day';
        continue;
      }
      if (plan.when === 'delay') {
        const at = this.delayUntil(local, tz, ctx.work, person, out.delay_until, now);
        await this.repo.insertMessage({ tenantId: ev.tenantId, runId, loopId: loop.id, userId: r.id, kind: 'send', whereKind, whereId, text, source, buttons, why: { ...why, reason: plan.reason }, scheduledAt: at });
        delivered = delivered === 'sent' ? 'sent' : 'queued';
        skip = skip ?? (plan.reason === 'delay_until от модели' ? null : 'quiet_hours');
        sentAny.push(r.id);
        continue;
      }
      const row = await this.repo.insertMessage({ tenantId: ev.tenantId, runId, loopId: loop.id, userId: r.id, kind: 'send', whereKind, whereId, text, source, buttons, why, scheduledAt: null });
      await this.deliver(row, ctx.people);
      delivered = 'sent';
      sentAny.push(r.id);
    }
    if (sentAny.length) {
      const remindAt = out.remind_after_min && !ev.onceKey ? new Date(now + out.remind_after_min * 60_000) : null;
      await this.repo.bumpLoop(loop.id, { remindAt, text, source, buttons });
    } else if (delivered === 'shadow' || delivered === 'digest') {
      await this.repo.bumpLoop(loop.id, { remindAt: null, text, source, buttons });
    }
    await this.repo.setRunDelivery(runId, delivered, null, skip);
  }

  private async note(runId: string, delivered: string, reason: string): Promise<void> {
    await this.repo.setRunDelivery(runId, delivered, reason);
  }

  private whereLabel(ev: LoopEvent): string {
    if (ev.where.kind === 'task') return `задача #${ev.where.id}`;
    if (ev.where.kind === 'meeting') return `встреча «${ev.where.title ?? ev.where.id}»`;
    return ev.where.chatKind === 'dm' ? 'личный чат' : `чат «${ev.where.title ?? ev.where.id}»`;
  }

  /** ТЗ п. 16: назван чужой пояс («8 по Киеву») — в тексте оба времени, сначала пояс получателя. */
  private withBothTimes(text: string, ev: LoopEvent, ctx: Context, recipientId: string): string {
    const city = cityZone(ev.text);
    if (!city) return text;
    const at = pickTime(numeralsToDigits(ev.text));
    if (!at) return text;
    const recipient = ctx.people.find((p) => p.id === recipientId);
    const rtz = recipient?.timezone || ctx.tenantTz;
    const localNow = new Date(new Date().toLocaleString('en-US', { timeZone: city.zone }));
    const day = pickDay(ev.text, localNow) ?? localNow;
    const ms = zonedToUtc(day.getFullYear(), day.getMonth() + 1, day.getDate(), at.hour, at.minute, city.zone);
    const both = bothTimes(ms, rtz, city.zone, `по ${city.name}`);
    if (!both.includes('(')) return text;
    return /\(\d{1,2}:\d{2}/.test(text) ? text : `${text}\nВремя: ${both}.`;
  }

  // ───────────── контекст ─────────────

  private async context(ev: LoopEvent): Promise<Context> {
    const [people, owner, tenant] = await Promise.all([this.repo.people(ev.tenantId), this.repo.owner(ev.tenantId), this.repo.tenant(ev.tenantId)]);
    const nameOf = (id: string | null | undefined) => people.find((p) => p.id === String(id ?? ''))?.name ?? null;
    const author = ev.authorId ? people.find((p) => p.id === ev.authorId) ?? null : null;
    const authorTz = ev.authorTz || author?.timezone || tenant.timezone;
    const haystacks: string[] = [ev.text];
    let dmMembers: string[] | null = null;
    let chatMembers: string[] = [];
    let task: Context['task'] = null;
    let projectId: string | null = ev.where.projectId ?? null;
    const context: Record<string, unknown> = {};

    if (ev.where.kind === 'chat') {
      const [chat, members, history] = await Promise.all([
        this.repo.chat(ev.tenantId, ev.where.id), this.repo.chatMembers(ev.tenantId, ev.where.id),
        this.repo.chatHistory(ev.tenantId, ev.where.id, ev.firstMessageId ?? null, 30),
      ]);
      chatMembers = members.map((m) => m.id);
      if (chat?.kind === 'dm') dmMembers = chatMembers;
      projectId = chat?.linked_project_id ?? chat?.project_id ?? projectId;
      const chatKindRu = chat?.kind === 'dm' ? 'личный' : 'групповой';
      context.chat = { kind: chatKindRu, title: chat?.title ?? null, participants: members.map((m) => ({ name: m.name, role: roleRu(m.role) })) };
      const bodies = history.map((h) => maskSecrets(h.body));
      context.messages = history.map((h, i) => ({ id: h.id, author: h.is_ai ? 'QEVO Bot' : h.author, time: h.created_at, text: bodies[i], file: h.has_file || undefined, chat_kind: chatKindRu }));
      haystacks.push(...bodies);
    }
    if (ev.where.kind === 'task' || /задач[аеи]?\s*#?\s*\d+/i.test(ev.text)) {
      const ids = new Set<string>();
      if (ev.where.kind === 'task') ids.add(ev.where.id);
      for (const m of ev.text.matchAll(/задач[аеи]?\s*#?\s*(\d+)/gi)) ids.add(m[1]);
      const tasks: unknown[] = [];
      for (const id of [...ids].slice(0, 3)) {
        const t = await this.repo.task(ev.tenantId, id);
        if (!t) continue;
        const comments = await this.repo.taskComments(ev.tenantId, id, 10);
        if (ev.where.kind === 'task' && id === ev.where.id) { task = t; projectId = t.project_id; }
        tasks.push({
          id: t.id, title: t.title, description: t.description ? maskSecrets(t.description.slice(0, 1500)) : null, project: t.project, column: t.column, stage: t.stage,
          status: t.status, approval: t.approval_state, assignee: t.assignee, creator: t.creator, reviewer: nameOf(t.reviewer_id), deadline: t.deadline_at, submitted_at: t.submitted_at,
          created_at: t.created_at, updated_at: t.updated_at, closed_at: t.closed_at, priority: t.priority,
          comments: comments.map((c) => ({ id: c.id, author: c.is_ai ? 'QEVO Bot' : c.author, time: c.created_at, text: maskSecrets(c.body), files: c.files ?? undefined })),
        });
        haystacks.push(t.title, maskSecrets(t.description ?? ''), ...comments.map((c) => maskSecrets(c.body)));
      }
      if (tasks.length) context.tasks = tasks;
    }
    if (ev.where.kind === 'meeting') {
      const [m, summary, drafts] = await Promise.all([
        this.repo.meeting(ev.tenantId, ev.where.id), this.repo.meetingSummary(ev.tenantId, ev.where.id), this.repo.meetingDrafts(ev.tenantId, ev.where.id),
      ]);
      projectId = m?.project_id ?? projectId;
      if (m?.chat_id) chatMembers = (await this.repo.chatMembers(ev.tenantId, m.chat_id)).map((x) => x.id);
      const decisions = Array.isArray(summary?.decisions) ? summary!.decisions.map((d) => (typeof d === 'string' ? d : String((d as { text?: string })?.text ?? ''))) : [];
      context.meeting = {
        title: m?.title ?? ev.where.title, date: m?.happened_at ?? null, summary: maskSecrets(summary?.summary ?? null), decisions,
        task_drafts: drafts.map((d) => ({ title: d.title, assignee: d.assignee ?? d.assignee_hint, deadline: d.deadline_at, quote: d.quote, status: d.status, task_id: d.task_id })),
        participants: chatMembers.map((id) => nameOf(id)).filter(Boolean),
      };
      haystacks.push(summary?.summary ?? '', ...decisions, ...drafts.map((d) => `${d.title} ${d.quote ?? ''}`));
    }
    if (projectId) {
      const [recent, def] = await Promise.all([this.repo.recentDecisions(ev.tenantId, projectId, 14), this.repo.defaultAssignee(ev.tenantId, projectId)]);
      if (recent.length) {
        context.recent_meetings = recent.map((r) => ({ title: r.title, date: r.happened_at, decisions: Array.isArray(r.decisions) ? r.decisions.slice(0, 10) : [] }));
        for (const r of recent) if (Array.isArray(r.decisions)) haystacks.push(...r.decisions.map((d) => (typeof d === 'string' ? d : String((d as { text?: string })?.text ?? ''))));
      }
      context.defaults = { default_assignee: def ? def.name : null, owner: owner?.name ?? null };
    } else {
      context.defaults = { default_assignee: null, owner: owner?.name ?? null };
    }
    // Инфоцентр и справка — короткими выдержками, только по теме события (ТЗ п. 7)
    // у изменения задачи («колонка → «Готово»») темы нет — искать не по чему (#5697)
    if (ev.text.length >= 20 && ev.type !== 'изменение задачи') {
      const hits = await this.knowledge.search(ev.tenantId, ev.text.slice(0, 500), 3, projectId ?? undefined, ['hub', 'regulation', 'gdoc', 'file']).catch(() => []);
      if (hits.length) {
        context.knowledge = hits.map((h) => ({ title: h.title, snippet: String(h.snippet ?? '').slice(0, 400) }));
        haystacks.push(...hits.map((h) => String(h.snippet ?? '')));
      }
    }
    context.people = people.map((p) => ({ name: p.name, role: roleRu(p.role) }));

    // история: что бот уже писал этим людям, открытые петли
    const openLoops = await this.openLoopsFor(ev.tenantId, chatMembers.length ? chatMembers : people.map((p) => p.id));
    const history = { bot_messages: openLoops.messages, open_loops: openLoops.loops };

    const now = new Date();
    const whereRu = ev.where.kind === 'task' ? `задача #${ev.where.id}` : ev.where.kind === 'meeting' ? `встреча «${ev.where.title ?? ''}»` : ev.where.chatKind === 'dm' ? 'личный чат' : `чат «${ev.where.title ?? ''}»`;
    const input = {
      event: {
        type: ev.type, text: ev.text, author: author?.name ?? (ev.type === 'итог встречи' ? 'итоги встречи' : 'система'), author_role: author ? roleRu(author.role) : null,
        where: whereRu, chat_kind: ev.where.kind === 'task' ? 'задача' : ev.where.kind === 'meeting' ? 'встреча' : ev.where.chatKind === 'dm' ? 'личный' : 'групповой',
        time: now.toISOString(), timezone: authorTz, ref: ev.ref,
      },
      context, history,
      now: { iso: now.toISOString(), local: now.toLocaleString('ru-RU', { timeZone: tenant.timezone, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }), timezone: tenant.timezone },
      work_hours: { start: tenant.work.start, end: tenant.work.end, weekend_days: tenant.work.weekendDays, timezone: tenant.timezone },
    };
    return { people, owner, tenantTz: tenant.timezone, work: tenant.work, haystacks, dmMembers, chatMembers, task, projectId, input: slimInput(input, ev.where.kind === 'task') };
  }

  private async openLoopsFor(tenantId: string, userIds: string[]) {
    const since = new Date(Date.now() - 3 * DAY_MS);
    const msgs: { to: string; text: string; time: Date | null; reaction: string | null; loop: string | null }[] = [];
    const loops: { loop_id: string; loop: string | null; owner: string | null; messages: number; status: string }[] = [];
    const seen = new Set<string>();
    for (const uid of userIds.slice(0, 12)) {
      const rows = await this.repo.recentMessagesTo(tenantId, uid, since, 5);
      for (const r of rows) {
        msgs.push({ to: r.user_name, text: r.text.slice(0, 300), time: r.sent_at, reaction: r.reaction, loop: r.loop_key });
        if (r.loop_id && !seen.has(r.loop_id)) { seen.add(r.loop_id); loops.push({ loop_id: r.loop_key ?? '', loop: r.loop, owner: r.user_name, messages: r.messages ?? 0, status: r.loop_status ?? 'open' }); }
      }
    }
    return { messages: msgs.slice(0, 20), loops: loops.slice(0, 20) };
  }

  // ───────────── доставка ─────────────

  private localNow(ms: number, tz: string): LocalNow {
    const p = zonedParts(ms, tz);
    return { date: p.date, hour: p.hh, minute: p.mm, dow: p.weekday };
  }

  private startOfLocalDay(ms: number, tz: string): Date {
    const p = zonedParts(ms, tz);
    const [y, m, d] = p.date.split('-').map(Number);
    return new Date(zonedToUtc(y, m, d, 0, 0, tz));
  }

  /** Когда отправить отложенное: конец тихих часов, иначе начало рабочего дня, но не раньше delay_until модели. */
  private delayUntil(local: LocalNow, tz: string, work: WorkHours, person: Person | undefined, modelDelay: string | null, nowMs: number): Date {
    const [y, m, d] = local.date.split('-').map(Number);
    let at: number;
    const nowHm = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
    const q = person?.quiet_from && person?.quiet_to ? { from: person.quiet_from.slice(0, 5), to: person.quiet_to.slice(0, 5) } : null;
    if (q && (q.from < q.to ? nowHm >= q.from && nowHm < q.to : nowHm >= q.from || nowHm < q.to)) {
      const [hh, mm] = q.to.split(':').map(Number);
      const sameDay = q.from < q.to || nowHm < q.to;
      at = zonedToUtc(y, m, d + (sameDay ? 0 : 1), hh, mm, tz);
      // после тишины может быть ещё не рабочее время — тогда к началу рабочего дня
      const afterLocal = this.localNow(at, tz);
      if (work.weekendDays.includes(afterLocal.dow) || q.to < work.start) {
        const ws = nextWorkStart(afterLocal, work);
        const [wy, wm, wd] = ws.date.split('-').map(Number);
        const [wh, wmin] = ws.time.split(':').map(Number);
        at = Math.max(at, zonedToUtc(wy, wm, wd, wh, wmin, tz));
      }
    } else {
      const ws = nextWorkStart(local, work);
      const [wy, wm, wd] = ws.date.split('-').map(Number);
      const [wh, wmin] = ws.time.split(':').map(Number);
      at = zonedToUtc(wy, wm, wd, wh, wmin, tz);
    }
    if (modelDelay) {
      const md = Date.parse(modelDelay);
      if (Number.isFinite(md) && md > at && md < nowMs + 3 * DAY_MS) at = md;
    }
    return new Date(Math.max(at, nowMs + 60_000));
  }

  private buttonsFor(row: MessageRow, buttons: DetectorButton[], source: Record<string, unknown> | null): NextButton[] {
    const out: NextButton[] = [];
    const taskId = (source as { whereKind?: string; whereId?: string } | null)?.whereKind === 'task' ? String((source as { whereId?: string }).whereId) : row.where_kind === 'task' && row.where_id ? row.where_id : null;
    buttons.forEach((b, index) => {
      const label = b.label.slice(0, 40);
      switch (b.tool) {
        case 'open_link': {
          const href = String(b.params.href ?? b.params.url ?? b.params.path ?? '');
          if (href.startsWith('/')) out.push({ kind: 'nav', label, href, side: true });
          else if (href.startsWith('http')) out.push({ kind: 'link', label, href });
          else if (taskId) out.push({ kind: 'nav', label, href: `/tasks/${taskId}`, side: true });
          else out.push({ kind: 'act', label, group: 'Что сделать', do: { type: 'loop', id: row.id, index } });
          return;
        }
        case 'accept_task':
        case 'return_task': {
          const tid = String(b.params.taskId ?? b.params.task_id ?? taskId ?? '');
          if (tid) { out.push({ kind: 'act', label, group: 'Что сделать', do: { type: 'decide', key: `review:${tid}`, action: b.tool === 'accept_task' ? 'accept' : 'return' } }); return; }
          out.push({ kind: 'act', label, group: 'Что сделать', do: { type: 'loop', id: row.id, index } });
          return;
        }
        case 'call_engineer':
          out.push({ kind: 'ui', label, action: 'support' });
          return;
        default:
          out.push({ kind: 'act', label, group: 'Что сделать', do: { type: 'loop', id: row.id, index } });
      }
    });
    out.push(
      { kind: 'act', label: 'Полезно', group: 'Отзыв', do: { type: 'loop_feedback', id: row.id, value: 'useful' } },
      { kind: 'act', label: 'Больше не предлагать', group: 'Отзыв', do: { type: 'loop_feedback', id: row.id, value: 'mute' } },
      { kind: 'act', label: 'Почему мне?', group: 'Отзыв', do: { type: 'loop_feedback', id: row.id, value: 'why' } },
    );
    return out;
  }

  private cardText(row: MessageRow, loopType: string | null): string {
    const src = row.source as { quote?: string; author?: string; date?: string; type?: string } | null;
    const head = row.kind === 'remind' ? 'Напоминание' : row.kind === 'digest' ? 'Утренняя сводка' : loopType ? this.loopTitle(loopType) : 'Фоновый помощник';
    const quote = src?.quote ? `\n\n> «${src.quote.slice(0, 300)}»${src.author ? ` — ${src.author}` : ''}${src.date ? `, ${src.date}` : ''}` : '';
    return `**${head}**\n\n${row.text}${quote}`;
  }

  private loopTitle(loop: string): string {
    const map: Record<string, string> = {
      обещание: 'Обещание', решение_без_задачи: 'Решение без задачи', срок_событие: 'Срок или событие', вопрос_без_ответа: 'Вопрос без ответа',
      блокер: 'Блокер', сдано_ждёт_приёмки: 'Сдано, ждёт приёмки', повтор: 'Повтор', противоречие: 'Противоречие', поиск: 'Поиск', 'непонятно_в_QEVO': 'Непонятно в QEVO',
    };
    return map[loop] ?? 'Фоновый помощник';
  }

  /** Отправить сообщение помощника: личка с ботом, комментарий в задаче или групповой чат. */
  private async deliver(row: MessageRow, people?: Person[]): Promise<void> {
    const loop = row.loop_id ? await this.repo.loopById(row.loop_id) : null;
    const buttons = Array.isArray(row.buttons) ? (row.buttons as DetectorButton[]) : [];
    const ppl = people ?? await this.repo.people(row.tenant_id);
    const me = ppl.find((p) => p.id === row.user_id);
    const sessionId = await this.repo.loopSession(row.tenant_id, row.user_id);
    const content = this.cardText(row, loop?.loop ?? null);
    const msg = await this.anthillRepo.addMessage({
      tenantId: row.tenant_id, sessionId, role: 'assistant', content,
      trace: { loops: { messageId: row.id, loop: loop?.loop ?? null, loopKey: loop?.loop_key ?? null, kind: row.kind } },
    });
    await this.anthillRepo.setMessageButtons(String(msg.id), this.buttonsFor(row, buttons, row.source));
    await this.repo.touchSession(sessionId);
    let path = `/chat/anthill/thread/${sessionId}`;

    if (row.where_kind === 'task' && row.where_id) {
      const t = await this.repo.task(row.tenant_id, row.where_id);
      if (t) {
        const src = row.source as { quote?: string; author?: string } | null;
        const body = `${me ? `@${me.name} ` : ''}${row.text}${src?.quote ? `\n\n> «${src.quote.slice(0, 300)}»${src.author ? ` — ${src.author}` : ''}` : ''}\n\n_Фоновый помощник QEVO. Кнопки — в чате с QEVO Bot._`;
        const cid = await this.repo.insertAiComment(row.tenant_id, t.id, row.user_id, body);
        this.realtime.emitToUsers(row.tenant_id, [row.user_id, ...(t.assignee_id ? [t.assignee_id] : []), ...(t.creator_id ? [t.creator_id] : [])], 'task.comment_added', { taskId: t.id, commentId: cid, authorId: row.user_id });
        path = `/projects/${t.project_id}/task/${t.id}`;
      }
    }
    // #5191 п. 16: в общий чат помощник не пишет никогда — и отложенное с where_kind='chat' уходит только в личку
    if (row.where_kind === 'chat' && row.where_id) path = `/chats/${row.where_id}`;

    await this.repo.markSent(row.id, String(msg.id));
    this.realtime.emitToUsers(row.tenant_id, [row.user_id], 'anthill.loop', { sessionId, messageId: String(msg.id), loopMessageId: row.id });
    await this.delivery.send(row.tenant_id, row.user_id, {
      eventKey: 'agent_loop', title: row.kind === 'remind' ? 'Напоминание помощника' : 'Фоновый помощник', body: row.text, path,
    }).catch((e) => this.log.warn(`доставка ${row.id}: ${(e as Error).message}`));
  }

  // ───────────── таймеры ─────────────

  async tick(): Promise<void> {
    await this.sendQueued().catch((e) => this.log.warn(`очередь: ${(e as Error).message}`));
    await this.reminders().catch((e) => this.log.warn(`напоминания: ${(e as Error).message}`));
    const tenants = await this.repo.tenantsInPlay();
    for (const tenantId of tenants) {
      await this.digests(tenantId).catch((e) => this.log.warn(`сводка ${tenantId}: ${(e as Error).message}`));
      await this.timers(tenantId).catch((e) => this.log.warn(`таймеры ${tenantId}: ${(e as Error).message}`));
    }
  }

  private async sendQueued(): Promise<void> {
    const due = await this.repo.dueMessages();
    for (const row of due) {
      const loop = row.loop_id ? await this.repo.loopById(row.loop_id) : null;
      const prefs = await this.repo.prefs(row.tenant_id, row.user_id);
      if ((loop && loop.status !== 'open') || !prefs.enabled) { await this.repo.cancelMessage(row.id, loop && loop.status !== 'open' ? 'петля закрыта до отправки' : 'помощник выключен'); continue; }
      await this.deliver(row).catch((e) => this.log.warn(`отложенное ${row.id}: ${(e as Error).message}`));
    }
  }

  /** Одно напоминание через 15–20 минут без реакции, потом тишина (ТЗ п. 17). */
  private async reminders(): Promise<void> {
    const due = await this.repo.dueReminders();
    for (const loop of due) {
      await this.repo.clearRemind(loop.id);
      if (loop.messages >= 2) continue;
      if (await this.repo.loopReacted(loop.id)) continue;
      const last = await this.repo.lastMessageOfLoop(loop.id);
      if (!last) continue;
      const people = await this.repo.people(loop.tenant_id);
      const person = people.find((p) => p.id === last.user_id);
      const tenant = await this.repo.tenant(loop.tenant_id);
      const tz = person?.timezone || tenant.timezone;
      const now = Date.now();
      const local = this.localNow(now, tz);
      const plan = deliveryPlan({
        loop: loop.loop as DetectorOutput['loop'], text: last.text, local, quiet: { from: person?.quiet_from ?? null, to: person?.quiet_to ?? null }, work: tenant.work,
        sentToday: await this.repo.sentSince(loop.tenant_id, last.user_id, this.startOfLocalDay(now, tz)), dailyLimit: (await this.repo.prefs(loop.tenant_id, last.user_id)).daily_limit,
        modelDelayUntil: null, nowMs: now,
      });
      if (plan.when === 'digest') continue; // лимит — напоминание не стоит шестого сообщения
      const scheduledAt = plan.when === 'delay' ? this.delayUntil(local, tz, tenant.work, person, null, now) : null;
      const row = await this.repo.insertMessage({
        tenantId: loop.tenant_id, runId: last.run_id, loopId: loop.id, userId: last.user_id, kind: 'remind', whereKind: last.where_kind as 'dm' | 'task' | 'chat', whereId: last.where_id,
        text: remindText(last.text), source: last.source, buttons: last.buttons, why: last.why, scheduledAt,
      });
      await this.repo.bumpLoop(loop.id, { remindAt: null, text: row.text, source: last.source, buttons: last.buttons });
      if (!scheduledAt) await this.deliver(row, people);
    }
  }

  /** «За вами N шагов» — утром, во время сводки человека или к началу рабочего дня (ТЗ п. 18). */
  private async digests(tenantId: string): Promise<void> {
    const users = await this.repo.usersWithDigest(tenantId);
    if (!users.length) return;
    const tenant = await this.repo.tenant(tenantId);
    const people = await this.repo.people(tenantId);
    for (const { user_id } of users) {
      const person = people.find((p) => p.id === user_id);
      const prefs = await this.repo.prefs(tenantId, user_id);
      if (!prefs.enabled || !prefs.digest_enabled) continue;
      const tz = person?.timezone || tenant.timezone;
      const now = Date.now();
      const local = this.localNow(now, tz);
      if (tenant.work.weekendDays.includes(local.dow)) continue;
      const at = prefs.digest_time ?? tenant.work.start;
      const nowHm = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
      if (nowHm < at || nowHm > tenant.work.end) continue;
      if (await this.repo.digestSentSince(tenantId, user_id, this.startOfLocalDay(now, tz))) continue;
      const items = await this.repo.digestQueue(tenantId, user_id);
      if (!items.length) continue;
      const sessionId = await this.repo.loopSession(tenantId, user_id);
      const lines = items.map((it, i) => `${i + 1}. ${it.text.split('\n')[0].slice(0, 160)}`);
      const n = items.length;
      const content = `**Утренняя сводка**\n\nЗа вами ${n} ${n === 1 ? 'шаг' : n < 5 ? 'шага' : 'шагов'}:\n${lines.join('\n')}`;
      const msg = await this.anthillRepo.addMessage({ tenantId, sessionId, role: 'assistant', content, trace: { loops: { kind: 'digest', items: items.map((i) => i.id) } } });
      const buttons: NextButton[] = [];
      for (const it of items.slice(0, 4)) {
        const b = (Array.isArray(it.buttons) ? it.buttons : []) as DetectorButton[];
        const first = b.findIndex((x) => x.tool !== 'none');
        if (first >= 0) buttons.push({ kind: 'act', label: `${b[first].label.slice(0, 30)}`, group: it.text.split('\n')[0].slice(0, 60), do: { type: 'loop', id: it.id, index: first } });
        buttons.push({ kind: 'act', label: 'Уже сделано', group: it.text.split('\n')[0].slice(0, 60), do: { type: 'loop_feedback', id: it.id, value: 'useful' } });
      }
      await this.anthillRepo.setMessageButtons(String(msg.id), buttons);
      await this.repo.markDigestSent(items.map((i) => i.id), String(msg.id));
      await this.repo.touchSession(sessionId);
      this.realtime.emitToUsers(tenantId, [user_id], 'anthill.loop', { sessionId, messageId: String(msg.id) });
      await this.delivery.send(tenantId, user_id, { eventKey: 'agent_loop_digest', title: 'Фоновый помощник: утренняя сводка', body: `За вами ${n} ${n === 1 ? 'шаг' : n < 5 ? 'шага' : 'шагов'}`, path: `/chat/anthill/thread/${sessionId}` }).catch(() => undefined);
    }
  }

  /** Вопрос без ответа час, просроченная задача, сутки «на тестировании» (ТЗ п. 5). Только в рабочее время пространства. */
  private async timers(tenantId: string): Promise<void> {
    const tenant = await this.repo.tenant(tenantId);
    const local = this.localNow(Date.now(), tenant.timezone);
    const nowHm = `${String(local.hour).padStart(2, '0')}:${String(local.minute).padStart(2, '0')}`;
    if (tenant.work.weekendDays.includes(local.dow) || nowHm < tenant.work.start || nowHm >= tenant.work.end) return;
    const day = local.date;

    const questions = await this.repo.unansweredQuestions(tenantId, 60, 26);
    for (const q of questions.slice(0, MAX_TIMER_EVENTS)) {
      // #5191 п. 9: личный чат — не детектор, а шаблон адресату без пересказа
      const job = q.chat_kind === 'dm'
        ? this.dmReminder(tenantId, q)
        : this.run({
          tenantId, ref: `q:${q.id}`, type: 'сообщение', text: `[вопрос без ответа больше часа] ${q.body}`, authorId: q.author_id,
          where: { kind: 'chat', id: q.chat_id, title: q.chat_title, chatKind: q.chat_kind }, source: 'timer', firstMessageId: String(Number(q.id) + 1),
        });
      await job.catch((e) => this.log.warn(`вопрос ${q.id}: ${(e as Error).message}`));
    }
    // #5191 п. 8: вопрос или упоминание в комментарии задачи без ответа час
    const asks = await this.repo.unansweredTaskComments(tenantId, 60, 26);
    for (const c of asks.slice(0, MAX_TIMER_EVENTS)) {
      await this.run({
        tenantId, ref: `qc:${c.id}`, type: 'комментарий', text: `[вопрос без ответа больше часа] ${c.body}`, authorId: c.author_id,
        where: { kind: 'task', id: c.task_id, title: c.title, projectId: c.project_id }, source: 'timer',
      }).catch((e) => this.log.warn(`вопрос в задаче ${c.id}: ${(e as Error).message}`));
    }
    const overdue = await this.repo.overdueTasks(tenantId, day);
    for (const t of overdue.slice(0, MAX_TIMER_EVENTS)) {
      await this.run({
        tenantId, ref: `overdue:${t.id}:${day}`, type: 'изменение задачи', authorId: null,
        onceKey: `${t.id}-просрочка/${new Date(t.deadline_at).toISOString().slice(0, 10)}-${t.assignee_id ?? 0}`,
        text: `[срок прошёл] задача #${t.id} «${t.title}», срок был ${new Date(t.deadline_at).toLocaleDateString('ru-RU', { timeZone: tenant.timezone })}, исполнитель ${t.assignee ?? 'не назначен'}, движения нет`,
        where: { kind: 'task', id: t.id, title: t.title, projectId: t.project_id }, source: 'timer',
      }).catch((e) => this.log.warn(`просрочка ${t.id}: ${(e as Error).message}`));
    }
    const stuck = await this.repo.stuckReview(tenantId, day);
    for (const t of stuck.slice(0, MAX_TIMER_EVENTS)) {
      await this.run({
        tenantId, ref: `review:${t.id}:${day}`, type: 'изменение задачи', authorId: null,
        onceKey: `${t.id}-ждёт-приёмки/${new Date(t.submitted_at).toISOString().slice(0, 16)}`,
        text: `[сдано больше суток назад, приёмки нет] задача #${t.id} «${t.title}», сдал ${t.assignee ?? 'исполнитель'} ${new Date(t.submitted_at).toLocaleString('ru-RU', { timeZone: tenant.timezone })}, постановщик не отреагировал`,
        where: { kind: 'task', id: t.id, title: t.title, projectId: t.project_id }, source: 'timer',
      }).catch((e) => this.log.warn(`приёмка ${t.id}: ${(e as Error).message}`));
    }
  }

  /**
   * #5191 п. 9: вопрос в личном чате без ответа час. Переписку детектору не отдаём —
   * адресату (второму участнику чата) уходит готовый шаблон: без пересказа и цитат, без
   * готового ответа, одно напоминание на вопрос, в лимит дня и с тихими часами.
   */
  private async dmReminder(tenantId: string, q: { id: string; chat_id: string; author_id: string; author: string }): Promise<void> {
    const ref = `q:${q.id}`;
    if (await this.repo.processed(tenantId, ref)) return;
    const { mode, single } = await this.modeOf(tenantId);
    if (mode === 'off') return;
    const [members, people, tenant] = await Promise.all([this.repo.chatMembers(tenantId, q.chat_id), this.repo.people(tenantId), this.repo.tenant(tenantId)]);
    const base = {
      tenantId, source: 'timer' as const, eventRef: ref, eventType: 'сообщение', eventWhere: 'личный чат',
      eventText: '[личная переписка — текст в журнал не пишется]', authorId: q.author_id, loop: 'вопрос_без_ответа', mode, ms: 0,
    };
    const to = members.filter((m) => m.id !== String(q.author_id));
    if (to.length !== 1) {
      await this.repo.insertRun({ ...base, action: 'none', whySilent: 'у вопроса нет одного адресата', delivered: 'none', reason: 'not_participant' });
      return;
    }
    const userId = to[0].id;
    const text = dmReminderText(genitive(q.author) || q.author);
    const loopKey = `личный-вопрос/${q.id}`;
    const loop = await this.repo.upsertLoop({ tenantId, key: loopKey, loop: 'вопрос_без_ответа', ownerId: userId });
    const recipients = [{ id: userId, name: to[0].name, why: 'вопрос в личном чате адресован вам' }];
    if (loop.status !== 'open' || loop.messages >= 1) {
      await this.repo.insertRun({ ...base, action: 'send', loopKey, recipients, whySilent: 'по этому вопросу уже напоминали', delivered: 'none', reason: 'duplicate_loop' });
      return;
    }
    const buttons: DetectorButton[] = [
      { label: 'Открыть чат', tool: 'open_link', params: { href: `/chats/${q.chat_id}` }, needs_confirm: false },
      { label: 'Позже', tool: 'none', params: {}, needs_confirm: false },
    ];
    const runId = await this.repo.insertRun({
      ...base, action: 'send', loopKey, recipients, confidence: 1, delivered: 'none',
      output: { action: 'send', loop: 'вопрос_без_ответа', loop_id: loopKey, where: 'личка', text, buttons, template: 'личный чат' },
    });
    const source = { type: 'личный чат', whereKind: 'chat', whereId: q.chat_id, eventRef: ref };
    const why = { why: 'вопрос в личном чате адресован вам', loop: 'вопрос_без_ответа', loopKey, event: ref };
    const msg = { tenantId, runId, loopId: loop.id, userId, whereKind: 'dm' as const, whereId: null, text, source, buttons };
    if (!deliversTo(mode, userId, single)) {
      await this.repo.insertMessage({ ...msg, kind: 'send', why, scheduledAt: null });
      await this.repo.bumpLoop(loop.id, { remindAt: null, text, source, buttons });
      await this.repo.setRunDelivery(runId, 'shadow');
      return;
    }
    const prefs = await this.repo.prefs(tenantId, userId);
    if (!prefs.enabled) { await this.repo.setRunDelivery(runId, 'blocked', null, 'user_off'); return; }
    const person = people.find((p) => p.id === userId);
    const tz = person?.timezone || tenant.timezone;
    const now = Date.now();
    const local = this.localNow(now, tz);
    const plan = deliveryPlan({
      loop: 'вопрос_без_ответа', text, local, quiet: { from: person?.quiet_from ?? null, to: person?.quiet_to ?? null }, work: tenant.work,
      sentToday: await this.repo.sentSince(tenantId, userId, this.startOfLocalDay(now, tz)), dailyLimit: prefs.daily_limit, modelDelayUntil: null, nowMs: now,
    });
    if (plan.when === 'digest') {
      await this.repo.insertMessage({ ...msg, kind: 'digest', why: { ...why, reason: plan.reason }, scheduledAt: null });
      await this.repo.setRunDelivery(runId, 'digest', null, 'limit_day');
    } else if (plan.when === 'delay') {
      await this.repo.insertMessage({ ...msg, kind: 'send', why: { ...why, reason: plan.reason }, scheduledAt: this.delayUntil(local, tz, tenant.work, person, null, now) });
      await this.repo.setRunDelivery(runId, 'queued', null, 'quiet_hours');
    } else {
      const row = await this.repo.insertMessage({ ...msg, kind: 'send', why, scheduledAt: null });
      await this.deliver(row, people);
      await this.repo.setRunDelivery(runId, 'sent');
    }
    await this.repo.bumpLoop(loop.id, { remindAt: null, text, source, buttons });
  }

  // ───────────── кнопки и отзывы ─────────────

  private async ownMessage(tenantId: string, userId: string, id: string): Promise<MessageRow> {
    const m = await this.repo.message(id);
    if (!m || m.tenant_id !== tenantId || String(m.user_id) !== String(userId)) throw AppException.notFound('Сообщение помощника не найдено');
    return m;
  }

  /** Нажатие кнопки под сообщением помощника. */
  async press(tenantId: string, user: { userId: string; role: string }, messageId: string, index: number) {
    const m = await this.ownMessage(tenantId, user.userId, messageId);
    const buttons = (Array.isArray(m.buttons) ? m.buttons : []) as DetectorButton[];
    const b = buttons[index];
    if (!b) throw AppException.validation('Такой кнопки нет');
    await this.repo.setReaction(m.id, 'button');
    if (m.loop_id) await this.repo.closeLoop(m.loop_id, `кнопка: ${b.label}`);
    const src = m.source as { whereKind?: string; whereId?: string; projectId?: string | null } | null;
    const taskId = m.where_kind === 'task' && m.where_id ? m.where_id : src?.whereKind === 'task' ? String(src.whereId) : null;
    switch (b.tool) {
      case 'none':
        return { kind: 'closed' as const, text: 'Хорошо, больше не напомню.' };
      case 'open_link': {
        const href = String(b.params.href ?? b.params.url ?? b.params.path ?? (taskId ? `/tasks/${taskId}` : '/chat/qevobot'));
        return { kind: 'open' as const, href };
      }
      case 'call_engineer':
        return { kind: 'ui' as const, action: 'support' as const };
      case 'send_message': {
        /*
          #5191 п. 7: кнопка не отвечает за человека. Готовый текст модели не подставляем,
          а открываем место ответа — задачу или чат, где возник вопрос, — и человек пишет сам.
        */
        const to = String(b.params.to ?? b.params.where ?? '');
        const tref = to.match(/задач[аеи]?\s*#?\s*(\d+)/i)?.[1] ?? (b.params.taskId ? String(b.params.taskId) : null) ?? taskId;
        if (tref) return { kind: 'open' as const, href: `/tasks/${tref}` };
        if (src?.whereKind === 'chat' && src.whereId) return { kind: 'open' as const, href: `/chats/${src.whereId}` };
        return { kind: 'open' as const, href: '/chats' };
      }
      case 'accept_task':
      case 'return_task': {
        const tid = String(b.params.taskId ?? b.params.task_id ?? taskId ?? '');
        if (!tid) throw AppException.validation('Не понятно, о какой задаче речь');
        return { kind: 'decide' as const, key: `review:${tid}`, action: b.tool === 'accept_task' ? 'accept' : 'return' };
      }
      default: {
        const { tool, params } = this.toolParams(b, m, taskId, src?.projectId ?? null, await this.tzOf(tenantId, user.userId));
        const sessionId = await this.repo.loopSession(tenantId, user.userId);
        const r = await this.anthill.actFromAgent(tenantId, user, sessionId, tool, params, b.needs_confirm);
        this.realtime.emitToUsers(tenantId, [user.userId], 'anthill.loop', { sessionId, messageId: r.messageId });
        return { kind: 'bot' as const, sessionId, messageId: r.messageId, status: r.status, text: r.text, action: r.action };
      }
    }
  }

  private async tzOf(tenantId: string, userId: string): Promise<string> {
    const p = (await this.repo.people(tenantId)).find((x) => x.id === String(userId));
    return p?.timezone || (await this.repo.tenant(tenantId)).timezone;
  }

  /** Параметры кнопки детектора → параметры инструмента бота. Модель пишет вольно, бот ждёт своих полей. */
  private toolParams(b: DetectorButton, m: MessageRow, taskId: string | null, projectId: string | null, tz: string): { tool: string; params: Record<string, unknown> } {
    const p = b.params ?? {};
    const str = (...keys: string[]) => { for (const k of keys) { const v = p[k]; if (typeof v === 'string' && v.trim()) return v.trim(); } return ''; };
    const firstLine = m.text.split('\n')[0];
    const whenIso = (raw: string): string => {
      if (!raw) return '';
      if (/^\d{1,2}:\d{2}$/.test(raw)) {
        const now = Date.now();
        const parts = zonedParts(now, tz);
        const [hh, mm] = raw.split(':').map(Number);
        const [y, mo, d] = parts.date.split('-').map(Number);
        let at = zonedToUtc(y, mo, d, hh, mm, tz);
        if (at <= now) at = zonedToUtc(y, mo, d + 1, hh, mm, tz);
        const z = zonedParts(at, tz);
        return `${z.date}T${String(z.hh).padStart(2, '0')}:${String(z.mm).padStart(2, '0')}`;
      }
      return raw;
    };
    switch (b.tool) {
      case 'create_task': {
        const instruction = str('instruction', 'title', 'text', 'task') || firstLine;
        const who = str('assignee', 'to', 'for');
        const due = str('deadline', 'due', 'when', 'date');
        return { tool: 'create_task', params: { instruction: [instruction, who ? `исполнитель ${who}` : '', due ? `срок ${due}` : ''].filter(Boolean).join(', '), ...(p.projectId || projectId ? { projectId: String(p.projectId ?? projectId) } : {}) } };
      }
      case 'create_event':
        return { tool: 'create_event', params: { title: str('title', 'text', 'topic') || firstLine, start: whenIso(str('start', 'when', 'time', 'datetime', 'at')), end: str('end') || undefined, people: str('people', 'participants', 'with'), location: str('location', 'link') || undefined, tz } };
      case 'create_reminder':
        return { tool: 'create_reminder', params: { text: str('text', 'title', 'about') || firstLine, when: whenIso(str('when', 'time', 'at', 'datetime')), repeat: str('repeat') || undefined } };
      case 'send_message': {
        const to = str('to', 'where', 'chat');
        const text = str('text', 'message', 'body') || firstLine;
        const taskRef = to.match(/задач[аеи]?\s*#?\s*(\d+)/i)?.[1] ?? (p.taskId ? String(p.taskId) : null) ?? (!to && taskId ? taskId : null);
        if (taskRef) return { tool: 'add_comment', params: { taskId: taskRef, text } };
        return { tool: 'send_message', params: { to, text } };
      }
      default:
        return { tool: b.tool, params: p };
    }
  }

  /** «Полезно», «Больше не предлагать», «Почему мне?» (ТЗ п. 14, 20). */
  async feedback(tenantId: string, userId: string, messageId: string, value: 'useful' | 'mute' | 'why') {
    const m = await this.ownMessage(tenantId, userId, messageId);
    const why = (m.why ?? {}) as { why?: string; loop?: string | null; loopKey?: string; reason?: string };
    if (value === 'why') {
      await this.repo.setReaction(m.id, 'why');
      const loop = m.loop_id ? await this.repo.loopById(m.loop_id) : null;
      const kind = loop?.loop ? this.loopTitle(loop.loop).toLowerCase() : 'дело без следующего шага';
      return { text: `${why.why || 'Вы участник этого разговора, и шаг за вами.'} Тип: ${kind}.${why.reason ? ` Доставлено так: ${why.reason}.` : ''}` };
    }
    await this.repo.setReaction(m.id, value);
    if (m.loop_id) await this.repo.closeLoop(m.loop_id, value === 'mute' ? 'больше не предлагать' : 'полезно', value === 'mute' ? 'muted' : 'closed');
    if (value === 'mute') {
      const loop = m.loop_id ? await this.repo.loopById(m.loop_id) : null;
      const topic = loop?.loop_key ?? why.loopKey ?? m.text.split('\n')[0].slice(0, 80);
      const prefs = await this.repo.prefs(tenantId, userId);
      if (!prefs.muted.some((x) => x.topic === topic)) prefs.muted.push({ loop: loop?.loop ?? why.loop ?? null, topic, at: new Date().toISOString() });
      await this.repo.savePrefs(tenantId, userId, { muted: prefs.muted });
      return { text: 'Больше не буду предлагать по этой теме. Вернуть можно в настройках профиля.' };
    }
    return { text: 'Спасибо, учту.' };
  }

  // ───────────── настройки человека (ТЗ п. 22) ─────────────

  async prefs(tenantId: string, userId: string) {
    const p = await this.repo.prefs(tenantId, userId);
    const { mode } = await this.modeOf(tenantId);
    return { enabled: p.enabled, dailyLimit: p.daily_limit, digestEnabled: p.digest_enabled, digestTime: p.digest_time, muted: p.muted, active: mode !== 'off' };
  }

  async savePrefs(tenantId: string, userId: string, dto: { enabled?: boolean; dailyLimit?: number; digestEnabled?: boolean; digestTime?: string | null }) {
    const patch: Record<string, unknown> = {};
    if (dto.enabled !== undefined) patch.enabled = !!dto.enabled;
    if (dto.dailyLimit !== undefined) patch.daily_limit = Math.max(1, Math.min(20, Math.round(Number(dto.dailyLimit) || 5)));
    if (dto.digestEnabled !== undefined) patch.digest_enabled = !!dto.digestEnabled;
    if (dto.digestTime !== undefined) {
      if (dto.digestTime && !/^\d{2}:\d{2}$/.test(dto.digestTime)) throw AppException.validation('Время сводки — в формате ЧЧ:ММ');
      patch.digest_time = dto.digestTime || null;
    }
    await this.repo.savePrefs(tenantId, userId, patch);
    return this.prefs(tenantId, userId);
  }

  async unmute(tenantId: string, userId: string, topic: string) {
    const p = await this.repo.prefs(tenantId, userId);
    await this.repo.savePrefs(tenantId, userId, { muted: p.muted.filter((m) => m.topic !== topic) });
    return this.prefs(tenantId, userId);
  }

  // ───────────── консоль (ТЗ п. 4, 21) ─────────────

  /** Прогон детектора на событии из консоли: ничего не отправляет, пишет в журнал как sandbox. */
  async sandboxRun(tenantId: string, input: Record<string, unknown>, overrides: Record<string, string> | null) {
    if (!input || typeof input !== 'object' || !input.event) throw AppException.validation('Нужен JSON с полем event');
    const prompt = await this.prompts.get(tenantId, 'agent.loops', undefined, overrides);
    const full = {
      event: input.event, context: input.context ?? {}, history: input.history ?? {}, now: input.now ?? new Date().toISOString(),
      work_hours: input.work_hours ?? { start: '10:00', end: '19:00', weekend_days: [0, 6] },
    };
    const userJson = JSON.stringify(full);
    const t0 = Date.now();
    let r: Awaited<ReturnType<AiService['generateWithModel']>>;
    try {
      r = await this.ai.generateWithModel(tenantId, prompt.text, userJson, FEATURE, { maxTokens: 1200, timeoutMs: 90_000, promptVersionId: prompt.versionId });
    } catch (e) {
      // #5191 п. 1: сбой модели — понятной ошибкой с размером запроса, а не 500
      const tokens = estimateTokens(prompt.text + userJson);
      throw AppException.validation(`Модель не ответила: ${(e as Error).message}. Запрос ≈${tokens.toLocaleString('ru-RU')} токенов (промпт ≈${estimateTokens(prompt.text).toLocaleString('ru-RU')}).`);
    }
    const ms = Date.now() - t0;
    const parsed = parseDetectorOutput(r.text);
    const checks: string[] = [...parsed.errors];
    const reasons: string[] = parsed.ok ? [] : ['rejected_by_check:schema'];
    /** что код поправит сам, не считая ошибкой модели */
    const notes: string[] = [];
    if (parsed.multiple) { notes.push('модель вернула несколько ответов — взят первый'); reasons.push('multiple'); }
    const out = parsed.value;
    if (out && (out.action === 'send' || out.action === 'remind' || out.action === 'ask_owner')) {
      const hay = [JSON.stringify(full.event), JSON.stringify(full.context)];
      if (out.source?.quote && !quoteFound(out.source.quote, hay)) { checks.push('цитата не найдена в event/context'); reasons.push('rejected_by_check:quote'); }
      const forced = enforceButtons(out.buttons);
      forced.forEach((b, i) => { if (b.needs_confirm && !out.buttons[i].needs_confirm) { checks.push(`кнопка «${b.label}»: код требует «Да»`); reasons.push('no_yes_button'); } });
      // #5191 п. 6: заглушка вместо человека — код отправит автору «Кому поручить?»
      const stubs = out.action === 'ask_owner' ? [] : out.recipients.filter((x) => isStubRecipient(x.name));
      if (stubs.length) { checks.push(`получатель-заглушка ${stubs.map((x) => `«${x.name}»`).join(', ')} → код заменит на ask_owner автору`); reasons.push('bad_recipient'); }
      // #5191 п. 16: общий чат код не использует
      if (parseWhere(out.where).kind === 'chat') notes.push('where — групповой чат: код отправит в личку получателю');
    }
    const tokensIn = estimateTokens(prompt.text + userJson);
    const tokensOut = estimateTokens(r.text);
    await this.repo.insertRun({
      tenantId, source: 'sandbox', eventRef: `sb:${Date.now()}`, eventType: String((full.event as { type?: string }).type ?? ''), eventWhere: String((full.event as { where?: string }).where ?? ''),
      eventText: String((full.event as { text?: string }).text ?? ''), input: full, outputRaw: r.text, output: out, action: out?.action ?? null, loop: out?.loop ?? null,
      loopKey: out?.loop_id ?? null, confidence: out?.confidence ?? null, whySilent: out?.why_silent ?? null, recipients: out?.recipients ?? null,
      delivered: 'none', error: checks.length ? checks.join('; ') : null, mode: 'sandbox', ms, model: r.model, promptVersion: prompt.version ?? null, tokensIn, tokensOut,
      reason: reasons[0] ?? null,
    });
    return {
      raw: r.text, parsed: out, ok: parsed.ok && !checks.length, checks, reasons, notes, ms, model: r.model, degraded: r.degraded, promptVersion: prompt.version ?? null,
      tokens: { in: tokensIn, out: tokensOut },
    };
  }

  journal(tenantId: string, f: { limit?: number; action?: string | null; userId?: string | null; source?: string | null; from?: string | null; to?: string | null }) {
    const d = (s: string | null | undefined) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s) : null);
    return this.repo.journal(tenantId, { limit: f.limit ?? 50, action: f.action || null, userId: f.userId || null, source: f.source || null, from: d(f.from), to: d(f.to) });
  }

  /** Открытые петли и доставленные сообщения — для вкладки консоли. */
  stats(tenantId: string, days = 7) {
    return this.repo.stats(tenantId, days);
  }

  /** Для теста: закрыть петлю руками из консоли. */
  async closeLoop(tenantId: string, loop: LoopRow | string, reason: string): Promise<void> {
    const l = typeof loop === 'string' ? await this.repo.loopById(loop) : loop;
    if (!l || l.tenant_id !== tenantId) throw AppException.notFound('Петля не найдена');
    await this.repo.closeLoop(l.id, reason);
  }
}
