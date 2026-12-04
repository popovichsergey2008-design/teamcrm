import { Injectable, Logger } from '@nestjs/common';
import { AuthUser, RoleCode } from '../../common/auth/jwt.types';
import { AppException } from '../../common/http/app-exception';
import { DbService } from '../../database/db.service';
import { hashToken, MAX_ACTIVE_TOKENS, newToken, SCOPE_DENIED, scopeAllows, validName } from './api-token-rules';

export interface ApiTokenRow {
  id: string; name: string; token_hint: string; scope: string; user_id: string; user_name: string | null;
  created_at: Date; expires_at: Date | null; last_used_at: Date | null; revoked_at: Date | null;
}

/**
 * #5127: ключи доступа по API. Выдаёт владелец; ключ действует от имени выдавшего,
 * в области «bot» (см. api-token-rules). Хранится только хэш.
 */
@Injectable()
export class ApiTokensService {
  private readonly log = new Logger('ApiTokens');
  /** Чтобы не писать last_used_at на каждый запрос: раз в минуту на ключ. */
  private readonly touched = new Map<string, number>();

  constructor(private readonly db: DbService) {}

  list(tenantId: string): Promise<ApiTokenRow[]> {
    return this.db.many<ApiTokenRow>(
      `SELECT t.id::text, t.name, t.token_hint, t.scope, t.user_id::text, u.full_name AS user_name,
              t.created_at, t.expires_at, t.last_used_at, t.revoked_at
         FROM api_tokens t LEFT JOIN users u ON u.id = t.user_id
        WHERE t.tenant_id = $1
        ORDER BY (t.revoked_at IS NULL) DESC, t.created_at DESC
        LIMIT 50`,
      [tenantId],
    );
  }

  async create(tenantId: string, actor: AuthUser, input: { name: unknown; days?: unknown }) {
    const name = validName(input.name);
    if (!name) throw AppException.validation('Назовите ключ: от 2 до 120 знаков (например, «Claude Бориса»)');
    const days = input.days === undefined || input.days === null || input.days === '' ? null : Number(input.days);
    if (days !== null && (!Number.isInteger(days) || days < 1 || days > 365)) throw AppException.validation('Срок ключа — от 1 до 365 дней или без срока');
    const active = await this.db.one<{ n: string }>(
      `SELECT count(*)::text AS n FROM api_tokens WHERE tenant_id = $1 AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > now())`,
      [tenantId],
    );
    if (Number(active?.n ?? 0) >= MAX_ACTIVE_TOKENS) throw AppException.conflict(`Живых ключей уже ${MAX_ACTIVE_TOKENS} — отзовите ненужный`);
    const t = newToken();
    const row = await this.db.one<{ id: string; expires_at: Date | null }>(
      `INSERT INTO api_tokens (tenant_id, user_id, created_by, name, token_hash, token_hint, scope, expires_at)
       VALUES ($1, $2, $2, $3, $4, $5, 'bot', CASE WHEN $6::int IS NULL THEN NULL ELSE now() + make_interval(days => $6::int) END)
       RETURNING id::text, expires_at`,
      [tenantId, actor.userId, name, t.hash, t.hint, days],
    );
    await this.audit(tenantId, actor.userId, 'api_token.created', row!.id);
    // сам ключ — только здесь и один раз
    return { id: row!.id, name, token: t.token, hint: t.hint, expiresAt: row!.expires_at };
  }

  async revoke(tenantId: string, actor: AuthUser, id: string) {
    const r = await this.db.query(
      `UPDATE api_tokens SET revoked_at = now() WHERE tenant_id = $1 AND id = $2 AND revoked_at IS NULL`,
      [tenantId, id],
    );
    if (!r.rowCount) throw AppException.notFound('Ключ не найден или уже отозван');
    await this.audit(tenantId, actor.userId, 'api_token.revoked', id);
    return { ok: true };
  }

  /**
   * Ключ из заголовка → пользователь для запроса. null — ключа нет / отозван / истёк /
   * сотрудник выключен; вне области — 403 с объяснением границы.
   */
  async resolve(token: string, method: string, url: string): Promise<AuthUser | null> {
    const row = await this.db.one<{
      id: string; tenant_id: string; user_id: string; scope: string; email: string; role: RoleCode; is_active: boolean;
      expires_at: Date | null; revoked_at: Date | null;
    }>(
      `SELECT t.id::text, t.tenant_id::text, t.user_id::text, t.scope, t.expires_at, t.revoked_at,
              u.email, u.is_active, r.code AS role
         FROM api_tokens t JOIN users u ON u.id = t.user_id JOIN roles r ON r.id = u.role_id
        WHERE t.token_hash = $1`,
      [hashToken(token)],
    );
    if (!row || row.revoked_at || !row.is_active) return null;
    if (row.expires_at && row.expires_at.getTime() <= Date.now()) return null;
    if (!scopeAllows(row.scope, method, url)) throw AppException.forbidden(SCOPE_DENIED);
    this.touch(row.id);
    return { userId: row.user_id, tenantId: row.tenant_id, role: row.role, email: row.email, sessionId: `pat:${row.id}` };
  }

  private touch(id: string): void {
    const now = Date.now();
    if ((this.touched.get(id) ?? 0) > now - 60_000) return;
    this.touched.set(id, now);
    void this.db.query(`UPDATE api_tokens SET last_used_at = now() WHERE id = $1`, [id]).catch((e: Error) => this.log.warn(`last_used_at: ${e.message}`));
  }

  private async audit(tenantId: string, actorId: string, event: string, id: string): Promise<void> {
    await this.db.query(
      `INSERT INTO security_audit (tenant_id, actor_user_id, event_type, resource_type, resource_id) VALUES ($1, $2, $3, 'api_token', $4)`,
      [tenantId, actorId, event, id],
    ).catch((e: Error) => this.log.warn(`журнал: ${e.message}`));
  }
}
