import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { isServiceEmail } from '../../common/mail/service-email';
import { AuthSecurityRepository } from './auth-security.repository';
import { serverIsEn } from '../../common/time/human';
import { careReplyTo } from './care-letters';
import { EN_FROM_NAME, enThanks, enWelcome } from './letters-en';
import { thanksLetter, welcomeLetter, WELCOME_FROM_NAME } from './welcome-letters';

const TICK_MS = 60_000;

/**
 * Тестовая регистрация: пространство отмечено «Тестовая» в консоли или в метках рекламы есть
 * test / тест. Таким письма от Евгении не уходят.
 */
export const NOT_TEST = `NOT COALESCE(t.is_test, FALSE)
  AND NOT EXISTS (SELECT 1 FROM signup_attribution sa WHERE sa.account_id = a.id
                   AND concat_ws(' ', sa.signup_utm_source, sa.signup_utm_medium, sa.signup_utm_campaign, sa.signup_utm_content) ~* '(test|тест)')`;

/** #5759: с этой регистрации письмо «Спасибо» уходит по новым правилам; более ранних не догоняем. */
const THANKS_FROM = `'2026-12-29 18:00:00+00'`;
/** Вошёл после подтверждения почты: по входу (есть сеанс), а не только по отметке «был в сети» — её ставит живая связь, и у части людей она не поднимается. */
const LOGGED_IN = `EXISTS (SELECT 1 FROM users s WHERE s.account_id = a.id AND (s.last_seen_at >= a.email_verified_at
  OR EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.user_id = s.id AND rt.created_at >= a.email_verified_at - interval '1 minute')))`;

/**
 * #5443: письма новому пользователю от имени Евгении — само приложение, круглые сутки.
 *
 * Письмо 1 «Добро пожаловать в Qevo» — в течение минуты после регистрации (раньше приветствие
 * отправлял отдел продаж вручную днём, ночные регистрации ждали до утра). Письмо 2 «Спасибо,
 * что выбрали Qevo» (#5462, вместо «Как вам Qevo?») — через 24 часа тем, кто вошёл в приложение
 * и уже что-то сделал: назвал пространство, поставил задачу или позвал коллег.
 * Каждое письмо человеку — один раз (ключ письма в очереди по аккаунту). Напоминание «Остался
 * один шаг» (#5325) — отдельное, его не трогаем.
 *
 * Отправитель — «Евгения Попкова, Qevo»; ответы — туда же, куда на все письма
 * клиентам (careReplyTo, #5670).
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

  async tick(): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    const en = serverIsEn();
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
        const l = (en ? enWelcome : welcomeLetter)(r.full_name, r.email);
        await this.repo.enqueueMail({ tenantId: r.tenant_id, to: r.email, ...l, eventKey: 'welcome.1', dedupKey: `welcome-1:${r.id}`, fromName: en ? EN_FROM_NAME : WELCOME_FROM_NAME, replyTo: careReplyTo() });
        sent++;
      }
      // #5759 п. 2: не отправилось из-за связи или сбоя почты — пробуем снова раз в 6 часов. Адрес отвергнут — не повторяем
      await this.db.query(
        `UPDATE mail_outbox SET status = 'pending', attempts = 0, next_attempt_at = now(), updated_at = now()
          WHERE event_key IN ('welcome.2', 'tg.invite.1', 'tg.invite.2') AND status = 'error' AND created_at > now() - interval '7 days'
            AND updated_at < now() - interval '6 hours' AND COALESCE(last_error, '') !~ '^(Brevo 4|SMTP 5)'`);
      // Письмо 2 (#5462): через сутки — вошёл после подтверждения почты и уже что-то сделал
      const second = await this.db.many<{ id: string; email: string; full_name: string | null; tenant_id: string; workspace: string | null; named: boolean; first_task: boolean; invited: boolean }>(
        `SELECT * FROM (
           SELECT a.id::text, a.email, a.full_name, t.id::text AS tenant_id, t.name AS workspace,
                  (t.name <> 'Моё пространство' OR EXISTS (SELECT 1 FROM signup_attribution sa WHERE sa.tenant_id = t.id AND sa.team_created_at IS NOT NULL)) AS named,
                  EXISTS (SELECT 1 FROM tasks x JOIN projects pr ON pr.id = x.project_id WHERE x.tenant_id = t.id AND NOT pr.is_demo AND x.deleted_at IS NULL) AS first_task,
                  (EXISTS (SELECT 1 FROM invites i WHERE i.tenant_id = t.id)
                   OR (SELECT count(*) FROM users x JOIN roles xr ON xr.id = x.role_id WHERE x.tenant_id = t.id AND x.is_active AND xr.code <> 'client') > 1) AS invited
             FROM accounts a
             JOIN LATERAL (SELECT u.tenant_id FROM users u JOIN roles r ON r.id = u.role_id WHERE u.account_id = a.id AND u.is_active AND r.code = 'owner' ORDER BY u.id LIMIT 1) u ON TRUE
             JOIN tenants t ON t.id = u.tenant_id
            WHERE a.created_at < now() - interval '24 hours' AND a.created_at > now() - interval '7 days' AND a.created_at > ${THANKS_FROM}
              AND ${NOT_TEST}
              -- #5459: только подтвердившим почту и вошедшим в приложение после этого
              AND a.email_verified_at IS NOT NULL
              AND ${LOGGED_IN}
              -- #5740: в день приглашения в Telegram второе письмо не шлём
              AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key IN ('tg-invite-1:' || a.id, 'tg-invite-2:' || a.id) AND o.created_at > now() - interval '20 hours')
              AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'welcome-2:' || a.id::text)
         ) x
         WHERE named OR first_task OR invited
         ORDER BY id LIMIT 50`);
      for (const r of second) {
        if (isServiceEmail(r.email)) continue;
        const l = (en ? enThanks : thanksLetter)(r.full_name, { workspace: r.named && r.workspace !== 'Моё пространство' ? r.workspace : null, firstTask: r.first_task, invited: r.invited }, r.email);
        await this.repo.enqueueMail({ tenantId: r.tenant_id, to: r.email, ...l, eventKey: 'welcome.2', dedupKey: `welcome-2:${r.id}`, fromName: en ? EN_FROM_NAME : WELCOME_FROM_NAME, replyTo: careReplyTo() });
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
