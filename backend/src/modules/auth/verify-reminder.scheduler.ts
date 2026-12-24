import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { serverIsEn } from '../../common/time/human';
import { AccountSecurityService } from './account-security.service';
import { NOT_TEST } from './welcome-letters.scheduler';

const TICK_MS = 60_000;

/** Человека ещё можно тревожить: новая регистрация, не тестовая, без «Ответил» / «Не писать». */
const CAN_WRITE = `s.stuck_letters AND s.letters_stop IS NULL
  AND s.signup_at > now() - interval '24 hours'
  AND ${NOT_TEST}
  AND NOT EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = s.user_id AND st.reason = 'asked')`;

/** Письмо 1: за 5 минут не подтвердил почту. */
export const STUCK_VERIFY_SQL = `SELECT a.id::text
   FROM signup_attribution s
   JOIN accounts a ON a.id = s.account_id
   JOIN tenants t ON t.id = s.tenant_id
  WHERE ${CAN_WRITE}
    AND a.email_verified_at IS NULL
    AND a.created_at < now() - interval '5 minutes'
    AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'auth.verify-remind:' || a.id::text)
  ORDER BY a.id LIMIT 50`;

/**
 * Письмо 2: подтвердил почту и вошёл, но за 5 минут не сохранил «Давайте познакомимся».
 * Пять минут — от первого входа после подтверждения. Вход — новый сеанс либо работа в сеансе,
 * открытом ещё при регистрации (тогда считаем от подтверждения).
 */
export const STUCK_SPACE_SQL = `SELECT a.id::text, a.email, t.id::text AS tenant_id
   FROM signup_attribution s
   JOIN accounts a ON a.id = s.account_id
   JOIN tenants t ON t.id = s.tenant_id
   JOIN users u ON u.id = s.user_id AND u.is_active
  WHERE ${CAN_WRITE}
    AND a.email_verified_at IS NOT NULL
    AND s.team_created_at IS NULL AND t.name = 'Моё пространство'
    AND (u.last_seen_at >= a.email_verified_at
         OR EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.user_id = u.id AND r.created_at >= a.email_verified_at))
    AND COALESCE((SELECT min(r.created_at) FROM refresh_tokens r WHERE r.user_id = u.id AND r.created_at >= a.email_verified_at),
                 a.email_verified_at) < now() - interval '5 minutes'
    AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'stuck-space:' || a.id::text)
  ORDER BY a.id LIMIT 50`;

/** Зарубежная версия: прежнее напоминание через 15 минут (#5325). */
const EN_VERIFY_SQL = `SELECT a.id::text FROM accounts a
  WHERE a.email_verified_at IS NULL
    AND a.created_at < now() - interval '15 minutes' AND a.created_at > now() - interval '24 hours'
    AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'auth.verify-remind:' || a.id::text)
  ORDER BY a.id LIMIT 50`;

/**
 * #5530 (прежде #5325): застрял на регистрации — через 5 минут одно письмо от Евгении с вопросом,
 * что было непонятно. Сделал шаг сам — письма нет. Днём и ночью, каждое письмо один раз.
 */
@Injectable()
export class VerifyReminderScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('VerifyReminder');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly security: AccountSecurityService) {}

  onModuleInit(): void {
    if (!runsBackground()) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    const send = async (id: string, run: () => Promise<{ sent: boolean }>) => {
      const res = await run().catch((e) => { this.log.warn(`письмо ${id}: ${(e as Error).message}`); return { sent: false }; });
      if (res.sent) sent += 1;
    };
    try {
      const en = serverIsEn();
      for (const r of await this.db.many<{ id: string }>(en ? EN_VERIFY_SQL : STUCK_VERIFY_SQL)) {
        await send(r.id, () => this.security.sendVerifyReminder(r.id));
      }
      if (!en) {
        for (const r of await this.db.many<{ id: string; email: string; tenant_id: string }>(STUCK_SPACE_SQL)) {
          await send(r.id, () => this.security.sendSpaceReminder(r.id, r.tenant_id, r.email));
        }
      }
    } catch (e) {
      this.log.warn(`проход не удался: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
    return sent;
  }
}
