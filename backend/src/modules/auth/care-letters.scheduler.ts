import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { isServiceEmail } from '../../common/mail/service-email';
import { AuthSecurityRepository } from './auth-security.repository';
import { CARE_FROM_NAME, careLetter, careReplyTo, CareStep, nextCareLetter } from './care-letters';
import { serverIsEn } from '../../common/time/human';
import { EN_FROM_NAME, enCare } from './letters-en';
import { NOT_TEST } from './welcome-letters.scheduler';

const TICK_MS = 60_000;

/**
 * #5497: письма А, Б и В — само приложение, круглые сутки. Правила — nextCareLetter.
 * Каждое письмо — один раз (ключ в очереди по аккаунту). Отметка «Ответил» / «Не писать» в
 * консоли владельца («Путь регистраций») или просьба боту «не пишите» останавливают все три.
 * Выключить — CARE_LETTERS=off. В зарубежной версии — английские тексты (#5670).
 */
@Injectable()
export class CareLettersScheduler implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('CareLetters');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly repo: AuthSecurityRepository) {}

  onModuleInit(): void {
    if (!runsBackground() || process.env.CARE_LETTERS === 'off' || process.env.NODE_ENV === 'test') return;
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
      // первый вход замечаем в ту же минуту: дальше last_seen_at уходит вперёд
      await this.db.query(
        `UPDATE signup_attribution s SET first_login_at = COALESCE((SELECT min(r.created_at) FROM refresh_tokens r WHERE r.user_id = s.user_id), u.last_seen_at)
           FROM users u
          WHERE u.id = s.user_id AND s.auto_letters AND s.first_login_at IS NULL
            AND (u.last_seen_at IS NOT NULL OR EXISTS (SELECT 1 FROM refresh_tokens r WHERE r.user_id = s.user_id))`);
      const rows = await this.db.many<any>(
        `SELECT a.id::text, a.email, t.id::text AS tenant_id, s.signup_at, s.first_login_at,
                CASE WHEN a.full_name = split_part(a.email, '@', 1) THEN NULL ELSE a.full_name END AS name,
                ARRAY(SELECT right(o.event_key, 1) FROM mail_outbox o WHERE o.dedup_key IN ('care-a:' || a.id, 'care-b:' || a.id, 'care-c:' || a.id)) AS steps,
                (SELECT o.sent_at FROM mail_outbox o WHERE o.dedup_key = 'care-a:' || a.id AND o.status = 'done') AS a_sent_at,
                (SELECT max(COALESCE(o.sent_at, o.created_at)) FROM mail_outbox o
                  WHERE lower(o.to_email) = lower(a.email) AND o.user_id IS NULL AND o.status <> 'error'
                    AND (o.event_key LIKE 'care.%' OR o.event_key LIKE 'billing.%' OR o.event_key LIKE 'trial.%')) AS last_letter_at,
                EXISTS (SELECT 1 FROM tg_chain_messages m WHERE m.user_id = u.id AND m.step IN ('t3', 't6') AND m.status = 'done') AS bot_improve,
                EXISTS (SELECT 1 FROM tg_chain_messages m WHERE m.user_id = u.id AND m.step = 't4' AND m.status = 'done') AS bot_useful
           FROM signup_attribution s
           JOIN accounts a ON a.id = s.account_id
           JOIN users u ON u.id = s.user_id AND u.is_active
           JOIN tenants t ON t.id = s.tenant_id AND NOT t.is_platform
          WHERE s.auto_letters AND s.letters_stop IS NULL
            AND s.signup_at < $1::timestamptz - interval '3 days'
            AND ${NOT_TEST}
            AND NOT EXISTS (SELECT 1 FROM tg_chain_stops st WHERE st.user_id = u.id AND st.reason = 'asked')
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'care-b:' || a.id)
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key IN ('tg-invite-1:' || a.id, 'tg-invite-2:' || a.id) AND o.created_at > $1::timestamptz - interval '20 hours')
          ORDER BY a.id`, [now]);
      const d = (v: unknown) => (v ? new Date(v as string) : null);
      for (const r of rows) {
        if (isServiceEmail(r.email)) continue;
        const step: CareStep | null = nextCareLetter({
          signupAt: new Date(r.signup_at), firstLoginAt: d(r.first_login_at), steps: r.steps, aSentAt: d(r.a_sent_at),
          lastLetterAt: d(r.last_letter_at), botAskedImprove: r.bot_improve, botAskedUseful: r.bot_useful,
        }, now);
        if (!step) continue;
        await this.repo.enqueueMail({
          tenantId: r.tenant_id, to: r.email, ...(en ? enCare(step, r.name) : careLetter(step, r.name)), eventKey: `care.${step}`, dedupKey: `care-${step}:${r.id}`,
          fromName: en ? EN_FROM_NAME : CARE_FROM_NAME, replyTo: careReplyTo(),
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
