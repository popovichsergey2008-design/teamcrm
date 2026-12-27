import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { isServiceEmail } from '../../common/mail/service-email';
import { runsBackground } from '../../common/process-role';
import { DbService } from '../../database/db.service';
import { AuthSecurityRepository } from './auth-security.repository';
import { CARE_FROM_NAME, careReplyTo } from './care-letters';
import { serverIsEn } from '../../common/time/human';
import { EN_FROM_NAME, enTrial } from './letters-en';
import { trialKey, trialLetter, trialLettersOn, trialStep } from './trial-letters';

const TICK_MS = 5 * 60_000;

/**
 * #5545: два письма владельцу о конце пробного периода. Не пишем тем, кто ни разу не вошёл,
 * оплатил или просил не писать («Не писать» в консоли, «не пишите» боту). Предупреждение уже
 * ушло в Telegram (Т5) — Письмо 1 не нужно. Каждое — один раз на дату конца.
 * Выключить — TRIAL_LETTERS=off. В web.qevo.app — английские, но только с TRIAL_LETTERS=on:
 * включить, когда там можно будет оплатить картой (#5670).
 */
@Injectable()
export class TrialLettersScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TrialLetters');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly repo: AuthSecurityRepository) {}

  onModuleInit(): void {
    if (!runsBackground() || !trialLettersOn() || process.env.NODE_ENV === 'test') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(now = new Date()): Promise<number> {
    if (this.busy) return 0;
    this.busy = true;
    let sent = 0;
    const en = serverIsEn();
    try {
      const rows = await this.db.many<{ account_id: string; email: string; name: string | null; tz: string | null; tenant_id: string; ends_at: Date; tg_warned: boolean }>(
        `SELECT a.id::text AS account_id, a.email, u.timezone AS tz, t.id::text AS tenant_id, e.ends_at,
                CASE WHEN a.full_name = split_part(a.email, '@', 1) THEN NULL ELSE a.full_name END AS name,
                EXISTS (SELECT 1 FROM tg_chain_messages m WHERE m.user_id = u.id AND m.step = 't5' AND m.status = 'done'
                           AND m.created_at > e.ends_at - interval '4 days') AS tg_warned
           FROM tenants t
           LEFT JOIN tenant_subscriptions s ON s.tenant_id = t.id
           CROSS JOIN LATERAL (SELECT COALESCE(s.trial_ends_at, t.trial_ends_at, t.created_at + interval '14 days') AS ends_at) e
           JOIN users u ON u.tenant_id = t.id AND u.is_active
           JOIN roles r ON r.id = u.role_id AND r.code = 'owner'
           JOIN accounts a ON a.id = u.account_id
          WHERE NOT t.is_platform AND NOT COALESCE(s.complimentary, FALSE) AND s.current_period_end IS NULL
            AND e.ends_at BETWEEN $1::timestamptz - interval '3 days' AND $1::timestamptz + interval '2 days'
            AND (u.last_seen_at IS NOT NULL OR EXISTS (SELECT 1 FROM refresh_tokens rt WHERE rt.user_id = u.id))
            AND NOT EXISTS (SELECT 1 FROM signup_attribution sa WHERE sa.account_id = a.id AND sa.letters_stop = 'no_write')
            AND NOT EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = u.id AND st.reason = 'asked')
          ORDER BY t.id, u.id`, [now]);
      for (const r of rows) {
        const endsAt = new Date(r.ends_at);
        const step = trialStep(endsAt, now);
        if (!step || isServiceEmail(r.email) || (step === 1 && r.tg_warned)) continue;
        const dedupKey = trialKey(step, r.account_id, r.tenant_id, endsAt);
        if (await this.db.one(`SELECT 1 FROM mail_outbox WHERE dedup_key = $1`, [dedupKey])) continue;
        await this.repo.enqueueMail({
          tenantId: r.tenant_id, to: r.email, ...(en ? enTrial : trialLetter)(step, r.name, endsAt, r.tz), eventKey: `trial.${step}`, dedupKey,
          fromName: en ? EN_FROM_NAME : CARE_FROM_NAME, replyTo: careReplyTo(),
        });
        sent++;
      }
    } catch (e) {
      this.log.warn(`проход не удался: ${(e as Error).message}`);
    } finally { this.busy = false; }
    return sent;
  }
}
