import { DbService } from '../../database/db.service';
import { PlatformKbService } from '../knowledge/platform-kb.service';
import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { existsSync, readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { AppException } from '../../common/http/app-exception';
import { AnthillService, StreamEvent } from '../anthill/anthill.service';
import { joinDelta } from '../anthill/answer-refs';
import { BOT_PROMPT_KEYS } from '../anthill/bot-prompts';
import { PcAuth } from '../pconsole/pc.guard';
import { PcRepository } from '../pconsole/pc.repository';
import { PromptsService } from '../prompts/prompts.service';
import { AGENT_STUDIO_DOCS } from './agent-studio.docs';
import { hashToken, MAX_AGENT_TOKENS, newAgentToken, rollbackTarget, validName } from './agent-studio-rules';
import { AgentStudioRepository } from './agent-studio.repository';
import { AgentLoopsService } from '../agent-loops/agent-loops.service';
import { MeetingsService } from '../meetings/meetings.service';
import { AiService } from '../ai/ai.service';
import { AiSpendService } from '../ai/ai-spend.service';
import { asCheck } from '../ai/check-context';
import { maskSecrets } from '../../common/secrets';
import { AI_PLACES, usedIn } from './ai-places';
import { BotTextsService, BotTextKind } from '../bot-texts/bot-texts.service';
import { SETTINGS, settingValue } from '../bot-texts/settings';
import { rowUsd } from '../ai/ai-spend-rules';
import { checkCase, EvalExpected } from './eval-rules';
import { HandbookService } from '../knowledge/handbook.service';
import { QA_BASE, qaMerged } from '../support/qa-base';
import { loopsPromptTooLong } from '../agent-loops/agent-loops-rules';

const HANDBOOK_DIR = join(__dirname, '..', '..', '..', 'handbook');

/**
 * #5127: «Обучение агента» — панель в консоли владельца и API для Claude Code.
 *
 * Правит ГЛОБАЛЬНЫЕ промпты бота (для всех компаний) через PromptOps, проверяет их в
 * песочнице — пространстве платформы (QEVO TEAM): туда включается копия, туда задаются
 * вопросы от имени владельца ключа. Включение для всех — отдельный шаг человека с кодом;
 * откат — одной кнопкой. Тексты других компаний сюда не попадают — только числа.
 */
@Injectable()
export class AgentStudioService implements OnApplicationBootstrap {
  private readonly log = new Logger('AgentStudio');
  private readonly touched = new Map<string, number>();

  constructor(
    private readonly repo: AgentStudioRepository,
    private readonly prompts: PromptsService,
    private readonly anthill: AnthillService,
    private readonly pcRepo: PcRepository,
    private readonly loopsSvc: AgentLoopsService,
    private readonly kb: PlatformKbService,
    private readonly db: DbService,
    private readonly meetings: MeetingsService,
    private readonly ai: AiService,
    private readonly texts: BotTextsService,
    private readonly handbookSvc: HandbookService,
    private readonly spend: AiSpendService,
  ) {}

  /** #5618: проверка — под дневным пределом и отдельной строкой в расходе. */
  async check<T>(run: () => Promise<T>): Promise<T> {
    await this.spend.assertChecks();
    return asCheck(run);
  }

  onApplicationBootstrap(): void {
    if (runsBackground() && process.env.NODE_ENV !== 'test') void this.noteCodeTexts();
  }

  /** #5602: справка, ответы, инструменты и настройки из обновления — черновиком рядом со своей версией. */
  async noteCodeTexts(): Promise<Record<string, string[]>> {
    const out: Record<string, string[]> = {};
    const files = existsSync(HANDBOOK_DIR) ? readdirSync(HANDBOOK_DIR).filter((n) => n.endsWith('.md')) : [];
    const sets: [BotTextKind, Map<string, Record<string, unknown>>][] = [
      ['handbook', new Map(files.map((f) => [f, { markdown: readFileSync(join(HANDBOOK_DIR, f), 'utf8').replace(/\r\n/g, '\n').trim() }]))],
      ['qa', new Map(QA_BASE.map((e) => [e.id, { question: e.question, answer: e.answer, aliases: e.aliases, segment: e.segment, handoff: e.handoff }]))],
      ['tool', new Map(this.anthill.toolCatalog().map((t) => [t.name, { description: t.description, params: t.params }]))],
      ['setting', new Map(SETTINGS.map((s) => [s.key, { value: s.default }]))],
    ];
    for (const [kind, texts] of sets) {
      try {
        const names = await this.texts.noteCodeTexts(kind, texts);
        if (!names.length) continue;
        out[kind] = names;
        this.log.log(`новый текст из обновления — черновиком (${kind}): ${names.join(', ')}`);
        for (const n of names) await this.pcRepo.audit({ accountId: null, app: null, action: `agent.${kind}.code_draft`, target: n, meta: {}, ip: null });
      } catch (e) { this.log.warn(`тексты из кода (${kind}): ${(e as Error).message}`); }
    }
    return out;
  }

  docs() { return { markdown: AGENT_STUDIO_DOCS }; }

  async overview() {
    const sandbox = await this.sandbox();
    const [stats7, tokens, list] = await Promise.all([this.repo.stats(7), this.repo.activeTokens(), this.prompts.listTemplates(sandbox?.tenantId ?? '0')]);
    return {
      sandbox,
      prompts: { total: list.length, bot: list.filter((p) => (BOT_PROMPT_KEYS as string[]).includes(p.key)).length },
      week: { answers: stats7.answers, tenants: stats7.tenants, avgMs: stats7.avgMs, byPath: stats7.byPath, votesDown: stats7.votes.filter((v) => v.vote < 0).reduce((s, v) => s + v.n, 0) },
      tokens,
      where: [
        { what: 'Промпты бота (кто он, правила ответа, планировщик, глубокий разбор, память, картинки)', where: 'здесь, раздел «Промпты»: глобальные версии для всех компаний; копии компаний — у них в «Настройки бота → Промпты»' },
        { what: 'Инструменты бота и их описания для модели', where: 'код: backend/src/modules/anthill/tools.ts и commands/extra-tools.ts — через PR; здесь только чтение (GET /tools)' },
        { what: 'Переходы и быстрые команды без нейросети', where: 'код: backend/src/modules/anthill/commands/nav-rules.ts, fast-rules.ts' },
        { what: 'Что требует подтверждения человека', where: 'код: tool-policy.ts — потолок, который настройкой не снимается' },
        { what: 'Справка о QEVO, которую бот читает (how_to)', where: 'backend/handbook/*.md — через PR; здесь чтение (GET /handbook)' },
        { what: 'База знаний для всех (#5239): файлы о QEVO для бота во всех пространствах', where: 'раздел «База знаний для всех» — загрузка и откат человеком; ключу — чтение (GET /kb, /kb/:slug/file)' },
        { what: 'База вопросов-ответов о продукте', where: 'backend/src/modules/support/qa-base.data.json — через PR; здесь поиск (GET /qa?q=)' },
        { what: 'Навыки, память, быстрые ответы, автопилоты', where: 'у каждой компании свои: «Настройки бота»; у песочницы — в QEVO TEAM' },
      ],
    };
  }

  // ── ключи ──
  tokens() { return this.repo.tokens(); }

  async createToken(pc: PcAuth, input: { name: unknown; days?: unknown }, ip?: string | null) {
    const name = validName(input.name);
    if (!name) throw AppException.validation('Назовите ключ: от 2 до 120 знаков (например, «Claude Code Бориса»)');
    const days = input.days === undefined || input.days === null || input.days === '' ? null : Number(input.days);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw AppException.validation('Срок ключа — от 1 до 365 дней или без срока');
    if ((await this.repo.activeTokens()) >= MAX_AGENT_TOKENS) throw AppException.conflict(`Живых ключей уже ${MAX_AGENT_TOKENS} — отзовите ненужный`);
    const t = newAgentToken();
    const row = await this.repo.insertToken({ accountId: pc.accountId, name, hash: t.hash, hint: t.hint, days });
    await this.audit(pc, 'agent.token.create', row!.id, { name }, ip);
    return { id: row!.id, name, token: t.token, hint: t.hint, expiresAt: row!.expires_at };
  }

  async revokeToken(pc: PcAuth, id: string, ip?: string | null) {
    if (!(await this.repo.revokeToken(id))) throw AppException.notFound('Ключ не найден или уже отозван');
    await this.audit(pc, 'agent.token.revoke', id, {}, ip);
    return { ok: true };
  }

  /** Ключ из заголовка → владелец ключа (для охраны маршрутов). */
  async resolveToken(token: string) {
    const row = await this.repo.tokenAuth(hashToken(token));
    if (!row || row.revoked_at || row.status !== 'active' || !row.roles.includes('trainer')) return null;
    if (row.expires_at && row.expires_at.getTime() <= Date.now()) return null;
    const now = Date.now();
    if ((this.touched.get(row.token_id) ?? 0) < now - 60_000) {
      this.touched.set(row.token_id, now);
      void this.repo.touchToken(row.token_id).catch(() => undefined);
    }
    return row;
  }

  // ── промпты (глобальные) ──
  async promptList() {
    const sandbox = await this.sandbox();
    const [list, overrides] = await Promise.all([this.prompts.listGlobal(), this.repo.overrideCounts()]);
    const byKey = new Map(overrides.map((o) => [o.key, Number(o.n)]));
    const sandboxActive = new Map<string, number | null>();
    if (sandbox) {
      for (const p of list) {
        const v = await this.prompts.tenantActiveVersion(sandbox.tenantId, p.key);
        if (v) sandboxActive.set(p.key, v.version);
      }
    }
    const known = new Set(list.map((p) => p.key));
    // #5309: ключи из кода, которые ещё ни разу не вызывались, — заведутся при первом вызове
    const pending = [...new Set(AI_PLACES.filter((p) => p.key && !known.has(p.key)).map((p) => p.key as string))]
      .map((key) => ({ key, title: AI_PLACES.find((p) => p.key === key)?.title ?? key, pending: 'заведётся при первом вызове', usedIn: usedIn(key) }));
    return [...list.map((p) => ({
      ...p,
      isBot: (BOT_PROMPT_KEYS as string[]).includes(p.key),
      overrides: byKey.get(p.key) ?? 0,
      sandboxVersion: sandboxActive.get(p.key) ?? null,
      usedIn: usedIn(p.key),
    })), ...pending];
  }

  // ── #5309, п. 1 и 8: все места ИИ — что в PromptOps, что ещё в коде и почему ──
  async aiPlaces() {
    const keys = new Set((await this.prompts.listGlobal()).map((p) => p.key));
    const inPromptOps = AI_PLACES.filter((p) => p.key).map((p) => ({ ...p, created: keys.has(p.key as string) }));
    const inCode = AI_PLACES.filter((p) => !p.key);
    return { inPromptOps, inCode, totals: { inPromptOps: inPromptOps.length, inCode: inCode.length } };
  }

  // ── #5309, п. 2: прогон любого ключа — ничего не создаёт и не отправляет ──
  async sandboxRun(dto: { key: string; input?: unknown; overrides?: Record<string, unknown> }) {
    const key = String(dto.key ?? '').trim();
    if (key === 'meeting.commitments') {
      const inp = (dto.input ?? {}) as { meetingId?: string; transcript?: string };
      return this.meetingSandbox({ meetingId: inp.meetingId, transcript: typeof dto.input === 'string' ? dto.input : inp.transcript, overrides: dto.overrides });
    }
    if (key === 'agent.loops') return this.loopsSandbox({} as PcAuth, { input: dto.input, overrides: dto.overrides });
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const ov = dto.overrides?.[key];
    if (ov !== undefined && (typeof ov !== 'string' || ov.trim().length < 20)) throw AppException.validation(`overrides["${key}"] — текст промпта не короче 20 знаков`);
    const resolved = ov ? null : await this.prompts.resolve(sandbox.tenantId, key, {}).catch(() => null);
    const body = (ov as string | undefined)?.trim() ?? resolved?.body;
    if (!body) throw AppException.notFound(`Ключа ${key} ещё нет в PromptOps — он заводится при первом вызове в приложении (список — GET /ai-places)`);
    const user = typeof dto.input === 'string' ? dto.input : JSON.stringify(dto.input ?? {});
    if (user.length > 200_000) throw AppException.validation('input длиннее 200 000 знаков');
    const t0 = Date.now();
    const r = await this.ai.generateWithModel(sandbox.tenantId, body, user, 'sandbox_run', {
      promptVersionId: resolved?.versionId ?? null, model: resolved?.model ?? undefined, params: resolved?.params ?? undefined,
    });
    let json: unknown = null;
    try { const m = String(r.text).match(/[[{][\s\S]*[\]}]/); json = m ? JSON.parse(m[0]) : null; } catch { json = null; }
    return {
      key, version: resolved?.version ?? null, override: !!ov, model: r.model, degraded: r.degraded, ms: Date.now() - t0,
      raw: String(r.text ?? '').slice(0, 20_000), json, checks: r.degraded ? ['ИИ не ответил'] : json === null ? ['ответ не JSON (для текстовых промптов это норма)'] : [],
    };
  }

  // ── #5309, п. 6: чтение для проверок — только пространство песочницы ──
  async sandboxTask(id: string) {
    if (!/^\d{1,18}$/.test(String(id))) throw AppException.validation('Номер задачи — число');
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const t = await this.db.one<Record<string, unknown>>(
      `SELECT t.id::text, t.title, t.description, t.priority, t.deadline_at, t.closed_at, t.created_at, t.approval_state,
              p.name AS project, c.name AS column_name, a.full_name AS assignee, cr.full_name AS author
         FROM tasks t JOIN projects p ON p.id = t.project_id LEFT JOIN board_columns c ON c.id = t.column_id
         LEFT JOIN users a ON a.id = t.assignee_id LEFT JOIN users cr ON cr.id = t.created_by
        WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL`, [sandbox.tenantId, id]);
    if (!t) throw AppException.notFound('Задача не найдена в пространстве песочницы');
    const checklist = await this.db.many(`SELECT text, is_done FROM task_checklist_items WHERE task_id = $1 ORDER BY position, id`, [id]);
    const comments = (await this.db.many<{ at: Date; author: string | null; body: string; is_system: boolean }>(
      `SELECT c.created_at AS at, u.full_name AS author, c.body, c.is_system FROM task_comments c LEFT JOIN users u ON u.id = c.author_id
        WHERE c.task_id = $1 ORDER BY c.created_at DESC LIMIT 30`, [id])).reverse().map((c) => ({ ...c, body: maskSecrets(c.body) }));
    return { ...t, description: maskSecrets(String(t.description ?? '')), checklist, comments };
  }

  async sandboxChats() {
    const sandbox = await this.sandbox();
    if (!sandbox) return { sandbox: null, items: [] };
    const items = await this.db.many(
      `SELECT id::text, title, kind, project_id::text, last_message_at FROM chats
        WHERE tenant_id = $1 AND kind IN ('group', 'channel')
        ORDER BY last_message_at DESC NULLS LAST LIMIT 100`, [sandbox.tenantId]);
    return { sandbox, items };
  }

  async sandboxChatMessages(id: string, limit = 100) {
    if (!/^\d{1,18}$/.test(String(id))) throw AppException.validation('Номер чата — число');
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const chat = await this.db.one<{ id: string; title: string }>(
      `SELECT id::text, title FROM chats WHERE tenant_id = $1 AND id = $2 AND kind IN ('group', 'channel')`, [sandbox.tenantId, id]);
    if (!chat) throw AppException.notFound('Рабочий чат не найден в пространстве песочницы (личные чаты не отдаются)');
    const rows = (await this.db.many<{ id: string; at: Date; author: string | null; body: string; is_ai: boolean }>(
      `SELECT m.id::text, m.created_at AS at, COALESCE(u.full_name, m.guest_name) AS author, m.body, m.is_ai FROM chat_messages m
        LEFT JOIN users u ON u.id = m.author_id
        WHERE m.chat_id = $1 AND m.deleted_at IS NULL AND m.body <> '' ORDER BY m.id DESC LIMIT $2`, [id, Math.min(500, Math.max(1, limit))])).reverse();
    return { ...chat, messages: rows.map((r) => ({ ...r, body: maskSecrets(r.body) })) };
  }

  async prompt(key: string) {
    const sandbox = await this.sandbox();
    const g = await this.prompts.globalVersions(key);
    const sb = sandbox ? await this.prompts.tenantActiveVersion(sandbox.tenantId, key) : null;
    const overrides = (await this.repo.overrideCounts()).find((o) => o.key === key);
    return { ...g, overrides: Number(overrides?.n ?? 0), sandbox: sb ? { version: sb.version, body: sb.body, note: sb.note } : null, rollbackTo: rollbackTarget(g.versions) };
  }

  async createDraft(pc: PcAuth, key: string, dto: { body: unknown; note?: unknown }, ip?: string | null) {
    const body = String(dto.body ?? '').trim();
    if (body.length < 20 || body.length > 60000) throw AppException.validation('Текст промпта — от 20 до 60 000 знаков');
    // #5191 п. 1: детектору нужен запас под событие и ответ — длинный промпт не создаём
    const tooLong = key === 'agent.loops' ? loopsPromptTooLong(body) : null;
    if (tooLong) throw AppException.validation(tooLong);
    const note = String(dto.note ?? '').trim().slice(0, 500) || null;
    const v = await this.prompts.createGlobalVersion(key, body, note ? `${note} — ${pc.name}` : `черновик: ${pc.name}`);
    await this.audit(pc, 'agent.prompt.draft', key, { version: v.version }, ip);
    return v;
  }

  /** Включить глобальную версию в песочнице: у пространства платформы появляется (обновляется) своя копия. */
  async applySandbox(pc: PcAuth, key: string, version: number, ip?: string | null) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const user = await this.repo.sandboxUser(sandbox.tenantId, pc.email);
    if (!user) throw AppException.conflict(`В пространстве платформы нет сотрудника с почтой ${pc.email} — некем проверять`);
    const g = await this.prompts.globalVersions(key);
    const v = g.versions.find((x) => x.version === version);
    if (!v) throw AppException.notFound('Версия не найдена');
    const created = await this.prompts.createVersion(sandbox.tenantId, user.id, key, { body: v.body, note: `Песочница: глобальная версия ${version} (${pc.name})` });
    await this.prompts.activate(sandbox.tenantId, key, created.version);
    await this.audit(pc, 'agent.prompt.sandbox', key, { global: version, sandboxVersion: created.version }, ip);
    return { ok: true, sandboxVersion: created.version };
  }

  /** Для всех компаний — только человек в консоли с кодом (см. контроллер). */
  async activateGlobal(pc: PcAuth, key: string, version: number, ip?: string | null) {
    const before = await this.prompts.globalVersions(key);
    const was = before.versions.find((v) => v.status === 'active')?.version ?? null;
    await this.prompts.activateGlobal(key, version, pc.name ?? pc.email);
    const overrides = Number((await this.repo.overrideCounts()).find((o) => o.key === key)?.n ?? 0);
    const affected = Math.max(0, (await this.repo.tenantsTotal()) - overrides);
    await this.audit(pc, 'agent.prompt.activate', key, { from: was, to: version, affectedTenants: affected }, ip);
    return { ok: true, from: was, to: version, affectedTenants: affected };
  }

  async rollback(pc: PcAuth, key: string, ip?: string | null) {
    const g = await this.prompts.globalVersions(key);
    const target = rollbackTarget(g.versions);
    if (!target) throw AppException.conflict('Откатывать не на что: предыдущей рабочей версии нет');
    return this.activateGlobal(pc, key, target, ip);
  }

  metrics(key: string, days: number) {
    return this.prompts.globalMetrics(key, days);
  }

  // ── песочница ──
  async sandboxAsk(pc: PcAuth, dto: { question: unknown; overrides?: unknown; sessionId?: unknown }) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const user = await this.repo.sandboxUser(sandbox.tenantId, pc.email);
    if (!user) throw AppException.conflict(`В пространстве платформы нет сотрудника с почтой ${pc.email} — некем спрашивать`);
    const question = String(dto.question ?? '').trim();
    if (question.length < 2 || question.length > 4000) throw AppException.validation('Вопрос — от 2 до 4000 знаков');
    const overrides: Record<string, string> = {};
    if (dto.overrides && typeof dto.overrides === 'object') {
      for (const [k, v] of Object.entries(dto.overrides as Record<string, unknown>)) {
        if ((BOT_PROMPT_KEYS as string[]).includes(k) && typeof v === 'string' && v.trim().length >= 20) overrides[k] = v.trim().slice(0, 60000);
        else throw AppException.validation(`overrides: ключ ${k} неизвестен или текст короче 20 знаков`);
      }
    }
    const auth = { userId: user.id, tenantId: sandbox.tenantId, role: user.role as 'owner' | 'manager' | 'member' | 'client', email: pc.email };
    const sessionId = dto.sessionId ? String(dto.sessionId) : String((await this.anthill.start(sandbox.tenantId, user.id, null)).id);
    let answer = '';
    const events: StreamEvent[] = [];
    let error: string | null = null;
    await this.anthill.ask(
      sandbox.tenantId, auth, sessionId, question, null,
      (e) => { events.push(e); if (e.type === 'delta') answer = joinDelta(answer, e); if (e.type === 'error') error = e.text; },
      () => false, null, false, null, [], Object.keys(overrides).length ? overrides : null,
    ).catch((e: Error) => { error = e instanceof AppException ? e.message : 'Бот не ответил'; });
    const done = events.find((e) => e.type === 'done') as { messageId?: string } | undefined;
    const messages = await this.anthill.messages(sandbox.tenantId, user.id, sessionId);
    const last = messages.filter((m) => m.role === 'assistant').pop() ?? null;
    return {
      sessionId, messageId: done?.messageId ?? last?.id ?? null, error,
      answer: answer || last?.content || '', sources: last?.citations ?? [], buttons: last?.buttons ?? [],
      trace: last?.trace ?? null, overridesUsed: Object.keys(overrides),
    };
  }

  async traces(limit: number) {
    const sandbox = await this.sandbox();
    if (!sandbox) return { sandbox: null, items: [] };
    const rows = await this.repo.traces(sandbox.tenantId, Math.min(200, Math.max(1, limit)));
    return {
      sandbox,
      items: rows.map((r) => ({
        id: r.id, sessionId: r.session_id, at: r.created_at, user: r.user_name, question: r.question,
        answer: r.answer.length > 1200 ? `${r.answer.slice(0, 1200)}…` : r.answer, trace: r.trace,
        vote: r.vote, reason: r.reason, comment: r.comment,
      })),
    };
  }

  stats(days: number) { return this.repo.stats(Math.min(90, Math.max(1, days))); }

  // ── #5176: фоновый помощник ──
  /** Прогнать детектор на событии: ничего не отправляется, строка журнала с source=sandbox. */
  async loopsSandbox(pc: PcAuth, dto: { input: unknown; overrides?: unknown }) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const overrides: Record<string, string> = {};
    if (dto.overrides && typeof dto.overrides === 'object') {
      for (const [k, v] of Object.entries(dto.overrides as Record<string, unknown>)) {
        if (k === 'agent.loops' && typeof v === 'string' && v.trim().length >= 20) {
          const tooLong = loopsPromptTooLong(v.trim());
          if (tooLong) throw AppException.validation(tooLong.replace('Версия не создана.', 'Прогон не запускался.'));
          overrides[k] = v.trim();
        } else throw AppException.validation(`overrides: здесь принимается только agent.loops (${k})`);
      }
    }
    void pc;
    return this.loopsSvc.sandboxRun(sandbox.tenantId, dto.input as Record<string, unknown>, Object.keys(overrides).length ? overrides : null);
  }

  async loopsJournal(f: { limit: number; action?: string; userId?: string; from?: string; to?: string }) {
    const sandbox = await this.sandbox();
    if (!sandbox) return { sandbox: null, items: [] };
    const items = await this.loopsSvc.journal(sandbox.tenantId, { limit: Math.min(200, Math.max(1, f.limit)), action: f.action ?? null, userId: f.userId ?? null, from: f.from ?? null, to: f.to ?? null });
    return { sandbox, items };
  }

  async loops() {
    const sandbox = await this.sandbox();
    if (!sandbox) return { sandbox: null, tenant: null, global: null, effective: 'off', people: [], stats: null };
    return { sandbox, ...(await this.loopsSvc.modes(sandbox.tenantId)) };
  }

  /** Режим в песочнице: тень → одному человеку → команде. «Для всех» — отдельно, с кодом. */
  async loopsMode(pc: PcAuth, dto: { mode: 'off' | 'shadow' | 'single' | 'team'; singleUserId?: string | null }, ip?: string | null) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    await this.loopsSvc.setTenantMode(sandbox.tenantId, dto.mode, dto.singleUserId ? String(dto.singleUserId) : null, pc.email);
    await this.audit(pc, 'agent.loops.mode', sandbox.tenantId, { mode: dto.mode, singleUserId: dto.singleUserId ?? null }, ip);
    return this.loopsSvc.modes(sandbox.tenantId);
  }

  async loopsGlobal(pc: PcAuth, on: boolean, ip?: string | null) {
    await this.loopsSvc.setGlobal(on, pc.email);
    await this.audit(pc, on ? 'agent.loops.activate' : 'agent.loops.deactivate', 'global', {}, ip);
    const sandbox = await this.sandbox();
    return sandbox ? this.loopsSvc.modes(sandbox.tenantId) : { effective: on ? 'all' : 'off' };
  }

  async loopsClose(id: string, reason: string) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено');
    await this.loopsSvc.closeLoop(sandbox.tenantId, id, reason);
    return { ok: true };
  }

  async tools() {
    // #5309, п. 4: что читает модель — с правками и версиями
    const sandbox = await this.sandbox();
    const over = await this.texts.effective('tool', sandbox?.tenantId ?? null).catch(() => new Map());
    const names = new Map((await this.texts.names('tool').catch(() => [])).map((x) => [x.name, x]));
    return this.anthill.toolCatalog().map((t) => {
      const o = over.get(t.name) as { description?: string; params?: Record<string, string> } | undefined;
      const v = names.get(t.name);
      return { ...t, description: o?.description ?? t.description, params: o?.params ?? t.params, codeDescription: t.description,
        source: o ? 'обучение агента' : 'код', activeVersion: v?.active ?? null, sandboxVersion: v?.sandbox ?? null };
    });
  }
  async toolDraft(pc: PcAuth, name: string, dto: { description?: unknown; params?: unknown; note?: unknown }, ip?: string | null) {
    const n = this.textName('tool', name);
    const d = String(dto.description ?? '').trim();
    if (d.length < 10 || d.length > 3000) throw AppException.validation('description — от 10 до 3000 знаков');
    const params = dto.params && typeof dto.params === 'object' && !Array.isArray(dto.params)
      ? Object.fromEntries(Object.entries(dto.params as Record<string, unknown>).map(([k, v]) => [k.slice(0, 40), String(v).slice(0, 500)])) : undefined;
    const v = await this.texts.draft('tool', n, { description: d, ...(params ? { params } : {}) }, String(dto.note ?? '').slice(0, 500) || null, pc.name ?? pc.email);
    await this.audit(pc, 'agent.tool.draft', n, { version: v.version }, ip);
    return v;
  }

  // ── #5309, п. 7: наборы проверок ──
  async evalCreate(pc: PcAuth, dto: { key?: unknown; name?: unknown; cases?: unknown }) {
    const key = String(dto.key ?? '').trim();
    if (!/^[a-z][a-z0-9_]*(\.[a-z0-9_]+)+$/.test(key)) throw AppException.validation('key — ключ промпта, например meeting.commitments');
    const cases = Array.isArray(dto.cases) ? (dto.cases as { input?: unknown; expected?: EvalExpected; title?: string }[]) : [];
    if (!cases.length || cases.length > 30) throw AppException.validation('cases — от 1 до 30 случаев {input, expected}');
    for (const c of cases) if (c.input === undefined || !c.expected || typeof c.expected !== 'object') throw AppException.validation('У каждого случая нужны input и expected');
    const row = await this.db.one<{ id: string }>(
      `INSERT INTO agent_evals (key, name, cases, created_by) VALUES ($1, $2, $3::jsonb, $4) RETURNING id::text`,
      [key, String(dto.name ?? key).slice(0, 200), JSON.stringify(cases), pc.name ?? pc.email]);
    return { id: row!.id, key, cases: cases.length };
  }
  evalList() {
    return this.db.many(`SELECT e.id::text, e.key, e.name, jsonb_array_length(e.cases) AS cases, e.created_at,
        (SELECT json_build_object('label', r.label, 'passed', r.passed, 'total', r.total, 'at', r.created_at) FROM agent_eval_runs r WHERE r.eval_id = e.id ORDER BY r.created_at DESC LIMIT 1) AS last
      FROM agent_evals e ORDER BY e.created_at DESC LIMIT 200`);
  }
  async evalGet(id: string) {
    if (!/^\d{1,18}$/.test(id)) throw AppException.validation('Номер набора — число');
    const e = await this.db.one(`SELECT id::text, key, name, cases, created_by, created_at FROM agent_evals WHERE id = $1`, [id]);
    if (!e) throw AppException.notFound('Набора нет');
    const runs = await this.db.many(`SELECT id::text, label, passed, total, results, created_at FROM agent_eval_runs WHERE eval_id = $1 ORDER BY created_at DESC LIMIT 20`, [id]);
    return { ...e, runs };
  }
  /** Прогнать набор: на активной версии (песочница), на глобальной версии {version} или на тексте {override}. */
  async evalRun(pc: PcAuth, id: string, dto: { version?: unknown; override?: unknown }) {
    const e = await this.evalGet(id) as unknown as { id: string; key: string; cases: { input: unknown; expected: EvalExpected; title?: string }[] };
    let override: string | undefined; let label = 'активная версия (песочница)';
    if (dto.override !== undefined) { override = String(dto.override); label = 'текст без версии'; }
    else if (dto.version !== undefined) {
      const v = (await this.prompts.globalVersions(e.key)).versions.find((x) => x.version === Number(dto.version));
      if (!v) throw AppException.notFound('Такой версии нет');
      override = v.body; label = `глобальная версия ${v.version}`;
    }
    const results: { title: string; pass: boolean; reasons: string[]; ms?: number }[] = [];
    for (const [i, c] of e.cases.entries()) {
      await this.spend.assertChecks(); // предел посреди набора — стоп, неполный прогон в историю не идёт
      try {
        const r = await this.sandboxRun({ key: e.key, input: c.input, ...(override ? { overrides: { [e.key]: override } } : {}) }) as { raw?: string; json?: unknown; tasks?: unknown[]; ms?: number };
        const chk = checkCase(r, c.expected);
        results.push({ title: c.title ?? `случай ${i + 1}`, ...chk, ms: r.ms });
      } catch (err) {
        results.push({ title: c.title ?? `случай ${i + 1}`, pass: false, reasons: [`ошибка: ${(err as Error).message}`] });
      }
    }
    const passed = results.filter((r) => r.pass).length;
    await this.db.query(`INSERT INTO agent_eval_runs (eval_id, label, passed, total, results, created_by) VALUES ($1, $2, $3, $4, $5::jsonb, $6)`,
      [e.id, label, passed, results.length, JSON.stringify(results), pc.name ?? pc.email]);
    return { key: e.key, label, passed, total: results.length, results };
  }

  // ── #5309, п. 5: настройки вместо чисел в коде ──
  async settings() {
    const sandbox = await this.sandbox();
    const all = await this.texts.effective('setting', null).catch(() => new Map());
    const sb = await this.texts.effective('setting', sandbox?.tenantId ?? null).catch(() => new Map());
    return SETTINGS.map((d) => ({ ...d, value: all.get(d.key)?.value ?? d.default, sandboxValue: sb.get(d.key)?.value ?? null, source: all.has(d.key) ? 'обучение агента' : 'код' }));
  }
  async settingDraft(pc: PcAuth, key: string, dto: { value?: unknown; note?: unknown }, ip?: string | null) {
    const n = this.textName('setting', key);
    const def = SETTINGS.find((s) => s.key === n)!;
    let value: number | string | boolean;
    try { value = settingValue(def, dto.value); } catch (e) { throw AppException.validation((e as Error).message); }
    const v = await this.texts.draft('setting', n, { value }, String(dto.note ?? '').slice(0, 500) || null, pc.name ?? pc.email);
    await this.audit(pc, 'agent.setting.draft', n, { version: v.version, value }, ip);
    return v;
  }

  handbook() {
    if (!existsSync(HANDBOOK_DIR)) return [];
    return readdirSync(HANDBOOK_DIR).filter((f) => f.endsWith('.md')).sort().map((f) => {
      const text = readFileSync(join(HANDBOOK_DIR, f), 'utf8');
      const title = (text.match(/^#\s+(.+)$/m)?.[1] ?? f).trim();
      return { file: f, title, chars: text.length };
    });
  }
  async handbookFile(name: string) {
    if (!/^[\w.-]+\.md$/.test(name)) throw AppException.validation('Имя файла справки');
    const p = join(HANDBOOK_DIR, name);
    const disk = existsSync(p) ? readFileSync(p, 'utf8') : null;
    // #5309: действующий текст — с правками (как видит песочница); версии — отдельно
    const sandbox = await this.sandbox();
    const over = (await this.texts.effective('handbook', sandbox?.tenantId ?? null).catch(() => new Map())).get(name) as { markdown?: string } | undefined;
    if (disk === null && !over) throw AppException.notFound('Файла справки нет');
    const versions = await this.texts.versions('handbook', name).catch(() => []);
    return { file: name, markdown: over?.markdown ?? disk, source: over ? 'обучение агента' : 'код', codeMarkdown: disk, versions: versions.map((v) => ({ version: v.version, status: v.status, note: v.note, by: v.created_by, at: v.created_at })) };
  }
  async qa(q: string) {
    const sandbox = await this.sandbox();
    // #5309: с правками — как видит песочница (активные для всех + версия песочницы)
    const items = qaMerged(await this.texts.effective('qa', sandbox?.tenantId ?? null).catch(() => new Map())) as unknown as { id?: string; segment?: string; question?: string; answer?: string }[];
    const needle = q.trim().toLowerCase();
    const hit = needle ? items.filter((x) => `${x.segment ?? ''} ${x.question ?? ''} ${x.answer ?? ''}`.toLowerCase().includes(needle)) : items;
    return { total: items.length, found: hit.length, items: hit.slice(0, 50) };
  }

  // ── #5309, п. 3: справка и база вопросов-ответов с версиями ──
  private textName(kind: BotTextKind, name: string) {
    const n = String(name ?? '').trim();
    if (kind === 'handbook' && !/^[0-9a-z][0-9a-z_.-]{0,100}\.md$/i.test(n)) throw AppException.validation('Имя файла справки — латиницей, с .md, например 05-proekty.md');
    if (kind === 'qa' && !/^[A-Z]{1,4}-[0-9A-Z]{1,6}$/.test(n)) throw AppException.validation('Номер вопроса — как в базе, например QB-077');
    if (kind === 'tool' && !this.anthill.toolCatalog().some((t) => t.name === n)) throw AppException.notFound(`Инструмента ${n} нет — список: GET /tools`);
    if (kind === 'setting' && !SETTINGS.some((s) => s.key === n)) throw AppException.notFound(`Настройки ${n} нет — список: GET /settings`);
    return n;
  }
  async textVersions(kind: BotTextKind, name: string) {
    const n = this.textName(kind, name);
    return { kind, name: n, versions: await this.texts.versions(kind, n) };
  }
  async handbookDraft(pc: PcAuth, name: string, dto: { markdown?: unknown; note?: unknown }, ip?: string | null) {
    const n = this.textName('handbook', name);
    const md = String(dto.markdown ?? '').replace(/\r\n/g, '\n').trim();
    if (md.length < 20 || md.length > 400_000) throw AppException.validation('markdown — от 20 до 400 000 знаков');
    const v = await this.texts.draft('handbook', n, { markdown: md }, String(dto.note ?? '').slice(0, 500) || null, pc.name ?? pc.email);
    await this.audit(pc, 'agent.handbook.draft', n, { version: v.version }, ip);
    return v;
  }
  async qaDraft(pc: PcAuth, id: string | null, dto: { question?: unknown; answer?: unknown; aliases?: unknown; segment?: unknown; handoff?: unknown; hidden?: unknown; note?: unknown }, ip?: string | null) {
    let n = id ? this.textName('qa', id) : null;
    if (!n) {
      const taken = new Set([...qaMerged(new Map()).map((e) => e.id), ...(await this.texts.names('qa')).map((x) => x.name)]);
      for (let i = 1; i < 10000 && !n; i++) { const c = `QU-${String(i).padStart(3, '0')}`; if (!taken.has(c)) n = c; }
    }
    const hidden = dto.hidden === true;
    const body: Record<string, unknown> = hidden ? { hidden: true } : {
      question: String(dto.question ?? '').trim(), answer: String(dto.answer ?? '').trim(),
      ...(Array.isArray(dto.aliases) ? { aliases: (dto.aliases as unknown[]).map(String).slice(0, 30) } : {}),
      ...(dto.segment ? { segment: String(dto.segment).slice(0, 120) } : {}),
      ...(typeof dto.handoff === 'boolean' ? { handoff: dto.handoff } : {}),
    };
    if (!hidden && (!String(body.question).length || String(body.answer).length < 5)) throw AppException.validation('Нужны question и answer (или hidden: true, чтобы скрыть ответ)');
    const v = await this.texts.draft('qa', n as string, body, String(dto.note ?? '').slice(0, 500) || null, pc.name ?? pc.email);
    await this.audit(pc, 'agent.qa.draft', n as string, { version: v.version }, ip);
    return v;
  }
  async textSandbox(pc: PcAuth, kind: BotTextKind, name: string, version: number, ip?: string | null) {
    const n = this.textName(kind, name);
    const r = await this.texts.sandbox(kind, n, version);
    await this.audit(pc, `agent.${kind}.sandbox`, n, { version }, ip);
    if (kind === 'handbook') void this.resyncHandbook();
    return r;
  }
  async textActivate(pc: PcAuth, kind: BotTextKind, name: string, version: number, ip?: string | null) {
    const n = this.textName(kind, name);
    const r = await this.texts.activate(kind, n, version);
    await this.audit(pc, `agent.${kind}.activate`, n, r, ip);
    if (kind === 'handbook') void this.resyncHandbook();
    return r;
  }
  async textRollback(pc: PcAuth, kind: BotTextKind, name: string, ip?: string | null) {
    const n = this.textName(kind, name);
    const r = await this.texts.rollback(kind, n);
    await this.audit(pc, `agent.${kind}.rollback`, n, r, ip);
    if (kind === 'handbook') void this.resyncHandbook();
    return r;
  }
  /** #5619: всё, что можно включить для всех: разделы справки — целиком, ответы, инструменты и настройки — где есть правки. */
  async textList() {
    const [names, latest] = await Promise.all([
      Promise.all((['handbook', 'qa', 'tool', 'setting'] as BotTextKind[]).map(async (kind) => (await this.texts.names(kind)).map((n) => ({ kind, ...n })))).then((x) => x.flat()),
      this.texts.latest(),
    ]);
    const files = new Map(this.handbook().map((f) => [f.file, f.title]));
    const questions = new Map(QA_BASE.map((q) => [q.id as string, q.question as string]));
    const titleOf = (kind: BotTextKind, name: string, body?: Record<string, unknown>): string => {
      if (kind === 'handbook') return String(body?.markdown ?? '').match(/^#\s+(.+)$/m)?.[1]?.trim() ?? files.get(name) ?? name;
      if (kind === 'qa') return String(body?.question ?? questions.get(name) ?? name);
      return kind === 'setting' ? SETTINGS.find((s) => s.key === name)?.title ?? name : name;
    };
    const items = names.map((n) => {
      const l = latest.find((x) => x.kind === n.kind && x.name === n.name);
      return {
        kind: n.kind, name: n.name, title: titleOf(n.kind, n.name, l?.body), versions: n.versions, active: n.active, sandbox: n.sandbox,
        latest: l ? { version: l.version, status: l.status, note: l.note, by: l.created_by, at: l.created_at } : null,
        // что предложить включить: проверенное в песочнице, иначе — последний черновик
        ready: n.sandbox ?? (l?.status === 'draft' ? l.version : null),
      };
    });
    const have = new Set(items.filter((i) => i.kind === 'handbook').map((i) => i.name));
    for (const [file, title] of files) {
      if (!have.has(file)) items.push({ kind: 'handbook', name: file, title, versions: 0, active: null, sandbox: null, latest: null, ready: null });
    }
    return items.sort((a, b) => a.name.localeCompare(b.name));
  }
  /** #5619: несколько текстов — одним кодом. Версии сверяются до включения. */
  async textActivateMany(pc: PcAuth, list: { kind: BotTextKind; name: string; version: number }[], ip?: string | null) {
    const items = list.map((i) => ({ kind: i.kind, name: this.textName(i.kind, i.name), version: i.version }));
    if (new Set(items.map((i) => `${i.kind}:${i.name}`)).size !== items.length) throw AppException.validation('Один текст отмечен дважды');
    const done = await this.texts.activateMany(items);
    for (const r of done) await this.audit(pc, `agent.${r.kind}.activate`, r.name, { ...r, batch: done.length }, ip);
    if (done.some((r) => r.kind === 'handbook')) void this.resyncHandbook();
    return { activated: done };
  }
  /** Справку в базах знаний пространств — переложить сразу, не ждать плановой сверки (6 ч). */
  private async resyncHandbook() {
    await new Promise((r) => setTimeout(r, 31_000)); // кэш правок — 30 с
    await this.handbookSvc.syncAll().catch(() => undefined);
  }

  // ── #5304: договорённости из созвона — прогон на готовой стенограмме, ничего не создаётся ──
  async meetingSandbox(dto: { meetingId?: string; transcript?: string; overrides?: Record<string, unknown> }) {
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    let override: string | null = null;
    for (const [k, v] of Object.entries(dto.overrides ?? {})) {
      if (k !== 'meeting.commitments') throw AppException.validation(`overrides: здесь принимается только meeting.commitments (${k})`);
      if (typeof v !== 'string' || v.trim().length < 50) throw AppException.validation('overrides.meeting.commitments — текст промпта не короче 50 знаков');
      override = v.trim();
    }
    return this.meetings.sandboxAnalyze(sandbox.tenantId, { meetingId: dto.meetingId ?? null, transcript: dto.transcript ?? null }, override);
  }

  /** #5339: журнал обхода Инфоцентра по всем пространствам (без содержимого — только числа и ошибки). */
  hubRuns(limit = 100) {
    return this.db.many<{ id: string; tenant: string; project: string; trigger: string; status: string; started_at: Date; finished_at: Date | null; added: Record<string, number> | null; used_model: boolean; error: string | null; summary: boolean }>(
      `SELECT r.id::text, t.name AS tenant, p.name AS project, r.trigger, r.status, r.started_at, r.finished_at,
              r.added, r.used_model, r.error, (r.summary_to IS NOT NULL) AS summary
         FROM hub_librarian_runs r JOIN projects p ON p.id = r.project_id JOIN tenants t ON t.id = r.tenant_id
        ORDER BY r.started_at DESC LIMIT $1`, [Math.min(500, Math.max(1, limit))]);
  }

  /** Встречи пространства песочницы со стенограммой — что можно прогнать. */
  async sandboxMeetings(limit = 30) {
    const sandbox = await this.sandbox();
    if (!sandbox) return { sandbox: null, items: [] };
    const items = await this.db.many<{ id: string; title: string; happened_at: Date | null; status: string; segments: number; duration_sec: number | null }>(
      `SELECT m.id::text, m.title, m.happened_at, m.status,
              (SELECT count(*)::int FROM meeting_segments s WHERE s.meeting_id = m.id) AS segments, m.duration_sec
         FROM meetings m WHERE m.tenant_id = $1
        ORDER BY COALESCE(m.happened_at, m.created_at) DESC LIMIT $2`, [sandbox.tenantId, Math.min(200, Math.max(1, limit))]);
    return { sandbox, items: items.filter((m) => m.segments > 0) };
  }

  /** Стенограмма встречи песочницы: реплики со временем и говорящим. */
  async sandboxTranscript(id: string) {
    if (!/^\d{1,18}$/.test(String(id))) throw AppException.validation('Номер встречи — число');
    const sandbox = await this.sandbox();
    if (!sandbox) throw AppException.conflict('Пространство платформы не назначено — песочницы нет');
    const m = await this.db.one<{ id: string; title: string; happened_at: Date | null }>(
      `SELECT id::text, title, happened_at FROM meetings WHERE tenant_id = $1 AND id = $2`, [sandbox.tenantId, id]);
    if (!m) throw AppException.notFound('Встреча не найдена в пространстве песочницы');
    const segs = await this.db.many<{ start_sec: number; speaker: string | null; text: string }>(
      `SELECT start_sec, speaker, text FROM meeting_segments WHERE meeting_id = $1 ORDER BY start_sec, id`, [id]);
    const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
    return { ...m, lines: segs.map((x) => `[${mmss(Number(x.start_sec))}] ${x.speaker ?? 'Участник'}: ${x.text}`) };
  }

  private async sandbox() {
    const tenantId = await this.repo.platformTenantId();
    return tenantId ? { tenantId } : null;
  }

  // ── #5228, Б8: отчёт качества Ловца для разработки — по всем компаниям, без людей и названий ──
  async catcherReport(days = 7) {
    const d = Math.max(1, Math.min(90, Math.round(days)));
    const chat = await this.db.one<{ shown: number; yes: number; no: number; open: number; model_no: number; sticker: number }>(
      `SELECT count(*)::int AS shown,
              count(*) FILTER (WHERE status='accepted')::int AS yes,
              count(*) FILTER (WHERE status='dismissed' AND dismiss_reason IS DISTINCT FROM 'model')::int AS no,
              count(*) FILTER (WHERE status='open')::int AS open,
              count(*) FILTER (WHERE dismiss_reason='model')::int AS model_no,
              count(*) FILTER (WHERE sticker_id IS NOT NULL)::int AS sticker
         FROM ai_facts WHERE created_at > now() - make_interval(days => $1)`, [d]);
    const reasons = await this.db.many<{ reason: string | null; n: number }>(
      `SELECT dismiss_reason AS reason, count(*)::int AS n FROM ai_facts
        WHERE status='dismissed' AND dismiss_reason IS DISTINCT FROM 'model' AND created_at > now() - make_interval(days => $1)
        GROUP BY 1 ORDER BY 2 DESC`, [d]);
    const meet = await this.db.one<{ yes: number; no: number; open: number }>(
      `SELECT count(*) FILTER (WHERE task_id IS NOT NULL)::int AS yes, count(*) FILTER (WHERE status='rejected')::int AS no, count(*) FILTER (WHERE status='pending')::int AS open
         FROM meeting_task_drafts WHERE created_at > now() - make_interval(days => $1)`, [d]);
    // 20 случайных ошибок — фраза и что предложили; имена, почта, телефоны, ссылки и числа скрыты
    const errs = await this.db.many<{ tenant_id: string; quote: string; title: string; reason: string | null; mode: string; due: boolean; who: boolean }>(
      `SELECT tenant_id::text, quote, title, dismiss_reason AS reason, mode, due_at IS NOT NULL AS due, assignee_id IS NOT NULL AS who FROM ai_facts
        WHERE status='dismissed' AND dismiss_reason IS DISTINCT FROM 'model' AND created_at > now() - make_interval(days => $1)
        ORDER BY random() LIMIT 20`, [d]);
    const names = new Map<string, string[]>();
    for (const t of [...new Set(errs.map((e) => e.tenant_id))]) {
      const rows = await this.db.many<{ full_name: string }>(`SELECT full_name FROM users WHERE tenant_id=$1`, [t]);
      names.set(t, [...new Set(rows.flatMap((r) => r.full_name.split(/\s+/)).filter((w) => w.length >= 3))]);
    }
    const anon = (text: string, tenant: string) => {
      let s2 = text.replace(/\S+@\S+/g, '[почта]').replace(/https?:\/\/\S+/g, '[ссылка]').replace(/\+?\d[\d\s()-]{6,}\d/g, '[телефон]').replace(/@\S+/g, '[имя]');
      for (const n of names.get(tenant) ?? []) {
        const stem = n.length > 4 ? n.slice(0, -1) : n;
        s2 = s2.replace(new RegExp(`(^|[^а-яёa-z])${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}[а-яёa-z]*`, 'gi'), '$1[имя]');
      }
      return s2;
    };
    const share = (y: number, n: number) => (y + n ? Math.round((y / (y + n)) * 100) : null);
    // #5760, п. 10: расход ИИ на Ловца — этот период и такой же перед ним
    const spend = await this.db.many<{ prev: boolean; model: string; calls: number; input: string; output: string; cached: string | null }>(
      `SELECT created_at <= now() - make_interval(days => $1) AS prev, model, count(*)::int AS calls,
              sum(coalesce(real_input_tokens, input_tokens))::bigint AS input, sum(coalesce(real_output_tokens, output_tokens))::bigint AS output, sum(cached_tokens)::bigint AS cached
         FROM ai_usage WHERE feature='catcher' AND created_at > now() - make_interval(days => $1 * 2) GROUP BY 1, 2`, [d]);
    const cost = (prev: boolean) => spend.filter((x) => x.prev === prev).reduce((s3, x) => ({
      calls: s3.calls + x.calls, tokens: s3.tokens + Number(x.input) + Number(x.output),
      usd: s3.usd + rowUsd({ model: x.model, input: Number(x.input), output: Number(x.output), stored: 0, cached: Number(x.cached ?? 0), hour: 0 }),
    }), { calls: 0, tokens: 0, usd: 0 });
    return {
      days: d,
      cost: { now: cost(false), before: cost(true) },
      chat: { ...chat, yesShare: share(chat?.yes ?? 0, chat?.no ?? 0), noShare: share(chat?.no ?? 0, chat?.yes ?? 0) },
      meetings: { ...meet, yesShare: share(meet?.yes ?? 0, meet?.no ?? 0) },
      reasons,
      errors: errs.map((e) => ({ quote: anon(e.quote, e.tenant_id), title: anon(e.title, e.tenant_id), reason: e.reason, mode: e.mode, hadDue: e.due, hadAssignee: e.who })),
    };
  }

  // ── #5239 п. 5: «База знаний для всех» — файлы о QEVO, которые бот читает во всех пространствах ──
  kbList() { return this.kb.list(); }
  kbVersions(slug: string) { return this.kb.versions(slug); }
  kbFile(slug: string, version?: number) { return this.kb.file(slug, version); }
  async kbPublish(pc: PcAuth, dto: { fileName: string; text: string; note?: string }, ip?: string | null) {
    const r = await this.kb.publish({ fileName: dto.fileName, text: dto.text, note: dto.note ?? null, by: { pcId: pc.accountId, name: pc.name || pc.email } });
    await this.audit(pc, 'agent.kb.publish', r.slug, { version: r.version, unchanged: r.unchanged }, ip);
    return r;
  }
  async kbRollback(pc: PcAuth, slug: string, version: number, ip?: string | null) {
    const r = await this.kb.rollback(slug, version);
    await this.audit(pc, 'agent.kb.rollback', slug, { version }, ip);
    return r;
  }
  async kbRemove(pc: PcAuth, slug: string, ip?: string | null) {
    const r = await this.kb.remove(slug);
    await this.audit(pc, 'agent.kb.remove', slug, {}, ip);
    return r;
  }

  private audit(pc: PcAuth, action: string, target: string, meta: Record<string, unknown>, ip?: string | null) {
    return this.pcRepo.audit({ accountId: pc.accountId, app: pc.app, action, target, meta, ip }).catch((e: Error) => this.log.warn(`журнал: ${e.message}`));
  }
}
