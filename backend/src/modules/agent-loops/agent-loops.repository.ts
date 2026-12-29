import { Optional, Injectable } from '@nestjs/common';
import { BotTextsService } from '../bot-texts/bot-texts.service';
import { DbService } from '../../database/db.service';
import { DEFAULT_DAILY_LIMIT, LoopMode } from './agent-loops-rules';

export interface ModeRow { tenant_id: string | null; mode: LoopMode; single_user_id: string | null; updated_at: Date; updated_by: string | null }
export interface PrefsRow {
  enabled: boolean; daily_limit: number; digest_enabled: boolean; digest_time: string | null;
  muted: { loop: string | null; topic: string; at: string }[];
}
export interface LoopRow {
  id: string; tenant_id: string; loop_key: string; loop: string | null; owner_user_id: string | null; status: string;
  messages: number; last_text: string | null; source: unknown; buttons: unknown; remind_at: Date | null; created_at: Date;
}
export interface RunInsert {
  tenantId: string; source: 'live' | 'timer' | 'sandbox'; eventRef?: string | null; eventType?: string | null; eventWhere?: string | null;
  eventText?: string | null; authorId?: string | null; input?: unknown; outputRaw?: string | null; output?: unknown; action?: string | null;
  loop?: string | null; loopKey?: string | null; confidence?: number | null; whySilent?: string | null; recipients?: unknown;
  delivered: string; error?: string | null; mode?: string | null; ms?: number | null; model?: string | null; promptVersion?: number | null;
  tokensIn?: number | null; tokensOut?: number | null; cachedTokens?: number | null; cacheHourTokens?: number | null;
  /** #5191 п. 4: код причины недоставки (agent-loops-rules.SKIP_REASONS) */
  reason?: string | null;
}
export interface MessageRow {
  id: string; tenant_id: string; run_id: string | null; loop_id: string | null; user_id: string; kind: string; where_kind: string;
  where_id: string | null; text: string; source: Record<string, unknown> | null; buttons: unknown[]; why: unknown; scheduled_at: Date | null;
  sent_at: Date | null; ai_message_id: string | null; reaction: string | null; created_at: Date;
}
export interface Person { id: string; name: string; role: string; timezone: string | null; quiet_from: string | null; quiet_to: string | null; email?: string }

/** #5176: данные фонового помощника. Чужие тексты наружу не отдаются: журнал читает только консоль песочницы. */
@Injectable()
export class AgentLoopsRepository {
  constructor(private readonly db: DbService, @Optional() private readonly botTexts?: BotTextsService) {}

  // ── режимы ──
  modes(tenantId: string): Promise<ModeRow[]> {
    return this.db.many<ModeRow>(
      `SELECT tenant_id::text, mode, single_user_id::text, updated_at, updated_by FROM agent_loop_modes WHERE tenant_id IS NULL OR tenant_id = $1`,
      [tenantId],
    );
  }
  async setMode(tenantId: string | null, mode: LoopMode, singleUserId: string | null, by: string | null): Promise<void> {
    if (tenantId === null) {
      await this.db.query(
        `INSERT INTO agent_loop_modes (tenant_id, mode, single_user_id, updated_by) VALUES (NULL, $1, NULL, $2)
         ON CONFLICT ((tenant_id IS NULL)) WHERE tenant_id IS NULL DO UPDATE SET mode = EXCLUDED.mode, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [mode, by],
      );
      return;
    }
    await this.db.query(
      `INSERT INTO agent_loop_modes (tenant_id, mode, single_user_id, updated_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id) WHERE tenant_id IS NOT NULL DO UPDATE SET mode = EXCLUDED.mode, single_user_id = EXCLUDED.single_user_id, updated_by = EXCLUDED.updated_by, updated_at = now()`,
      [tenantId, mode, singleUserId, by],
    );
  }
  /** Пространства, где помощник хоть как-то работает (для таймеров): свои строки не off, или глобальное «all». */
  async tenantsInPlay(): Promise<string[]> {
    const rows = await this.db.many<{ id: string }>(
      `SELECT t.id::text FROM tenants t
        WHERE EXISTS (SELECT 1 FROM agent_loop_modes m WHERE m.tenant_id = t.id AND m.mode <> 'off')
           OR (EXISTS (SELECT 1 FROM agent_loop_modes g WHERE g.tenant_id IS NULL AND g.mode = 'all')
               AND NOT EXISTS (SELECT 1 FROM agent_loop_modes m WHERE m.tenant_id = t.id))`,
    );
    return rows.map((r) => r.id);
  }

  // ── настройки человека ──
  async prefs(tenantId: string, userId: string): Promise<PrefsRow> {
    const r = await this.db.one<PrefsRow>(
      `SELECT enabled, daily_limit, digest_enabled, digest_time, muted FROM agent_loop_prefs WHERE tenant_id = $1 AND user_id = $2`, [tenantId, userId],
    );
    // #5309, п. 5: лимит по умолчанию — настройка обучения агента
    const limit = this.botTexts ? await this.botTexts.setting('loops.daily_limit', tenantId, DEFAULT_DAILY_LIMIT) : DEFAULT_DAILY_LIMIT;
    return r ?? { enabled: true, daily_limit: limit, digest_enabled: true, digest_time: null, muted: [] };
  }
  async savePrefs(tenantId: string, userId: string, p: Partial<PrefsRow>): Promise<void> {
    const cur = await this.prefs(tenantId, userId);
    const n = { ...cur, ...p };
    await this.db.query(
      `INSERT INTO agent_loop_prefs (tenant_id, user_id, enabled, daily_limit, digest_enabled, digest_time, muted, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, now())
       ON CONFLICT (tenant_id, user_id) DO UPDATE SET enabled = EXCLUDED.enabled, daily_limit = EXCLUDED.daily_limit,
         digest_enabled = EXCLUDED.digest_enabled, digest_time = EXCLUDED.digest_time, muted = EXCLUDED.muted, updated_at = now()`,
      [tenantId, userId, n.enabled, n.daily_limit, n.digest_enabled, n.digest_time, JSON.stringify(n.muted ?? [])],
    );
  }

  // ── петли ──
  loop(tenantId: string, key: string): Promise<LoopRow | null> {
    return this.db.one<LoopRow>(`SELECT * FROM agent_loops WHERE tenant_id = $1 AND loop_key = $2`, [tenantId, key]);
  }
  loopById(id: string): Promise<LoopRow | null> {
    return this.db.one<LoopRow>(`SELECT * FROM agent_loops WHERE id = $1`, [id]);
  }
  async upsertLoop(i: { tenantId: string; key: string; loop: string | null; ownerId: string | null }): Promise<LoopRow> {
    return this.db.one<LoopRow>(
      `INSERT INTO agent_loops (tenant_id, loop_key, loop, owner_user_id) VALUES ($1, $2, $3, $4)
       ON CONFLICT (tenant_id, loop_key) DO UPDATE SET loop = COALESCE(EXCLUDED.loop, agent_loops.loop),
         owner_user_id = COALESCE(EXCLUDED.owner_user_id, agent_loops.owner_user_id), updated_at = now()
       RETURNING *`,
      [i.tenantId, i.key, i.loop, i.ownerId],
    ) as Promise<LoopRow>;
  }
  async bumpLoop(id: string, i: { remindAt: Date | null; text: string; source: unknown; buttons: unknown }): Promise<void> {
    await this.db.query(
      `UPDATE agent_loops SET messages = messages + 1, remind_at = $2, last_text = $3, source = $4::jsonb, buttons = $5::jsonb, updated_at = now() WHERE id = $1`,
      [id, i.remindAt, i.text, JSON.stringify(i.source ?? null), JSON.stringify(i.buttons ?? [])],
    );
  }
  async clearRemind(id: string): Promise<void> {
    await this.db.query(`UPDATE agent_loops SET remind_at = NULL, updated_at = now() WHERE id = $1`, [id]);
  }
  async closeLoop(id: string, reason: string, status: 'closed' | 'muted' = 'closed'): Promise<void> {
    await this.db.query(
      `UPDATE agent_loops SET status = $2, closed_at = now(), closed_reason = $3, remind_at = NULL, updated_at = now() WHERE id = $1 AND status = 'open'`,
      [id, status, reason.slice(0, 80)],
    );
  }
  /** Петли владельца, ждущие шага там, где он только что ответил (чат/задача): ответ закрывает петлю (ТЗ п. 20). */
  async closeByReply(tenantId: string, ownerId: string, whereKind: 'chat' | 'task', whereId: string, reason: string): Promise<number> {
    const r = await this.db.query(
      `UPDATE agent_loops l SET status = 'closed', closed_at = now(), closed_reason = $5, remind_at = NULL, updated_at = now()
        WHERE l.tenant_id = $1 AND l.owner_user_id = $2 AND l.status = 'open'
          AND (EXISTS (SELECT 1 FROM agent_loop_messages m WHERE m.loop_id = l.id AND m.where_kind = $3 AND m.where_id::text = $4)
               OR (l.source->>'whereKind' = $3 AND l.source->>'whereId' = $4))`,
      [tenantId, ownerId, whereKind, whereId, reason],
    );
    return r.rowCount ?? 0;
  }
  async closeByTask(tenantId: string, ownerId: string): Promise<number> {
    const r = await this.db.query(
      `UPDATE agent_loops SET status = 'closed', closed_at = now(), closed_reason = 'задача поставлена', remind_at = NULL, updated_at = now()
        WHERE tenant_id = $1 AND owner_user_id = $2 AND status = 'open' AND loop IN ('обещание', 'решение_без_задачи') AND created_at > now() - interval '2 days'`,
      [tenantId, ownerId],
    );
    return r.rowCount ?? 0;
  }
  dueReminders(): Promise<LoopRow[]> {
    return this.db.many<LoopRow>(
      `SELECT * FROM agent_loops WHERE status = 'open' AND remind_at IS NOT NULL AND remind_at <= now() ORDER BY remind_at LIMIT 50`,
    );
  }
  async loopReacted(loopId: string): Promise<boolean> {
    const r = await this.db.one<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM agent_loop_messages WHERE loop_id = $1 AND reaction IS NOT NULL) AS ok`, [loopId]);
    return !!r?.ok;
  }
  lastMessageOfLoop(loopId: string): Promise<MessageRow | null> {
    return this.db.one<MessageRow>(`SELECT * FROM agent_loop_messages WHERE loop_id = $1 AND sent_at IS NOT NULL ORDER BY id DESC LIMIT 1`, [loopId]);
  }

  // ── журнал ──
  async insertRun(i: RunInsert): Promise<string> {
    const r = await this.db.one<{ id: string }>(
      `INSERT INTO agent_loop_runs (tenant_id, source, event_ref, event_type, event_where, event_text, author_id, input, output_raw, output, action, loop, loop_key,
                                    confidence, why_silent, recipients, delivered, error, mode, ms, model, prompt_version, tokens_in, tokens_out, reason, cached_tokens, cache_hour_tokens)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,$12,$13,$14,$15,$16::jsonb,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27) RETURNING id::text`,
      [i.tenantId, i.source, i.eventRef ?? null, i.eventType ?? null, i.eventWhere ?? null, i.eventText?.slice(0, 2000) ?? null, i.authorId ?? null,
        i.input === undefined ? null : JSON.stringify(i.input), i.outputRaw?.slice(0, 20000) ?? null, i.output === undefined ? null : JSON.stringify(i.output),
        i.action ?? null, i.loop ?? null, i.loopKey ?? null, i.confidence ?? null, i.whySilent ?? null, i.recipients === undefined ? null : JSON.stringify(i.recipients),
        i.delivered, i.error?.slice(0, 1000) ?? null, i.mode ?? null, i.ms ?? null, i.model?.slice(0, 80) ?? null, i.promptVersion ?? null, i.tokensIn ?? null, i.tokensOut ?? null, i.reason ?? null, i.cachedTokens ?? null, i.cacheHourTokens ?? null],
    );
    return String(r?.id ?? '');
  }
  async setRunDelivery(id: string, delivered: string, error?: string | null, reason?: string | null): Promise<void> {
    await this.db.query(
      `UPDATE agent_loop_runs SET delivered = $2, error = COALESCE($3, error), reason = COALESCE($4, reason) WHERE id = $1`,
      [id, delivered, error ?? null, reason ?? null],
    );
  }
  /** #5618: что было по той же задаче и поводу за последние дни; строки без вызова модели не считаем. */
  saidRuns(tenantId: string, refPrefix: string, days: number): Promise<{ text: string | null; delivered: string; reason: string | null; at: Date }[]> {
    return this.db.many(
      `SELECT event_text AS text, delivered, reason, created_at AS at FROM agent_loop_runs
        WHERE tenant_id = $1 AND source = 'timer' AND created_at > now() - make_interval(days => $3::int) AND starts_with(event_ref, $2::text) AND tokens_in > 0`,
      [tenantId, refPrefix, days]);
  }
  /** #5703: с этого времени в задаче был комментарий человека или сменился этап. */
  async taskTouchedSince(tenantId: string, taskId: string, since: Date): Promise<boolean> {
    const r = await this.db.one<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM task_comments c WHERE c.tenant_id = $1 AND c.task_id = $2::bigint AND c.created_at > $3 AND NOT c.is_ai AND NOT c.is_system)
           OR EXISTS (SELECT 1 FROM task_status_transitions s WHERE s.tenant_id = $1 AND s.task_id = $2::bigint AND s.changed_at > $3) AS ok`, [tenantId, taskId, since]);
    return !!r?.ok;
  }
  // ── #5697: очередь событий по задачам ──
  async enqueue(tenantId: string, taskId: string, event: unknown): Promise<void> {
    await this.db.query(`INSERT INTO agent_loop_queue (tenant_id, task_id, event) VALUES ($1, $2, $3::jsonb)`, [tenantId, taskId, JSON.stringify(event)]);
  }
  dueQueue(quietMin: number, maxMin: number) {
    return this.db.many<{ tenant_id: string; task_id: string }>(
      `SELECT tenant_id::text, task_id::text FROM agent_loop_queue
        WHERE claimed_at IS NULL OR claimed_at < now() - interval '10 minutes'
        GROUP BY 1, 2
       HAVING max(created_at) <= now() - make_interval(mins => $1) OR min(created_at) <= now() - make_interval(mins => $2)
        ORDER BY min(created_at) LIMIT 40`, [quietMin, maxMin]);
  }
  /** Забрать события задачи. Взятое, но не разобранное (процесс остановили) через 10 минут снова в очереди. */
  claimQueue<T>(tenantId: string, taskId: string) {
    return this.db.many<{ id: string; event: T; created_at: Date }>(
      `UPDATE agent_loop_queue SET claimed_at = now()
        WHERE tenant_id = $1 AND task_id = $2 AND (claimed_at IS NULL OR claimed_at < now() - interval '10 minutes')
      RETURNING id::text, event, created_at`, [tenantId, taskId],
    ).then((rows) => rows.sort((a, b) => Number(a.id) - Number(b.id)));
  }
  async dropQueue(ids: string[]): Promise<void> {
    await this.db.query(`DELETE FROM agent_loop_queue WHERE id = ANY($1::bigint[])`, [ids]);
  }
  async paidRecently(tenantId: string, where: string, minutes: number): Promise<boolean> {
    return !!(await this.db.one<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM agent_loop_runs WHERE tenant_id = $1 AND event_where = $2 AND tokens_in > 0 AND created_at > now() - make_interval(mins => $3)) AS ok`, [tenantId, where, minutes]))?.ok;
  }
  /** Последнее платное обращение с этой версией инструкции — жива ли у поставщика её копия. */
  lastPaid(tenantId: string, promptVersion: number | null) {
    return this.db.one<{ at: Date; cached: number | null; hour: number | null }>(
      `SELECT created_at AS at, cached_tokens AS cached, cache_hour_tokens AS hour FROM agent_loop_runs
        WHERE tenant_id = $1 AND tokens_in > 0 AND prompt_version IS NOT DISTINCT FROM $2::int AND created_at > now() - interval '1 hour'
        ORDER BY id DESC LIMIT 1`, [tenantId, promptVersion]);
  }
  /** Консоль: расход помощника по дням (Москва) и сколько сообщений дошло до людей. */
  usageByDay(tenantId: string, days: number) {
    return this.db.many<{ day: string; model: string; calls: number; input: string; output: string; cached: string | null; hour: string | null; stored: number }>(
      `SELECT to_char(created_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD') AS day, model, count(*)::int AS calls,
              sum(coalesce(real_input_tokens, input_tokens))::bigint AS input, sum(coalesce(real_output_tokens, output_tokens))::bigint AS output,
              sum(cached_tokens)::bigint AS cached, sum(cache_hour_tokens)::bigint AS hour, sum(coalesce(cost_estimate, 0))::float8 AS stored
         FROM ai_usage WHERE tenant_id = $1 AND feature = 'agent_loops' AND NOT cache_hit AND created_at > now() - make_interval(days => $2)
        GROUP BY 1, 2`, [tenantId, days]);
  }
  sentByDay(tenantId: string, days: number) {
    return this.db.many<{ day: string; n: number }>(
      `SELECT to_char(sent_at AT TIME ZONE 'Europe/Moscow', 'YYYY-MM-DD') AS day, count(*)::int AS n
         FROM agent_loop_messages WHERE tenant_id = $1 AND sent_at > now() - make_interval(days => $2) GROUP BY 1`, [tenantId, days]);
  }
  async loopStatus(tenantId: string, key: string): Promise<string | null> {
    return (await this.db.one<{ status: string }>(`SELECT status FROM agent_loops WHERE tenant_id = $1 AND loop_key = $2 ORDER BY id DESC LIMIT 1`, [tenantId, key]))?.status ?? null;
  }
  async processed(tenantId: string, ref: string): Promise<boolean> {
    const r = await this.db.one<{ ok: boolean }>(`SELECT EXISTS (SELECT 1 FROM agent_loop_runs WHERE tenant_id = $1 AND event_ref = $2) AS ok`, [tenantId, ref]);
    return !!r?.ok;
  }
  journal(tenantId: string, f: { limit: number; action?: string | null; userId?: string | null; source?: string | null; from?: Date | null; to?: Date | null }) {
    return this.db.many<Record<string, unknown> & { id: string }>(
      `SELECT r.id::text, r.created_at, r.source, r.event_type, r.event_where, r.event_text, r.author_id::text, ua.full_name AS author_name,
              r.input, r.output_raw, r.output, r.action, r.loop, r.loop_key, r.confidence, r.why_silent, r.recipients, r.delivered, r.error, r.reason, r.mode,
              r.ms, r.model, r.prompt_version, r.tokens_in, r.tokens_out,
              (SELECT json_agg(json_build_object('id', m.id, 'user', u.full_name, 'kind', m.kind, 'where', m.where_kind, 'sentAt', m.sent_at,
                                                 'scheduledAt', m.scheduled_at, 'reaction', m.reaction))
                 FROM agent_loop_messages m LEFT JOIN users u ON u.id = m.user_id WHERE m.run_id = r.id) AS messages
         FROM agent_loop_runs r LEFT JOIN users ua ON ua.id = r.author_id
        WHERE r.tenant_id = $1
          AND ($2::text IS NULL OR r.action = $2 OR ($2 = 'error' AND r.error IS NOT NULL))
          AND ($3::bigint IS NULL OR r.author_id = $3 OR EXISTS (SELECT 1 FROM agent_loop_messages m WHERE m.run_id = r.id AND m.user_id = $3)
               OR r.recipients @> jsonb_build_array(jsonb_build_object('id', $3::text)))
          AND ($4::text IS NULL OR r.source = $4)
          AND ($5::timestamptz IS NULL OR r.created_at >= $5) AND ($6::timestamptz IS NULL OR r.created_at < $6)
        ORDER BY r.id DESC LIMIT $7`,
      [tenantId, f.action ?? null, f.userId ?? null, f.source ?? null, f.from ?? null, f.to ?? null, Math.min(200, Math.max(1, f.limit))],
    );
  }
  async stats(tenantId: string, days: number) {
    const r = await this.db.one<{ runs: string; sent: string; silent: string; errors: string; avg_ms: string | null; p95_ms: string | null; tokens: string }>(
      `SELECT count(*)::text AS runs,
              count(*) FILTER (WHERE delivered IN ('sent', 'queued', 'digest'))::text AS sent,
              count(*) FILTER (WHERE action IN ('none', 'close'))::text AS silent,
              count(*) FILTER (WHERE error IS NOT NULL)::text AS errors,
              round(avg(ms))::text AS avg_ms,
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY ms)::numeric)::text AS p95_ms,
              coalesce(sum(coalesce(tokens_in, 0) + coalesce(tokens_out, 0)), 0)::text AS tokens
         FROM agent_loop_runs WHERE tenant_id = $1 AND source <> 'sandbox' AND created_at > now() - make_interval(days => $2)`,
      [tenantId, days],
    );
    const feedback = await this.db.many<{ reaction: string; n: string }>(
      `SELECT reaction, count(*)::text AS n FROM agent_loop_messages WHERE tenant_id = $1 AND reaction IS NOT NULL AND created_at > now() - make_interval(days => $2) GROUP BY 1`,
      [tenantId, days],
    );
    return {
      days, runs: Number(r?.runs ?? 0), sent: Number(r?.sent ?? 0), silent: Number(r?.silent ?? 0), errors: Number(r?.errors ?? 0),
      avgMs: r?.avg_ms ? Number(r.avg_ms) : null, p95Ms: r?.p95_ms ? Number(r.p95_ms) : null, tokens: Number(r?.tokens ?? 0),
      feedback: Object.fromEntries(feedback.map((f) => [f.reaction, Number(f.n)])),
    };
  }

  // ── сообщения ──
  async insertMessage(i: {
    tenantId: string; runId: string | null; loopId: string | null; userId: string; kind: 'send' | 'remind' | 'digest'; whereKind: 'dm' | 'task' | 'chat';
    whereId: string | null; text: string; source: unknown; buttons: unknown[]; why: unknown; scheduledAt: Date | null;
  }): Promise<MessageRow> {
    return this.db.one<MessageRow>(
      `INSERT INTO agent_loop_messages (tenant_id, run_id, loop_id, user_id, kind, where_kind, where_id, text, source, buttons, why, scheduled_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10::jsonb,$11::jsonb,$12) RETURNING *`,
      [i.tenantId, i.runId, i.loopId, i.userId, i.kind, i.whereKind, i.whereId, i.text, JSON.stringify(i.source ?? null), JSON.stringify(i.buttons ?? []),
        JSON.stringify(i.why ?? null), i.scheduledAt],
    ) as Promise<MessageRow>;
  }
  async markSent(id: string, aiMessageId: string | null): Promise<void> {
    await this.db.query(`UPDATE agent_loop_messages SET sent_at = now(), ai_message_id = $2 WHERE id = $1`, [id, aiMessageId]);
  }
  message(id: string): Promise<MessageRow | null> {
    return this.db.one<MessageRow>(`SELECT * FROM agent_loop_messages WHERE id = $1`, [id]);
  }
  async setReaction(id: string, reaction: string): Promise<void> {
    await this.db.query(`UPDATE agent_loop_messages SET reaction = $2, reaction_at = now() WHERE id = $1`, [id, reaction]);
  }
  /** Что бот писал человеку за последние дни — в history детектора (чтобы не повторяться). */
  recentMessagesTo(tenantId: string, userId: string, since: Date, limit = 5) {
    return this.db.many<{ user_name: string; text: string; sent_at: Date | null; reaction: string | null; loop_id: string | null; loop_key: string | null; loop: string | null; messages: number | null; loop_status: string | null }>(
      `SELECT u.full_name AS user_name, m.text, m.sent_at, m.reaction, m.loop_id::text, l.loop_key, l.loop, l.messages, l.status AS loop_status
         FROM agent_loop_messages m JOIN users u ON u.id = m.user_id LEFT JOIN agent_loops l ON l.id = m.loop_id
        WHERE m.tenant_id = $1 AND m.user_id = $2 AND m.created_at >= $3 ORDER BY m.id DESC LIMIT $4`, [tenantId, userId, since, limit],
    );
  }
  async cancelMessage(id: string, reason: string): Promise<void> {
    await this.db.query(`UPDATE agent_loop_messages SET scheduled_at = NULL, why = coalesce(why, '{}'::jsonb) || jsonb_build_object('cancelled', $2::text) WHERE id = $1`, [id, reason]);
  }
  dueMessages(): Promise<MessageRow[]> {
    return this.db.many<MessageRow>(
      `SELECT * FROM agent_loop_messages WHERE sent_at IS NULL AND scheduled_at IS NOT NULL AND scheduled_at <= now() AND kind <> 'digest' ORDER BY scheduled_at LIMIT 50`,
    );
  }
  async sentSince(tenantId: string, userId: string, since: Date): Promise<number> {
    const r = await this.db.one<{ n: string }>(
      `SELECT count(*)::text AS n FROM agent_loop_messages WHERE tenant_id = $1 AND user_id = $2 AND kind IN ('send', 'remind') AND (sent_at >= $3 OR (sent_at IS NULL AND scheduled_at IS NOT NULL))`,
      [tenantId, userId, since],
    );
    return Number(r?.n ?? 0);
  }
  digestQueue(tenantId: string, userId: string): Promise<MessageRow[]> {
    return this.db.many<MessageRow>(
      `SELECT * FROM agent_loop_messages WHERE tenant_id = $1 AND user_id = $2 AND kind = 'digest' AND sent_at IS NULL ORDER BY id LIMIT 20`, [tenantId, userId],
    );
  }
  usersWithDigest(tenantId: string): Promise<{ user_id: string }[]> {
    return this.db.many<{ user_id: string }>(
      `SELECT DISTINCT user_id::text FROM agent_loop_messages WHERE tenant_id = $1 AND kind = 'digest' AND sent_at IS NULL`, [tenantId],
    );
  }
  async digestSentSince(tenantId: string, userId: string, since: Date): Promise<boolean> {
    const r = await this.db.one<{ ok: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM agent_loop_messages WHERE tenant_id = $1 AND user_id = $2 AND kind = 'digest' AND sent_at >= $3) AS ok`, [tenantId, userId, since],
    );
    return !!r?.ok;
  }
  async markDigestSent(ids: string[], aiMessageId: string | null): Promise<void> {
    if (!ids.length) return;
    await this.db.query(`UPDATE agent_loop_messages SET sent_at = now(), ai_message_id = $2 WHERE id = ANY($1::bigint[])`, [ids, aiMessageId]);
  }

  // ── контекст: люди, пространство ──
  people(tenantId: string): Promise<Person[]> {
    return this.db.many<Person>(
      `SELECT u.id::text, u.full_name AS name, r.code AS role, u.timezone, u.quiet_from, u.quiet_to, u.email
         FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND u.is_active ORDER BY u.id`, [tenantId],
    );
  }
  async tenant(tenantId: string) {
    const t = await this.db.one<{ name: string; timezone: string; is_platform: boolean; work_start: string | null; work_end: string | null; weekend_days: number[] | null }>(
      `SELECT t.name, t.timezone, t.is_platform, w.work_start::text, w.work_end::text, w.weekend_days
         FROM tenants t LEFT JOIN org_work_settings w ON w.tenant_id = t.id WHERE t.id = $1`, [tenantId],
    );
    return {
      name: t?.name ?? '', timezone: t?.timezone || 'Europe/Moscow', isPlatform: !!t?.is_platform,
      work: { start: (t?.work_start ?? '09:00').slice(0, 5), end: (t?.work_end ?? '18:00').slice(0, 5), weekendDays: t?.weekend_days ?? [0, 6] },
    };
  }
  async owner(tenantId: string): Promise<{ id: string; name: string } | null> {
    return this.db.one<{ id: string; name: string }>(
      `SELECT u.id::text, u.full_name AS name FROM users u JOIN roles r ON r.id = u.role_id WHERE u.tenant_id = $1 AND r.code = 'owner' AND u.is_active ORDER BY u.id LIMIT 1`, [tenantId],
    );
  }
  /** Кому в этом проекте обычно ставят задачи (3 и больше за 30 дней) — вместо вопроса «кому поручить». */
  async defaultAssignee(tenantId: string, projectId: string | null): Promise<{ id: string; name: string; n: number } | null> {
    if (!projectId) return null;
    const r = await this.db.one<{ id: string; name: string; n: string }>(
      `SELECT u.id::text, u.full_name AS name, count(*)::text AS n FROM tasks t JOIN users u ON u.id = t.assignee_id
        WHERE t.tenant_id = $1 AND t.project_id = $2 AND t.deleted_at IS NULL AND t.created_at > now() - interval '30 days'
        GROUP BY u.id, u.full_name ORDER BY count(*) DESC LIMIT 1`, [tenantId, projectId],
    );
    return r && Number(r.n) >= 3 ? { id: r.id, name: r.name, n: Number(r.n) } : null;
  }

  // ── контекст: чат ──
  chat(tenantId: string, chatId: string) {
    return this.db.one<{ id: string; kind: string; title: string | null; project_id: string | null; linked_project_id: string | null }>(
      `SELECT id::text, kind, title, project_id::text, linked_project_id::text FROM chats WHERE tenant_id = $1 AND id = $2`, [tenantId, chatId],
    );
  }
  chatMembers(tenantId: string, chatId: string): Promise<{ id: string; name: string; role: string }[]> {
    return this.db.many<{ id: string; name: string; role: string }>(
      `SELECT u.id::text, u.full_name AS name, r.code AS role FROM chat_members m JOIN users u ON u.id = m.user_id JOIN roles r ON r.id = u.role_id
        WHERE m.tenant_id = $1 AND m.chat_id = $2 AND u.is_active ORDER BY u.id`, [tenantId, chatId],
    );
  }
  chatHistory(tenantId: string, chatId: string, beforeId: string | null, limit = 30) {
    return this.db.many<{ id: string; author: string | null; author_id: string | null; body: string; created_at: Date; is_ai: boolean; has_file: boolean }>(
      `SELECT m.id::text, u.full_name AS author, m.author_id::text, m.body, m.created_at, m.is_ai, (m.file_id IS NOT NULL) AS has_file
         FROM chat_messages m LEFT JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND m.chat_id = $2 AND m.deleted_at IS NULL AND ($3::bigint IS NULL OR m.id < $3)
        ORDER BY m.id DESC LIMIT $4`, [tenantId, chatId, beforeId, limit],
    ).then((rows) => rows.reverse());
  }

  // ── контекст: задача ──
  task(tenantId: string, taskId: string) {
    return this.db.one<{
      id: string; title: string; description: string | null; status: string; column: string | null; stage: string | null; project_id: string; project: string | null;
      assignee_id: string | null; assignee: string | null; creator_id: string | null; creator: string | null; reviewer_id: string | null;
      deadline_at: Date | null; created_at: Date; updated_at: Date; closed_at: Date | null; submitted_at: Date | null; approval_state: string; priority: string;
    }>(
      `SELECT t.id::text, t.title, t.description, t.status, c.name AS column, c.stage_type AS stage, t.project_id::text, p.name AS project,
              t.assignee_id::text, ua.full_name AS assignee, t.created_by::text AS creator_id, uc.full_name AS creator, t.reviewer_id::text,
              t.deadline_at, t.created_at, t.updated_at, t.closed_at, t.submitted_at, t.approval_state, t.priority
         FROM tasks t LEFT JOIN board_columns c ON c.id = t.column_id LEFT JOIN projects p ON p.id = t.project_id
         LEFT JOIN users ua ON ua.id = t.assignee_id LEFT JOIN users uc ON uc.id = t.created_by
        WHERE t.tenant_id = $1 AND t.id = $2 AND t.deleted_at IS NULL`, [tenantId, taskId],
    );
  }
  taskComments(tenantId: string, taskId: string, limit = 10) {
    return this.db.many<{ id: string; author: string | null; author_id: string; body: string; created_at: Date; is_ai: boolean; files: string[] | null }>(
      `SELECT c.id::text, u.full_name AS author, c.author_id::text, c.body, c.created_at, c.is_ai,
              (SELECT array_agg(f.file_name) FROM task_comment_files cf JOIN files f ON f.id = cf.file_id WHERE cf.comment_id = c.id) AS files
         FROM task_comments c LEFT JOIN users u ON u.id = c.author_id
        WHERE c.tenant_id = $1 AND c.task_id = $2 ORDER BY c.id DESC LIMIT $3`, [tenantId, taskId, limit],
    ).then((rows) => rows.reverse());
  }
  async insertAiComment(tenantId: string, taskId: string, authorId: string, body: string): Promise<string | null> {
    const r = await this.db.one<{ id: string }>(
      `INSERT INTO task_comments (tenant_id, task_id, author_id, body, is_client_visible, is_ai) VALUES ($1,$2,$3,$4,FALSE,TRUE) RETURNING id::text`,
      [tenantId, taskId, authorId, body.slice(0, 8000)],
    );
    return r?.id ?? null;
  }

  // ── контекст: встречи ──
  meeting(tenantId: string, meetingId: string) {
    return this.db.one<{ id: string; title: string; happened_at: Date | null; project_id: string | null; chat_id: string | null; created_by: string | null }>(
      `SELECT id::text, title, happened_at, project_id::text, chat_id::text, created_by::text FROM meetings WHERE tenant_id = $1 AND id = $2`, [tenantId, meetingId],
    );
  }
  meetingSummary(tenantId: string, meetingId: string) {
    return this.db.one<{ summary: string; decisions: unknown[]; questions: unknown[] | null }>(
      `SELECT summary, decisions, questions FROM meeting_summaries WHERE tenant_id = $1 AND meeting_id = $2`, [tenantId, meetingId],
    );
  }
  meetingDrafts(tenantId: string, meetingId: string) {
    return this.db.many<{ id: string; title: string; assignee_id: string | null; assignee: string | null; assignee_hint: string | null; deadline_at: Date | null; quote: string | null; status: string; task_id: string | null }>(
      `SELECT d.id::text, d.title, d.assignee_id::text, u.full_name AS assignee, d.assignee_hint, d.deadline_at, d.quote, d.status, d.task_id::text
         FROM meeting_task_drafts d LEFT JOIN users u ON u.id = d.assignee_id WHERE d.tenant_id = $1 AND d.meeting_id = $2 ORDER BY d.id`, [tenantId, meetingId],
    );
  }
  recentDecisions(tenantId: string, projectId: string | null, days = 14) {
    return this.db.many<{ meeting_id: string; title: string; happened_at: Date | null; decisions: unknown[] }>(
      `SELECT m.id::text AS meeting_id, m.title, m.happened_at, s.decisions FROM meetings m JOIN meeting_summaries s ON s.meeting_id = m.id
        WHERE m.tenant_id = $1 AND ($2::bigint IS NULL OR m.project_id = $2) AND m.created_at > now() - make_interval(days => $3)
        ORDER BY m.created_at DESC LIMIT 3`, [tenantId, projectId, days],
    );
  }

  // ── таймеры ──
  /** Вопрос человеку без ответа: сообщение с «?» в личном или групповом чате, после которого никто другой не писал. */
  unansweredQuestions(tenantId: string, minAgeMin: number, maxAgeHours: number) {
    return this.db.many<{ id: string; chat_id: string; chat_kind: string; chat_title: string | null; author_id: string; author: string; body: string; created_at: Date }>(
      `SELECT m.id::text, m.chat_id::text, c.kind AS chat_kind, c.title AS chat_title, m.author_id::text, u.full_name AS author, m.body, m.created_at
         FROM chat_messages m JOIN chats c ON c.id = m.chat_id JOIN users u ON u.id = m.author_id
        WHERE m.tenant_id = $1 AND m.deleted_at IS NULL AND NOT m.is_ai AND c.kind IN ('dm', 'group', 'project')
          AND (position('?' in regexp_replace(m.body, 'https?://[^[:space:]]+', '', 'g')) > 0 OR m.body ~ '(^|[[:space:](])@[[:alnum:]_]') AND length(m.body) >= 8
          AND m.created_at < now() - make_interval(mins => $2) AND m.created_at > now() - make_interval(hours => $3)
          AND NOT EXISTS (SELECT 1 FROM chat_messages r WHERE r.chat_id = m.chat_id AND r.id > m.id AND r.deleted_at IS NULL AND r.author_id IS DISTINCT FROM m.author_id)
          AND NOT EXISTS (SELECT 1 FROM agent_loop_runs x WHERE x.tenant_id = $1 AND x.event_ref = 'q:' || m.id::text)
        ORDER BY m.id DESC LIMIT 10`, [tenantId, minAgeMin, maxAgeHours],
    );
  }
  /**
   * #5191 п. 8: вопрос или @-упоминание в комментарии задачи без ответа другого человека
   * дольше часа — событие для детектора (qc:<комментарий>); свежие он не видит.
   */
  unansweredTaskComments(tenantId: string, minAgeMin: number, maxAgeHours: number) {
    return this.db.many<{ id: string; task_id: string; title: string; project_id: string; author_id: string; body: string }>(
      `SELECT c.id::text, c.task_id::text, t.title, t.project_id::text, c.author_id::text, c.body
         FROM task_comments c JOIN tasks t ON t.id = c.task_id
        WHERE c.tenant_id = $1 AND NOT c.is_ai AND c.author_id IS NOT NULL AND t.deleted_at IS NULL AND t.closed_at IS NULL
          AND (position('?' in regexp_replace(c.body, 'https?://[^[:space:]]+', '', 'g')) > 0 OR c.body ~ '(^|[[:space:](])@[[:alnum:]_]') AND length(c.body) >= 8
          AND c.created_at < now() - make_interval(mins => $2) AND c.created_at > now() - make_interval(hours => $3)
          AND NOT EXISTS (SELECT 1 FROM task_comments r WHERE r.task_id = c.task_id AND r.id > c.id AND NOT r.is_ai AND r.author_id IS DISTINCT FROM c.author_id)
          AND NOT EXISTS (SELECT 1 FROM agent_loop_runs x WHERE x.tenant_id = $1 AND x.event_ref = 'qc:' || c.id::text)
        ORDER BY c.id DESC LIMIT 10`, [tenantId, minAgeMin, maxAgeHours],
    );
  }
  overdueTasks(tenantId: string, day: string) {
    return this.db.many<{ id: string; title: string; assignee_id: string | null; assignee: string | null; deadline_at: Date; project_id: string }>(
      `SELECT t.id::text, t.title, t.assignee_id::text, u.full_name AS assignee, t.deadline_at, t.project_id::text
         FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.deadline_at IS NOT NULL AND t.deadline_at < now()
          AND t.deadline_at > now() - interval '14 days' AND t.updated_at < now() - interval '2 hours'
          -- #5703: сдана и ждёт приёмки — это не «просрочено, движения нет», о ней скажет stuckReview
          AND NOT (COALESCE(t.approval_state, '') = 'pending' AND t.submitted_at IS NOT NULL)
          AND NOT EXISTS (SELECT 1 FROM agent_loop_runs x WHERE x.tenant_id = $1 AND x.event_ref = 'overdue:' || t.id::text || ':' || $2)
        ORDER BY t.deadline_at LIMIT 10`, [tenantId, day],
    );
  }
  stuckReview(tenantId: string, day: string) {
    return this.db.many<{ id: string; title: string; assignee_id: string | null; assignee: string | null; creator_id: string | null; reviewer_id: string | null; submitted_at: Date; project_id: string }>(
      `SELECT t.id::text, t.title, t.assignee_id::text, u.full_name AS assignee, t.created_by::text AS creator_id, t.reviewer_id::text, t.submitted_at, t.project_id::text
         FROM tasks t LEFT JOIN users u ON u.id = t.assignee_id
        WHERE t.tenant_id = $1 AND t.deleted_at IS NULL AND t.closed_at IS NULL AND t.approval_state = 'pending'
          AND t.submitted_at IS NOT NULL AND t.submitted_at < now() - interval '24 hours'
          AND NOT EXISTS (SELECT 1 FROM agent_loop_runs x WHERE x.tenant_id = $1 AND x.event_ref = 'review:' || t.id::text || ':' || $2)
        ORDER BY t.submitted_at LIMIT 10`, [tenantId, day],
    );
  }

  // ── личный чат с QEVO-ботом: один разговор «Фоновый помощник» на человека ──
  async loopSession(tenantId: string, userId: string): Promise<string> {
    const r = await this.db.one<{ id: string }>(
      `SELECT id::text FROM ai_sessions WHERE tenant_id = $1 AND user_id = $2 AND context_entity_type = 'loops' ORDER BY id DESC LIMIT 1`, [tenantId, userId],
    );
    if (r) return r.id;
    const c = await this.db.one<{ id: string }>(
      `INSERT INTO ai_sessions (tenant_id, user_id, title, context_entity_type, context_entity_id) VALUES ($1, $2, 'Фоновый помощник', 'loops', NULL) RETURNING id::text`,
      [tenantId, userId],
    );
    return String(c?.id);
  }
  async touchSession(id: string): Promise<void> {
    await this.db.query(`UPDATE ai_sessions SET updated_at = now() WHERE id = $1`, [id]);
  }
}
