import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { AccountSecurityService } from './account-security.service';

const TICK_MS = 60_000;

/**
 * #5325, п. 2: зарегистрировался и не подтвердил почту — через 15 минут одно письмо
 * «Остался один шаг» с той же кнопкой входа. Подтвердил раньше — письма нет. Больше одного
 * не шлём (ключ письма в очереди — по аккаунту). Смотрим только регистрации за сутки.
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
    try {
      const rows = await this.db.many<{ id: string }>(
        `SELECT a.id::text FROM accounts a
          WHERE a.email_verified_at IS NULL
            AND a.created_at < now() - interval '15 minutes' AND a.created_at > now() - interval '24 hours'
            AND NOT EXISTS (SELECT 1 FROM mail_outbox o WHERE o.dedup_key = 'auth.verify-remind:' || a.id::text)
          ORDER BY a.id LIMIT 50`);
      for (const r of rows) {
        const res = await this.security.sendVerifyReminder(r.id).catch((e) => { this.log.warn(`напоминание ${r.id}: ${(e as Error).message}`); return { sent: false }; });
        if (res.sent) sent += 1;
      }
    } catch (e) {
      this.log.warn(`проход не удался: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
    return sent;
  }
}
