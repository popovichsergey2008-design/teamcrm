import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isServiceEmail } from '../../common/mail/service-email';
import { runsBackground } from '../../common/process-role';
import { serverIsEn } from '../../common/time/human';
import { DbService } from '../../database/db.service';
import { AuthSecurityRepository } from './auth-security.repository';
import { CARE_FROM_NAME, careReplyTo } from './care-letters';
import { inviteStep, TG_INVITE_KEY, TG_INVITE_OFF, tgInviteLetter, TgInviteSetting } from './tg-invite';
import { NOT_TEST } from './welcome-letters.scheduler';

const TICK_MS = 5 * 60_000;

/**
 * #5740: приглашение в Telegram-бота письмом — через 2 дня после названия пространства и ещё раз
 * через 7 дней, если бот так и не подключён. Включается в консоли владельца («Путь регистраций»),
 * по умолчанию выключено. Только русское приложение.
 */
@Injectable()
export class TgInviteScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TgInvite');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly repo: AuthSecurityRepository) {}

  onModuleInit(): void {
    if (!runsBackground() || serverIsEn() || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(now = new Date()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    try {
      const set = (await this.db.one<{ value: TgInviteSetting }>(`SELECT value FROM platform_settings WHERE key = $1`, [TG_INVITE_KEY]))?.value ?? TG_INVITE_OFF;
      if (!set.on || !set.at) return 0;
      const rows = await this.db.many<{
        id: string; email: string; name: string | null; tenant_id: string; named_at: Date; first_at: Date | null; second_at: Date | null;
        other_today: boolean; trial_ends_at: Date | null; hour: number;
      }>(
        `SELECT a.id::text, a.email, t.id::text AS tenant_id,
                CASE WHEN a.full_name = split_part(a.email, '@', 1) THEN NULL ELSE a.full_name END AS name,
                COALESCE(s.team_created_at, a.created_at) AS named_at,
                (SELECT o.created_at FROM mail_outbox o WHERE o.dedup_key = 'tg-invite-1:' || a.id) AS first_at,
                (SELECT o.created_at FROM mail_outbox o WHERE o.dedup_key = 'tg-invite-2:' || a.id) AS second_at,
                EXISTS (SELECT 1 FROM mail_outbox o WHERE lower(o.to_email) = lower(a.email) AND o.user_id IS NULL AND o.event_key NOT LIKE 'auth.%'
                           AND (COALESCE(o.sent_at, o.created_at) AT TIME ZONE z.tz)::date = ($1::timestamptz AT TIME ZONE z.tz)::date) AS other_today,
                CASE WHEN ts.current_period_end IS NULL AND NOT COALESCE(ts.complimentary, FALSE)
                     THEN COALESCE(ts.trial_ends_at, t.trial_ends_at, t.created_at + interval '14 days') END AS trial_ends_at,
                extract(hour FROM $1::timestamptz AT TIME ZONE z.tz)::int AS hour
           FROM accounts a
           JOIN LATERAL (SELECT u.id, u.tenant_id, u.timezone FROM users u JOIN roles r ON r.id = u.role_id
                          WHERE u.account_id = a.id AND u.is_active AND r.code = 'owner' ORDER BY u.id LIMIT 1) u ON TRUE
           JOIN tenants t ON t.id = u.tenant_id AND NOT t.is_platform
           LEFT JOIN signup_attribution s ON s.account_id = a.id
           LEFT JOIN tenant_subscriptions ts ON ts.tenant_id = t.id
           CROSS JOIN LATERAL (SELECT COALESCE(u.timezone, t.timezone, 'Europe/Moscow') AS tz) z
          WHERE a.email_verified_at IS NOT NULL AND ${NOT_TEST}
            AND (t.name <> 'Моё пространство' OR s.team_created_at IS NOT NULL)
            AND s.letters_stop IS DISTINCT FROM 'no_write'
            AND NOT EXISTS (SELECT 1 FROM telegram_accounts ta JOIN users x ON x.id = ta.user_id WHERE x.account_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM tg_chain_stops st JOIN users x ON x.id = st.user_id WHERE x.account_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'tg-invite-2:' || a.id)
          ORDER BY a.id`, [now]);
      const d = (v: Date | null) => (v ? new Date(v) : null);
      for (const r of rows) {
        if (isServiceEmail(r.email)) continue;
        const step = inviteStep({
          namedAt: new Date(r.named_at), startedAt: new Date(set.at), firstAt: d(r.first_at), secondAt: d(r.second_at),
          otherToday: r.other_today, trialEndsAt: d(r.trial_ends_at), hour: r.hour,
        }, now);
        if (!step) continue;
        await this.repo.enqueueMail({
          tenantId: r.tenant_id, to: r.email, ...tgInviteLetter(r.name, r.email), eventKey: `tg.invite.${step}`, dedupKey: `tg-invite-${step}:${r.id}`,
          fromName: CARE_FROM_NAME, replyTo: careReplyTo(),
        });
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
