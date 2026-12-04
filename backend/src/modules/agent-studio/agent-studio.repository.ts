import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';

export interface AgentTokenRow {
  id: string; account_id: string; account_name: string | null; name: string; token_hint: string;
  created_at: Date; expires_at: Date | null; last_used_at: Date | null; revoked_at: Date | null;
}
export interface TokenAuthRow {
  token_id: string; account_id: string; email: string; full_name: string; roles: string[]; status: string;
  expires_at: Date | null; revoked_at: Date | null;
}
export interface TraceRow {
  id: string; session_id: string; created_at: Date; answer: string; trace: unknown; question: string | null;
  user_id: string; user_name: string | null; vote: number | null; reason: string | null; comment: string | null;
}

/** #5127: данные «Обучения агента». Тексты — только из пространства платформы (песочницы). */
@Injectable()
export class AgentStudioRepository {
  constructor(private readonly db: DbService) {}

  async platformTenantId(): Promise<string | null> {
    const r = await this.db.one<{ id: string }>(`SELECT id::text FROM tenants WHERE is_platform LIMIT 1`);
    return r?.id ?? null;
  }

  sandboxUser(tenantId: string, email: string) {
    return this.db.one<{ id: string; role: string; full_name: string }>(
      `SELECT u.id::text, r.code AS role, u.full_name FROM users u JOIN roles r ON r.id = u.role_id
        WHERE u.tenant_id = $1 AND lower(u.email) = lower($2) AND u.is_active ORDER BY u.id LIMIT 1`,
      [tenantId, email],
    );
  }

  // ── ключи ──
  tokens(): Promise<AgentTokenRow[]> {
    return this.db.many<AgentTokenRow>(
      `SELECT t.id::text, t.account_id::text, a.full_name AS account_name, t.name, t.token_hint, t.created_at, t.expires_at, t.last_used_at, t.revoked_at
         FROM pc_agent_tokens t LEFT JOIN pc_accounts a ON a.id = t.account_id
        ORDER BY (t.revoked_at IS NULL) DESC, t.created_at DESC LIMIT 50`,
    );
  }
  async activeTokens(): Promise<number> {
    const r = await this.db.one<{ n: string }>(`SELECT count(*)::text AS n FROM pc_agent_tokens WHERE revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`);
    return Number(r?.n ?? 0);
  }
  insertToken(i: { accountId: string; name: string; hash: string; hint: string; days: number | null }) {
    return this.db.one<{ id: string; expires_at: Date | null }>(
      `INSERT INTO pc_agent_tokens (account_id, name, token_hash, token_hint, expires_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $5::int IS NULL THEN NULL ELSE now() + make_interval(days => $5::int) END)
       RETURNING id::text, expires_at`,
      [i.accountId, i.name, i.hash, i.hint, i.days],
    );
  }
  async revokeToken(id: string): Promise<boolean> {
    const r = await this.db.query(`UPDATE pc_agent_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
    return !!r.rowCount;
  }
  tokenAuth(hash: string) {
    return this.db.one<TokenAuthRow>(
      `SELECT t.id::text AS token_id, a.id::text AS account_id, a.email, a.full_name, a.roles, a.status, t.expires_at, t.revoked_at
         FROM pc_agent_tokens t JOIN pc_accounts a ON a.id = t.account_id WHERE t.token_hash = $1`,
      [hash],
    );
  }
  touchToken(id: string) {
    return this.db.query(`UPDATE pc_agent_tokens SET last_used_at = now() WHERE id = $1`, [id]);
  }

  // ── промпты: сколько компаний завели свою копию ──
  overrideCounts() {
    return this.db.many<{ key: string; n: string }>(
      `SELECT key, count(*)::text AS n FROM prompt_templates WHERE tenant_id IS NOT NULL GROUP BY key`,
    );
  }
  async tenantsTotal(): Promise<number> {
    const r = await this.db.one<{ n: string }>(`SELECT count(*)::text AS n FROM tenants`);
    return Number(r?.n ?? 0);
  }

  // ── журнал песочницы: вопрос, ответ, след, оценка ──
  traces(tenantId: string, limit: number): Promise<TraceRow[]> {
    return this.db.many<TraceRow>(
      `SELECT m.id::text, m.session_id::text, m.created_at, m.content AS answer, m.trace,
              (SELECT q.content FROM ai_messages q WHERE q.session_id = m.session_id AND q.role = 'user' AND q.id < m.id ORDER BY q.id DESC LIMIT 1) AS question,
              s.user_id::text, u.full_name AS user_name,
              f.vote, f.reason, f.comment
         FROM ai_messages m
         JOIN ai_sessions s ON s.id = m.session_id
         LEFT JOIN users u ON u.id = s.user_id
         LEFT JOIN LATERAL (SELECT vote, reason, comment FROM ai_feedback f WHERE f.message_id = m.id ORDER BY f.id DESC LIMIT 1) f ON true
        WHERE m.tenant_id = $1 AND m.role = 'assistant' AND m.trace IS NOT NULL
        ORDER BY m.id DESC LIMIT $2`,
      [tenantId, limit],
    );
  }

  /** Сводка по всем компаниям — только числа, без текстов. */
  async stats(days: number) {
    const [totals, paths, tools, votes, usage] = await Promise.all([
      this.db.one<{ answers: string; tenants: string; avg_ms: string | null }>(
        `SELECT count(*)::text AS answers, count(DISTINCT tenant_id)::text AS tenants, round(avg((trace->>'ms')::numeric))::text AS avg_ms
           FROM ai_messages WHERE role = 'assistant' AND trace IS NOT NULL AND created_at > now() - make_interval(days => $1)`, [days]),
      this.db.many<{ path: string; n: string }>(
        `SELECT trace->>'path' AS path, count(*)::text AS n FROM ai_messages
          WHERE role = 'assistant' AND trace IS NOT NULL AND created_at > now() - make_interval(days => $1) GROUP BY 1`, [days]),
      this.db.many<{ tool: string; n: string; avg_ms: string | null; empty: string }>(
        `SELECT t->>'tool' AS tool, count(*)::text AS n, round(avg((t->>'ms')::numeric))::text AS avg_ms,
                count(*) FILTER (WHERE coalesce((t->>'chars')::int, 0) = 0)::text AS empty
           FROM ai_messages m, jsonb_array_elements(m.trace->'tools') t
          WHERE m.role = 'assistant' AND m.trace IS NOT NULL AND m.created_at > now() - make_interval(days => $1)
          GROUP BY 1 ORDER BY count(*) DESC LIMIT 20`, [days]),
      this.db.many<{ vote: number; reason: string | null; n: string }>(
        `SELECT vote, reason, count(*)::text AS n FROM ai_feedback WHERE created_at > now() - make_interval(days => $1) GROUP BY 1, 2 ORDER BY 1, 3 DESC`, [days]),
      this.db.many<{ feature: string; calls: string; input_tokens: string; output_tokens: string }>(
        `SELECT feature, count(*)::text AS calls, sum(input_tokens)::text AS input_tokens, sum(output_tokens)::text AS output_tokens
           FROM ai_usage WHERE feature LIKE 'anthill_%' AND created_at > now() - make_interval(days => $1) GROUP BY 1 ORDER BY 1`, [days]),
    ]);
    return {
      days,
      answers: Number(totals?.answers ?? 0), tenants: Number(totals?.tenants ?? 0), avgMs: totals?.avg_ms ? Number(totals.avg_ms) : null,
      byPath: Object.fromEntries(paths.map((p) => [p.path ?? '?', Number(p.n)])),
      tools: tools.map((t) => ({ tool: t.tool, calls: Number(t.n), avgMs: t.avg_ms ? Number(t.avg_ms) : null, empty: Number(t.empty) })),
      votes: votes.map((v) => ({ vote: Number(v.vote), reason: v.reason, n: Number(v.n) })),
      usage: usage.map((u) => ({ feature: u.feature, calls: Number(u.calls), inputTokens: Number(u.input_tokens), outputTokens: Number(u.output_tokens) })),
    };
  }
}
