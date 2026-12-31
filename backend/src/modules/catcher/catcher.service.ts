import { Optional, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { PromptsService } from '../prompts/prompts.service';
import { AiService } from '../ai/ai.service';
import { ChatMessageChanged, ChatText, onChatMessageChanged, onChatText, onVoiceTranscript } from '../chats/chat-hooks';
import { ChatsRepository, ChatRow } from '../chats/chats.repository';
import { NlService } from '../nl/nl.service';
import { RealtimeService } from '../realtime/realtime.service';
import { WorkCalendar } from './catcher-dates';
import { Person } from './catcher-names';
import { Agreement, agreementFrom, detectAgreements, isAck } from './catcher-rules';
import { DEFAULT_WORDS, parseWords, WIDE_RULE, wordPhrases } from './catcher-words';
import { AiHelpPrefs, AiHelpSpace, prefsOf, qevoInbox, spaceOf } from './ai-help';
import { StickersService } from '../stickers/stickers.service';

/** Сколько ждём модель, причёсывающую название: плашка — не позже 3 секунд (Б1). */
const MODEL_BUDGET_MS = 3000;
/** #5760: фраза отобрана только по словам — без ответа ИИ окна не будет, поэтому ждём дольше. */
const WIDE_BUDGET_MS = 10_000;
/** «Не то» в 30 % случаев и чаще за неделю — порог поднимается сам (А5). */
const DISMISS_SHARE = 0.3;
const DISMISS_MIN = 5;
/** Похожая задача — за 14 дней (Б4). */
const SIMILAR_DAYS = 14;
const REASONS = new Set(['not_agreement', 'wrong_person', 'wrong_due', 'has_task', 'skip']);
export const CATCHER_FEATURE = 'catcher';

/** #5304: текст по умолчанию; рабочий — ключ catcher.refine в PromptOps (правят в обучении агента). */
export const REFINE_SYSTEM = [
  'Ты проверяешь договорённость из рабочего чата и называешь задачу.',
  'Вход: фраза, всё сообщение, где она стоит (message), и до трёх сообщений перед ним (before). Ответ строго JSON: {"ok":true|false,"title":"..."}.',
  'ok=false — если это шутка, вопрос без поручения, прошлое или неуверенное «может быть».',
  'title — глагол и объект, до 60 знаков, без вежливости, имён и срока; объект бери из переписки, если во фразе он неполный',
  '(«Вась, скинь макет к пятнице» после разговора про лендинг акции → «Скинуть макет лендинга акции»). Ничего не выдумывай.',
  // #5248 (14.12): «Срочно сегодня сделай это» в конце голосового — «это» из того же сообщения, а не из старой переписки
  'Название — на языке фразы (английская фраза — английское название).',
  '«это», «то», «его» сначала ищи в самом сообщении (message): чаще всего оно описано там же, до фразы. Переписку (before) бери, только если в сообщении объекта нет.',
].join('\n');

interface FactRow {
  id: string; chat_id: string; message_id: string; seq: number; title: string; quote: string;
  author_id: string | null; assignee_id: string | null; candidates: string[]; due_at: Date | null; due_label: string | null;
  uncertain: boolean; project_id: string | null; project_guess: boolean; mode: string; similar_task_id: string | null;
  status: string; task_id: string | null; dismiss_reason: string | null; created_at: Date;
  watchers?: string[];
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
    private readonly stickers: StickersService,
    private readonly prompts: PromptsService,
    @Optional() private readonly botTexts?: BotTextsService,
  ) {}

  onModuleInit(): void {
    if (process.env.CATCHER_ENABLED === '0') return;
    onChatText((m) => this.onText(m));
    onChatMessageChanged((m) => this.onChanged(m));
    // этап 3: голосовые — по расшифровке, и расшифрованные позже по кнопке «Текст»
    onVoiceTranscript(async (v) => {
      const chat = await this.chats.get(v.tenantId, v.chatId);
      await this.onText({ tenantId: v.tenantId, chatId: v.chatId, chatKind: chat?.kind ?? '', chatTitle: chat?.title ?? null, messageId: v.messageId, authorId: v.authorId, text: v.text });
    });
  }

  // ───────────── разбор нового сообщения ─────────────

  /**
   * Текстовые чаты; клиентские — только если пространство включило (А4), каналы-объявления
   * и чат с собой — нет. Чаты и проекты из исключений ИИ не читает вовсе.
   */
  private eligible(chat: ChatRow | null, space: AiHelpSpace): chat is ChatRow {
    if (!chat || space.allOff || ['channel', 'self', 'support'].includes(chat.kind)) return false;
    if ((chat.is_external || chat.client_id || chat.kind === 'external') && !space.clientChats) return false;
    if (space.excludedChats.includes(String(chat.id))) return false;
    const pid = chat.project_id ?? chat.linked_project_id ?? null;
    return !(pid && space.excludedProjects.includes(String(pid)));
  }
  private isClientChat(chat: ChatRow): boolean { return !!(chat.is_external || chat.client_id || chat.kind === 'external'); }

  /**
   * Пилот (раздел «Как проверяем качество»): команда QEVO и 3–5 дружественных команд, 2 недели —
   * только пространства из CATCHER_TENANTS (по умолчанию QEVO TEAM и тестовое), «*» — все.
   */
  private pilot(tenantId: string): boolean {
    const list = (process.env.CATCHER_TENANTS ?? '2,148').split(',').map((x) => x.trim()).filter(Boolean);
    return list.includes('*') || list.includes(String(tenantId));
  }

  /**
   * #5316: сроки — по поясу ИЗ ПРОФИЛЯ, как обещано в «Настройки → ИИ-помощь»: так плашка,
   * задача и уведомления совпадают у всех участников. Пояс устройства — только если в профиле пусто.
   * (Раньше, #5244: пояс устройства автора (X-Client-Tz последнего сообщения). В профиле часто стоит
   * «Москва» по умолчанию, а человек живёт в другом поясе: «утром» считали по Москве, а плашка
   * показывала время по часам компьютера (10:00 МСК → 13:00 у человека на МСК+3). Голосовые и
   * правки приходят без пояса — для них берём запомненный.)
   */
  private readonly deviceTz = new Map<string, string>();
  private tzOf(tenantId: string, userId: string, device: string | null | undefined, profile: string | null | undefined): string {
    const key = `${tenantId}:${userId}`;
    if (device) { this.deviceTz.set(key, device); if (this.deviceTz.size > 5000) this.deviceTz.delete(this.deviceTz.keys().next().value as string); }
    return profile || device || this.deviceTz.get(key) || 'Europe/Moscow';
  }

  private async onText(m: ChatText): Promise<void> {
    if (!this.pilot(m.tenantId)) return;
    // #5309, п. 5: выключатель из «Обучения агента» (песочница — у пространства платформы)
    if (this.botTexts && !(await this.botTexts.setting('catcher.enabled', m.tenantId, true))) return;
    const chat = await this.chats.get(m.tenantId, m.chatId);
    if (!this.eligible(chat, await spaceOf(this.db, m.tenantId))) return;
    const author = await this.db.one<{ role: string; tz: string | null }>(
      `SELECT r.code AS role, u.timezone AS tz FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id=$1 AND u.id=$2`, [m.tenantId, m.authorId]);
    if (!author) return;
    // клиент пишет в клиентском чате: его обещание — напоминание команде, плашек он не видит (А4)
    if (author.role === 'client') {
      if (this.isClientChat(chat)) await this.detect(m.tenantId, chat, m.messageId, m.authorId, m.text, this.tzOf(m.tenantId, m.authorId, m.authorTz, author.tz), true);
      return;
    }
    if (isAck(m.text)) { await this.noticeAck(m); return; }
    await this.detect(m.tenantId, chat, m.messageId, m.authorId, m.text, this.tzOf(m.tenantId, m.authorId, m.authorTz, author.tz));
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
    if (!this.eligible(chat, await spaceOf(this.db, m.tenantId))) return;
    const profile = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [m.tenantId, m.authorId]))?.tz;
    await this.detect(m.tenantId, chat, m.messageId, m.authorId, m.text, this.tzOf(m.tenantId, m.authorId, null, profile));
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

  /**
   * Строже для человека: выключил Ловца, «реже в этом чате» или много «Это не договорённость» за неделю (А5).
   * #5760: «Пропустить» и простое закрытие — не ошибка Ловца: пять таких закрытий за неделю молча
   * отключали окна на всё, что без срока. И даже при частых ошибках окно не пропадает, а ждёт
   * подтверждения ИИ (`careful`).
   */
  private async mood(tenantId: string, userId: string, chatId: string): Promise<'off' | 'strict' | 'careful' | 'normal'> {
    const p = await prefsOf(this.db, tenantId, userId);
    if (!p.catcherOn) return 'off';
    // «Как часто предлагать»: реже — только с исполнителем и сроком; чаще — порог сам не поднимается
    if (p.frequency === 'rare' || p.rareChats.includes(String(chatId))) return 'strict';
    if (p.frequency === 'often') return 'normal';
    const w = await this.db.one<{ yes: number; no: number }>(
      `SELECT count(*) FILTER (WHERE status='accepted')::int AS yes, count(*) FILTER (WHERE status='dismissed' AND dismiss_reason='not_agreement')::int AS no
         FROM ai_facts WHERE tenant_id=$1 AND author_id=$2 AND decided_at > now() - interval '7 days'`, [tenantId, userId]);
    const total = (w?.yes ?? 0) + (w?.no ?? 0);
    return total >= DISMISS_MIN && (w?.no ?? 0) / total >= DISMISS_SHARE ? 'careful' : 'normal';
  }

  private async detect(tenantId: string, chat: ChatRow, messageId: string, authorId: string, text: string, tz: string, fromClient = false): Promise<void> {
    const mood = fromClient ? 'normal' : await this.mood(tenantId, authorId, chat.id);
    if (mood === 'off') return;
    const prefs = fromClient ? null : await prefsOf(this.db, tenantId, authorId);
    // уже задача из этого сообщения — плашка не нужна (Б4)
    // #5760: пересланное — чужие слова; закрытое окно по тому же сообщению (правка, расшифровка) не возвращается
    const linked = await this.db.one<{ task_id: string | null; forwarded: boolean; closed: boolean }>(
      `SELECT task_id::text, (forwarded_from_id IS NOT NULL OR forwarded_author IS NOT NULL) AS forwarded,
              EXISTS (SELECT 1 FROM ai_facts f WHERE f.tenant_id=$1 AND f.message_id=$2 AND f.status IN ('open','accepting','accepted','dismissed')) AS closed
         FROM chat_messages WHERE tenant_id=$1 AND id=$2`, [tenantId, messageId]);
    if (linked?.task_id || linked?.forwarded || linked?.closed) return;
    const members = await this.members(tenantId, chat);
    const cal = await this.calendar(tenantId);
    if (prefs?.workEnd) cal.workEnd = prefs.workEnd; // А4: конец рабочего дня человека
    const ctx = { authorId, members, dm: chat.kind === 'dm', now: new Date(), tz, cal, strict: mood === 'strict' };
    let found = detectAgreements(text, ctx).filter((a) => !fromClient || a.self);
    // #5760: правила не увидели — отбираем с запасом по словам, решает ИИ. «Реже» и клиенту — без этого
    const wide = !found.length && !fromClient && mood !== 'strict';
    if (wide) {
      const words = parseWords(this.botTexts ? await this.botTexts.setting('catcher.words', tenantId, DEFAULT_WORDS) : DEFAULT_WORDS);
      found = wordPhrases(text, words).map((phrase) => agreementFrom(phrase, text, ctx));
    }
    if (!found.length) return;
    const refined = await this.refine(tenantId, chat.id, messageId, text, found, wide || mood === 'careful');
    // пока ИИ думал, сообщение могли удалить или сделать из него задачу
    if (wide) {
      const now = await this.db.one<{ ok: boolean }>(`SELECT (deleted_at IS NULL AND task_id IS NULL) AS ok FROM chat_messages WHERE tenant_id=$1 AND id=$2`, [tenantId, messageId]);
      if (!now?.ok) return;
    }
    const project = await this.projectFor(tenantId, chat, authorId);
    const roles = new Map(members.map((p) => [p.id, p.role]));
    for (const [seq, a] of refined.entries()) {
      // исполнитель — клиент: задачу ему не ставим, предлагаем автору напоминание (Б3);
      // обещание себе без другого исполнителя — «Себе»: стикер или задача (Б7)
      const mode = fromClient || (a.assigneeId && roles.get(a.assigneeId) === 'client') ? 'remind' : a.self ? 'self' : 'task';
      if (mode === 'self' && prefs && !prefs.selfOn) continue;
      // клиент обещал сам: напоминание видят сотрудники клиентского чата (клиент — никогда)
      const watchers = fromClient ? members.filter((p) => p.role !== 'client').map((p) => p.id).slice(0, 20) : [];
      const similar = mode === 'task' ? await this.similarTask(tenantId, project?.id ?? null, a.assigneeId, a.title) : null;
      const row = await this.db.one<{ id: string }>(
        `INSERT INTO ai_facts (tenant_id, kind, feature, title, quote, author_id, assignee_id, candidates, due_at, due_label, uncertain,
                               project_id, project_guess, mode, source_kind, chat_id, message_id, seq, similar_task_id, watchers)
         VALUES ($1,'agreement','catcher',$2,$3,$4,$5,$6::bigint[],$7,$8,$9,$10,$11,$12,'message',$13,$14,$15,$16,$17::bigint[]) RETURNING id::text`,
        [tenantId, a.title, a.quote, authorId, fromClient ? authorId : a.assigneeId, a.candidates, a.due?.at ?? null, a.due?.phrase ?? null, a.uncertain,
          project?.id ?? null, project?.guess ?? false, mode, chat.id, messageId, seq, similar?.id ?? null, watchers]);
      if (!row) continue;
      const fact = await this.fact(tenantId, row.id);
      if (fact) this.emit(tenantId, this.viewersOf(fact), 'catcher.card', { chatId: chat.id, messageId });
    }
  }

  /**
   * Модель причёсывает название и отсеивает лишнее; не успела — правила как есть.
   * `must` (#5760): отобрано только по словам — окно лишь при явном «да» от ИИ.
   */
  private async refine(tenantId: string, chatId: string, messageId: string, text: string, found: Agreement[], must = false): Promise<Agreement[]> {
    if (!(await this.ai.hasModel(tenantId).catch(() => false))) return must ? [] : found;
    const prev = await this.db.many<{ body: string }>(
      `SELECT body FROM chat_messages WHERE tenant_id=$1 AND chat_id=$2 AND id < $3 AND deleted_at IS NULL AND body <> '' ORDER BY id DESC LIMIT 3`,
      [tenantId, chatId, messageId]).catch(() => []);
    const ctx = prev.reverse().map((r) => r.body.slice(0, 300)).join('\n');
    const system = `${(await this.prompts.resolve(tenantId, 'catcher.refine', {}).catch(() => null))?.body ?? REFINE_SYSTEM}\n${WIDE_RULE}`;
    const budget = must ? WIDE_BUDGET_MS : MODEL_BUDGET_MS;
    const out: Agreement[] = [];
    for (const a of found) {
      try {
        const raw = await Promise.race([
          this.ai.generate(tenantId, system, JSON.stringify({ phrase: a.quote, message: text.slice(0, 3000), before: ctx }), CATCHER_FEATURE, { fast: true, maxTokens: 300, timeoutMs: budget }),
          new Promise<string>((_, rej) => setTimeout(() => rej(new Error('timeout')), budget)),
        ]);
        const j = JSON.parse(String(raw).replace(/^[^{]*/, '').replace(/[^}]*$/, '')) as { ok?: boolean; title?: string };
        if (j.ok === false || (must && j.ok !== true)) continue;
        const t = String(j.title ?? '').trim().replace(/[.«»"]+$/g, '');
        out.push(t.length >= 3 && t.length <= 70 ? { ...a, title: t.slice(0, 60) } : a);
      } catch (e) {
        if (must) this.log.warn(`сообщение ${messageId}: ИИ не ответил — ${(e as Error).message}`);
        else out.push(a);
      }
    }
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

  private viewersOf(f: { author_id: string | null; assignee_id: string | null; candidates?: string[] | null; watchers?: string[] | null }): string[] {
    return [...new Set([f.author_id, f.assignee_id, ...(f.candidates ?? []), ...(f.watchers ?? [])].filter(Boolean).map(String))];
  }
  private emit(tenantId: string, to: string[], event: string, payload: Record<string, unknown>) {
    if (to.length) this.realtime.emitToUsers(tenantId, to, event, payload);
  }

  private fact(tenantId: string, id: string) {
    return this.db.one<FactRow>(
      `SELECT id::text, chat_id::text, message_id::text, seq, title, quote, author_id::text, assignee_id::text, candidates::text[],
              due_at, due_label, uncertain, project_id::text, project_guess, mode, similar_task_id::text, status, task_id::text, dismiss_reason, created_at, watchers::text[]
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
              due_at, due_label, uncertain, project_id::text, project_guess, mode, similar_task_id::text, status, task_id::text, dismiss_reason, created_at, watchers::text[]
         FROM ai_facts
        WHERE tenant_id=$1 AND chat_id=$2 AND status IN ('open','dismissed') AND created_at > now() - interval '14 days'
          AND (author_id=$3 OR assignee_id=$3 OR $3 = ANY(candidates) OR $3 = ANY(watchers))
        ORDER BY message_id, seq`, [tenantId, chatId, viewer.userId]);
    // enabled: Ловец работает в этом пространстве — старую строку «Похоже на поручение…» (#4902) не показываем,
    // вместо неё полная плашка по ТЗ Б1 (#5316)
    return { items: await this.views(tenantId, rows.filter((r) => r.dismiss_reason !== 'model'), viewer), enabled: this.pilot(tenantId) };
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
    // #5316: время в плашке — по поясу профиля смотрящего, а не по часам устройства
    const tz = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, viewer.userId]).catch(() => null))?.tz ?? null;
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
        dueAt: r.due_at, dueLabel: r.due_label, tz,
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

  // ───────────── этап 2 ─────────────

  /**
   * Б7: «Стикер на …» — обещание себе в «Стикеры» на нужный день и время, с подписью
   * «из чата» и ссылкой на сообщение. Плашку «Себе» видит только автор.
   */
  async sticker(tenantId: string, id: string, viewer: Viewer) {
    const f = await this.mine(tenantId, id, viewer);
    if (f.status !== 'open') throw AppException.conflict('Предложение уже разобрано');
    if (String(f.author_id) !== String(viewer.userId)) throw AppException.forbidden('Стикер ставит себе автор обещания');
    const tz = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, viewer.userId]))?.tz ?? 'Europe/Moscow';
    // #5496 п. 3: срок уже прошёл — стикер на сегодня, а не на вчера
    const parts = f.due_at && new Date(f.due_at).getTime() > Date.now() ? new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(f.due_at)).split(' ') : null;
    const st = await this.stickers.create(tenantId, String(viewer.userId), {
      text: `${f.title} (из чата)`, date: parts?.[0] ?? null, time: parts?.[1] ?? null,
      source: 'chat', sourceRef: { chatId: f.chat_id, messageId: f.message_id, factId: f.id }, fallbackDate: 'today',
    });
    const stickerId = String((st as { id?: string | number }).id ?? '');
    await this.db.query(`UPDATE ai_facts SET status='accepted', sticker_id=$3, decided_by=$4, decided_at=now() WHERE tenant_id=$1 AND id=$2`,
      [tenantId, id, stickerId || null, viewer.userId]);
    this.emit(tenantId, this.viewersOf(f), 'catcher.gone', { id, chatId: f.chat_id, messageId: f.message_id });
    return { stickerId };
  }

  /** А3: вкладка «От QEVO» — до 5 новых карточек в день, неразобранные через 3 дня — в архив. */
  async inbox(tenantId: string, viewer: Viewer) {
    if (viewer.role === 'client') return { items: [], archive: [] };
    const { active, archive } = await qevoInbox(this.db, tenantId, String(viewer.userId));
    const build = async (refs: typeof active) => {
      const factIds = refs.filter((r) => r.kind === 'fact').map((r) => r.id);
      const draftIds = refs.filter((r) => r.kind === 'mdraft').map((r) => r.id);
      const facts = factIds.length ? await this.db.many<FactRow>(
        `SELECT id::text, chat_id::text, message_id::text, seq, title, quote, author_id::text, assignee_id::text, candidates::text[],
                due_at, due_label, uncertain, project_id::text, project_guess, mode, similar_task_id::text, status, task_id::text, dismiss_reason, created_at, watchers::text[]
           FROM ai_facts WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, factIds]) : [];
      // источник должен открываться: чат, где человека больше нет, во вкладку не попадает (А1)
      const visible: FactRow[] = [];
      for (const f of facts) if (await this.canOpen(tenantId, f.chat_id, viewer)) visible.push(f);
      const views = await this.views(tenantId, visible, viewer);
      const drafts = draftIds.length ? await this.db.many<{ id: string; title: string; quote: string | null; deadline_at: Date | null; source_sec: number | null;
        meeting_id: string; meeting_title: string | null; happened_at: Date | null; assignee_name: string | null; assignee_hint: string | null; project_id: string | null; created_at: Date }>(
        `SELECT d.id::text, d.title, d.quote, d.deadline_at, d.source_sec, d.meeting_id::text, m.title AS meeting_title,
                m.happened_at, u.full_name AS assignee_name, d.assignee_hint, d.project_id::text, d.created_at
           FROM meeting_task_drafts d JOIN meetings m ON m.id=d.meeting_id LEFT JOIN users u ON u.id=d.assignee_id
          WHERE d.tenant_id=$1 AND d.id = ANY($2::bigint[])`, [tenantId, draftIds]) : [];
      return refs.map((r) => {
        if (r.kind === 'fact') {
          const v = views.find((x) => x.id === r.id);
          return v ? { type: 'fact' as const, shownAt: r.shownAt, sourceAt: visible.find((x) => x.id === r.id)?.created_at ?? null, card: v } : null;
        }
        const d = drafts.find((x) => x.id === r.id);
        return d ? { type: 'meeting' as const, shownAt: r.shownAt, sourceAt: d.happened_at ?? d.created_at, card: {
          id: d.id, title: d.title, quote: d.quote, dueAt: d.deadline_at, sec: d.source_sec, meetingId: d.meeting_id, meetingTitle: d.meeting_title,
          assignee: d.assignee_name ?? d.assignee_hint, projectId: d.project_id,
        } } : null;
      }).filter(Boolean);
    };
    return { items: await build(active), archive: await build(archive) };
  }

  /** Б6: протокол созвона открыли — его договорённости не уходят организатору во «От QEVO». */
  async meetingOpened(tenantId: string, meetingId: string, viewer: Viewer) {
    if (viewer.role === 'client') return { ok: true };
    await this.db.query(`UPDATE meetings SET protocol_opened_at=now() WHERE tenant_id=$1 AND id=$2 AND protocol_opened_at IS NULL`, [tenantId, meetingId]);
    return { ok: true };
  }

  /**
   * Б6: договорённость клиента на созвоне («Андрей пришлёт доступы») — не задача клиенту,
   * а напоминание организатору: стикер на срок со ссылкой на протокол.
   */
  async remindMeetingDraft(tenantId: string, draftId: string, viewer: Viewer) {
    if (viewer.role === 'client') throw AppException.forbidden('Недоступно');
    const d = await this.db.one<{ id: string; title: string; deadline_at: Date | null; meeting_id: string; organizer: string | null; status: string; source_sec: number | null }>(
      `SELECT d.id::text, d.title, d.deadline_at, d.meeting_id::text, m.created_by::text AS organizer, d.status, d.source_sec
         FROM meeting_task_drafts d JOIN meetings m ON m.id=d.meeting_id WHERE d.tenant_id=$1 AND d.id=$2`, [tenantId, draftId]);
    if (!d) throw AppException.notFound('Договорённость не найдена');
    if (d.status !== 'pending' && d.status !== 'failed') throw AppException.conflict('Договорённость уже разобрана');
    const who = d.organizer ?? String(viewer.userId);
    const tz = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, who]))?.tz ?? 'Europe/Moscow';
    const parts = d.deadline_at ? new Intl.DateTimeFormat('sv-SE', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(d.deadline_at)).split(' ') : null;
    await this.stickers.create(tenantId, who, {
      text: `Проверить: ${d.title} (обещал клиент на созвоне)`, date: parts?.[0] ?? null, time: parts?.[1] ?? null,
      source: 'meeting', sourceRef: { meetingId: d.meeting_id, sec: d.source_sec ?? null }, fallbackDate: 'today',
    });
    await this.db.query(`UPDATE meeting_task_drafts SET status='rejected' WHERE tenant_id=$1 AND id=$2`, [tenantId, draftId]);
    return { ok: true, to: who };
  }

  /** А4, «Мои настройки». */
  async settings(tenantId: string, viewer: Viewer) {
    const p = await prefsOf(this.db, tenantId, String(viewer.userId));
    const tz = (await this.db.one<{ tz: string | null }>(`SELECT timezone AS tz FROM users WHERE tenant_id=$1 AND id=$2`, [tenantId, viewer.userId]))?.tz ?? 'Europe/Moscow';
    const space = await spaceOf(this.db, tenantId);
    return { ...p, timezone: tz, spaceOff: space.allOff };
  }

  async saveSettings(tenantId: string, viewer: Viewer, patch: Partial<Pick<AiHelpPrefs, 'catcherOn' | 'meetingOn' | 'selfOn' | 'frequency' | 'workEnd'>>) {
    const cur = await prefsOf(this.db, tenantId, String(viewer.userId));
    const n = { ...cur, ...patch };
    if (n.workEnd && !/^([01]\d|2[0-3]):[0-5]\d$/.test(n.workEnd)) throw AppException.validation('Конец рабочего дня — в виде ЧЧ:ММ, например 18:00');
    await this.db.query(
      `INSERT INTO ai_help_prefs (tenant_id, user_id, catcher_on, meeting_on, self_on, frequency, work_end) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET catcher_on=$3, meeting_on=$4, self_on=$5, frequency=$6, work_end=$7, updated_at=now()`,
      [tenantId, viewer.userId, n.catcherOn, n.meetingOn, n.selfOn, n.frequency, n.workEnd || null]);
    return this.settings(tenantId, viewer);
  }

  private boss(viewer: Viewer) {
    if (viewer.role !== 'owner' && viewer.role !== 'manager') throw AppException.forbidden('Настройки пространства меняют владелец и руководители');
  }

  /** А4, «Пространство»: видят только владелец и руководители. */
  async space(tenantId: string, viewer: Viewer) {
    this.boss(viewer);
    const s = await spaceOf(this.db, tenantId);
    const names = async (table: 'chats' | 'projects', ids: string[]) => (ids.length
      ? this.db.many<{ id: string; name: string }>(`SELECT id::text, ${table === 'chats' ? "coalesce(title, 'Чат')" : 'name'} AS name FROM ${table} WHERE tenant_id=$1 AND id = ANY($2::bigint[])`, [tenantId, ids])
      : []);
    return { ...s, chats: await names('chats', s.excludedChats), projects: await names('projects', s.excludedProjects), quality: await this.quality(tenantId) };
  }

  async saveSpace(tenantId: string, viewer: Viewer, patch: Partial<{ allOff: boolean; clientChats: boolean; excludedChats: string[]; excludedProjects: string[] }>) {
    this.boss(viewer);
    const n = { ...(await spaceOf(this.db, tenantId)), ...patch };
    const ids = (a: string[]) => [...new Set(a.map(String).filter((x) => /^\d{1,18}$/.test(x)))].slice(0, 200);
    await this.db.query(
      `INSERT INTO ai_help_space (tenant_id, all_off, client_chats, excluded_chats, excluded_projects, updated_by) VALUES ($1,$2,$3,$4::bigint[],$5::bigint[],$6)
       ON CONFLICT (tenant_id) DO UPDATE SET all_off=$2, client_chats=$3, excluded_chats=$4::bigint[], excluded_projects=$5::bigint[], updated_by=$6, updated_at=now()`,
      [tenantId, n.allOff, n.clientChats, ids(n.excludedChats), ids(n.excludedProjects), viewer.userId]);
    return this.space(tenantId, viewer);
  }

  /** Качество за 30 дней — по пространству и функции, без разбивки по людям (А4, А5). */
  private async quality(tenantId: string) {
    const chat = await this.db.one<{ yes: number; no: number; open: number }>(
      `SELECT count(*) FILTER (WHERE status='accepted')::int AS yes,
              count(*) FILTER (WHERE status='dismissed' AND dismiss_reason IS DISTINCT FROM 'model')::int AS no,
              count(*) FILTER (WHERE status='open')::int AS open
         FROM ai_facts WHERE tenant_id=$1 AND created_at > now() - interval '30 days'`, [tenantId]);
    const meet = await this.db.one<{ yes: number; no: number; open: number }>(
      `SELECT count(*) FILTER (WHERE task_id IS NOT NULL)::int AS yes, count(*) FILTER (WHERE status='rejected')::int AS no,
              count(*) FILTER (WHERE status='pending')::int AS open
         FROM meeting_task_drafts WHERE tenant_id=$1 AND created_at > now() - interval '30 days'`, [tenantId]);
    const share = (x: { yes: number; no: number } | null) => {
      const t = (x?.yes ?? 0) + (x?.no ?? 0);
      return t ? { yes: Math.round(((x?.yes ?? 0) / t) * 100), no: Math.round(((x?.no ?? 0) / t) * 100), decided: t } : null;
    };
    return [
      { feature: 'Ловец договорённостей в чатах', ...{ open: chat?.open ?? 0 }, share: share(chat) },
      { feature: 'Договорённости из созвонов', ...{ open: meet?.open ?? 0 }, share: share(meet) },
    ];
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
