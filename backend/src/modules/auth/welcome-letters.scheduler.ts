import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { isServiceEmail } from '../../common/mail/service-email';
import { AuthSecurityRepository } from './auth-security.repository';
import { howIsItLetter, welcomeLetter, WELCOME_FROM_NAME } from './welcome-letters';

const TICK_MS = 60_000;

/**
 * Тестовая регистрация: пространство отмечено «Тестовая» в консоли или в метках рекламы есть
 * test / тест. Таким письма от Евгении не уходят.
 */
const NOT_TEST = `NOT COALESCE(t.is_test, FALSE)
  AND NOT EXISTS (SELECT 1 FROM signup_attribution sa WHERE sa.account_id = a.id
                   AND concat_ws(' ', sa.signup_utm_source, sa.signup_utm_medium, sa.signup_utm_campaign, sa.signup_utm_content) ~* '(test|тест)')`;

/**
 * #5443: письма новому пользователю от имени Евгении — само приложение, круглые сутки.
 *
 * Письмо 1 «Добро пожаловать в Qevo» — в течение минуты после регистрации (раньше приветствие
 * отправлял отдел продаж вручную днём, ночные регистрации ждали до утра). Письмо 2 «Как вам
 * Qevo?» — через 24 часа, если в пространстве так и остался один владелец и коллег не звали.
 * Каждое письмо человеку — один раз (ключ письма в очереди по аккаунту). Напоминание «Остался
 * один шаг» (#5325) — отдельное, его не трогаем.
 *
 * Отправитель — «Евгения Попкова, Qevo»; ответы — в ящик WELCOME_REPLY_TO, когда он есть
 * (#5436, ящик на домене qevo.one), до тех пор — на общий адрес отправки.
 */
@Injectable()
export class WelcomeLettersScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('WelcomeLetters');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly repo: AuthSecurityRepository) {}

  onModuleInit(): void {
    if (!runsBackground() || process.env.WELCOME_LETTERS === 'off') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  private replyTo(): string | null {
    const v = String(process.env.WELCOME_REPLY_TO ?? '').trim();
    return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : null;
  }

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    try {
      // Письмо 1: регистрации за последние полчаса без приветствия (тик — раз в минуту; старых не догоняем)
      const first = await this.db.many<{ id: string; email: string; full_name: string | null; tenant_id: string }>(
        `SELECT a.id::text, a.email, a.full_name, u.tenant_id::text
           FROM accounts a
           JOIN LATERAL (SELECT u.tenant_id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.account_id = a.id AND u.is_active AND r.code = 'owner' ORDER BY u.id LIMIT 1) u ON TRUE
           JOIN tenants t ON t.id = u.tenant_id
          WHERE a.created_at > now() - interval '30 minutes'
            AND ${NOT_TEST}
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'welcome-1:' || a.id::text)
          ORDER BY a.id LIMIT 50`);
      for (const r of first) {
        if (isServiceEmail(r.email)) continue;
        const l = welcomeLetter(r.full_name);
        await this.repo.enqueueMail({ tenantId: r.tenant_id, to: r.email, ...l, eventKey: 'welcome.1', dedupKey: `welcome-1:${r.id}`, fromName: WELCOME_FROM_NAME, replyTo: this.replyTo() });
        sent++;
      }
      // Письмо 2: через сутки, если почта подтверждена, человек входил, в пространстве один владелец и приглашений не было
      const second = await this.db.many<{ id: string; email: string; full_name: string | null; tenant_id: string; workspace: string | null }>(
        `SELECT a.id::text, a.email, a.full_name, t.id::text AS tenant_id, t.name AS workspace
           FROM accounts a
           JOIN LATERAL (SELECT u.tenant_id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.account_id = a.id AND u.is_active AND r.code = 'owner' ORDER BY u.id LIMIT 1) u ON TRUE
           JOIN tenants t ON t.id = u.tenant_id
          WHERE a.created_at < now() - interval '24 hours' AND a.created_at > now() - interval '72 hours'
            AND ${NOT_TEST}
            -- #5459 п. 2: «Как вам Qevo?» — только подтвердившим почту и хоть раз вошедшим в приложение;
            -- не вошедшим и так приходит напоминание «Остался один шаг»
            AND a.email_verified_at IS NOT NULL
            AND EXISTS (SELECT 1 FROM users s WHERE s.account_id = a.id AND s.last_seen_at >= a.email_verified_at)
            AND (SELECT count(*) FROM users x JOIN roles xr ON xr.id = x.role_id WHERE x.tenant_id = t.id AND x.is_active AND xr.code <> 'client') = 1
            AND NOT EXISTS (SELECT 1 FROM invites i WHERE i.tenant_id = t.id)
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'welcome-2:' || a.id::text)
          ORDER BY a.id LIMIT 50`);
      for (const r of second) {
        if (isServiceEmail(r.email)) continue;
        const l = howIsItLetter(r.full_name, r.workspace === 'Моё пространство' ? null : r.workspace);
        await this.repo.enqueueMail({ tenantId: r.tenant_id, to: r.email, ...l, eventKey: 'welcome.2', dedupKey: `welcome-2:${r.id}`, fromName: WELCOME_FROM_NAME, replyTo: this.replyTo() });
        sent++;
      }
    } catch (e) {
      this.log.warn(`проход не удался: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
    return sent;
  }
}
