import { Injectable } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import type { ChainFacts, ChainMessage } from './tg-chain-rules';

export interface Candidate extends ChainFacts { userId: string; tenantId: string }

@Injectable()
export class TgChainRepository {
  constructor(private readonly db: DbService) {}

  /**
   * Кто в цепочке: сам зарегистрировался и подключил бота. Начинаем только с тех, кто подключил
   * его за последний час, — давним пользователям ничего не уходит. Отвязал бота (строки привязки
   * нет) или попросил не писать — в выборку не попадает.
   */
  async candidates(): Promise<Candidate[]> {
    const rows = await this.db.many<any>(
      `SELECT u.id::text AS user_id, t.id::text AS tenant_id,
              CASE WHEN u.full_name = split_part(u.email, '@', 1) THEN NULL ELSE u.full_name END AS name,
              ta.linked_at, COALESCE(m.steps, '{}') AS steps, m.last_sent_at,
              (ac.email_verified_at IS NOT NULL OR ac.email LIKE '%@users.qevo.one') AS verified,
              (u.last_seen_at IS NOT NULL OR EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.user_id = u.id)) AS logged_in,
              (t.name <> 'Моё пространство' OR a.team_created_at IS NOT NULL) AS named,
              (EXISTS (SELECT 1 FROM invites i WHERE i.tenant_id = t.id)
               OR (SELECT count(*) FROM users x JOIN roles xr ON xr.id = x.role_id WHERE x.tenant_id = t.id AND x.is_active AND xr.code <> 'client') > 1) AS colleague,
              EXISTS (SELECT 1 FROM tasks x JOIN projects pr ON pr.id = x.project_id WHERE x.tenant_id = t.id AND NOT pr.is_demo AND x.deleted_at IS NULL) AS first_task,
              (ro.code = 'owner') AS owner,
              COALESCE(s.trial_ends_at, t.trial_ends_at) AS trial_ends_at,
              (s.current_period_end IS NOT NULL OR COALESCE(s.complimentary, FALSE)) AS paid,
              (SELECT min(p.paid_at) FROM billing_payments p WHERE p.tenant_id = t.id AND p.status = 'succeeded' AND NOT p.is_test) AS first_paid_at
         FROM signup_attribution a
         JOIN users u ON u.id = a.user_id AND u.is_active
         JOIN roles ro ON ro.id = u.role_id
         JOIN tenants t ON t.id = u.tenant_id AND NOT t.is_platform
         JOIN accounts ac ON ac.id = a.account_id
         JOIN telegram_accounts ta ON ta.user_id = u.id AND ta.tenant_id = u.tenant_id
         LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
         LEFT JOIN LATERAL (SELECT array_agg(c.step::text) AS steps, max(c.sent_at) AS last_sent_at, bool_or(c.status = 'pending') AS waiting
                              FROM tg_chain_messages c WHERE c.user_id = u.id) m ON TRUE
        WHERE NOT EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = u.id)
          AND NOT COALESCE(m.waiting, FALSE)
          AND ('t1' = ANY(COALESCE(m.steps, '{}')) OR ta.linked_at > now() - interval '1 hour')
        ORDER BY u.id`);
    const d = (v: unknown) => (v ? new Date(v as string) : null);
    return rows.map((r) => ({
      userId: r.user_id, tenantId: r.tenant_id, name: r.name, linkedAt: new Date(r.linked_at), steps: r.steps, lastSentAt: d(r.last_sent_at),
      verified: r.verified, loggedIn: r.logged_in, named: r.named, colleague: r.colleague, firstTask: r.first_task, owner: r.owner,
      trialEndsAt: d(r.trial_ends_at), paid: r.paid, firstPaidAt: d(r.first_paid_at),
    }));
  }

  async enqueue(c: { tenantId: string; userId: string }, m: ChainMessage): Promise<void> {
    await this.db.query(
      `INSERT INTO tg_chain_messages (tenant_id, user_id, step, variant, body) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (user_id, step) DO NOTHING`,
      [c.tenantId, c.userId, m.step, m.variant, m.text]);
  }

  /** Взять к отправке; бронь на 2 минуты. chat — null, если бота уже отвязали. */
  claim(): Promise<{ id: string; user_id: string; body: string; attempts: number; chat: string | null; stopped: boolean }[]> {
    return this.db.many(
      `UPDATE tg_chain_messages m SET attempts = m.attempts + 1, next_attempt_at = now() + interval '2 minutes'
        WHERE m.id IN (SELECT id FROM tg_chain_messages WHERE status = 'pending' AND next_attempt_at <= now() ORDER BY id LIMIT 20 FOR UPDATE SKIP LOCKED)
        RETURNING m.id::text, m.user_id::text, m.body, m.attempts,
                  (SELECT ta.telegram_user_id::text FROM telegram_accounts ta WHERE ta.user_id = m.user_id AND ta.tenant_id = m.tenant_id) AS chat,
                  EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = m.user_id) AS stopped`);
  }

  async sent(id: string): Promise<void> {
    await this.db.query(`UPDATE tg_chain_messages SET status = 'done', sent_at = now(), last_error = NULL WHERE id = $1`, [id]);
  }

  /** wait — секунд до повтора; null — больше не пробуем. */
  async failed(id: string, why: string, wait: number | null): Promise<void> {
    await this.db.query(
      `UPDATE tg_chain_messages SET last_error = $2, status = CASE WHEN $3::int IS NULL THEN 'error' ELSE 'pending' END,
              next_attempt_at = now() + make_interval(secs => COALESCE($3::int, 0)) WHERE id = $1`, [id, why.slice(0, 300), wait]);
  }

  async stop(userId: string, reason: 'asked' | 'blocked'): Promise<void> {
    await this.db.query(`INSERT INTO tg_chain_stops (user_id, reason) VALUES ($1, $2) ON CONFLICT DO NOTHING`, [userId, reason]);
  }

  /** Последнее сообщение цепочки человеку этого чата: ждём ли на него ответ. */
  lastSent(chatId: string): Promise<{ id: string; user_id: string; tenant_id: string; step: string; first: boolean; waiting: boolean; stopped: boolean } | null> {
    return this.db.one(
      `SELECT m.id::text, m.user_id::text, m.tenant_id::text, m.step, m.replied_at IS NULL AS first,
              (m.sent_at > now() - interval '7 days' AND (m.replied_at IS NULL OR m.replied_at > now() - interval '30 minutes')) AS waiting,
              EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = m.user_id) AS stopped
         FROM telegram_accounts ta JOIN tg_chain_messages m ON m.user_id = ta.user_id AND m.status = 'done'
        WHERE ta.telegram_user_id = $1::bigint ORDER BY m.sent_at DESC LIMIT 1`, [chatId]);
  }

  async replied(id: string): Promise<void> {
    await this.db.query(`UPDATE tg_chain_messages SET replied_at = now() WHERE id = $1`, [id]);
  }
}
