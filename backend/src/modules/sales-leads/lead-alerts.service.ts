import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import { alertRetrySec } from './lead-alert-rules';

const TICK_MS = 10_000;

/**
 * #5460: сообщения Борису о лидах — очередь в базе. Заявку может принять любой процесс API,
 * отправляет главный, раз в 10 секунд. Не ушло — ещё три попытки; Telegram не подключён,
 * бот остановлен или попытки кончились — письмо на LEADS_ALERT_EMAIL (qevo.app@gmail.com).
 *
 * Чат берём из привязки владельца доски (LEADS_OWNER_ID): «Открыть бота» в профиле → «Старт».
 */
@Injectable()
export class LeadAlertsService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('LeadAlerts');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly telegram: TelegramService, private readonly sender: TelegramSender) {}

  private get tenantId() { return process.env.LEADS_TENANT_ID || '2'; }
  private get ownerId() { return process.env.LEADS_OWNER_ID || '115'; }
  private get email() { return process.env.LEADS_ALERT_EMAIL || 'qevo.app@gmail.com'; }

  onModuleInit(): void {
    if (!runsBackground() || process.env.NODE_ENV === 'test' || process.env.APP_LOCALE === 'en') return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  /** Поставить в очередь. Сбой очереди не должен ронять приём заявки — но в журнал попадёт. */
  async push(taskId: string | null, body: string): Promise<void> {
    await this.db.query(`INSERT INTO lead_alerts (tenant_id, task_id, body) VALUES ($1, $2, $3)`, [this.tenantId, taskId, body])
      .catch((e) => this.log.error(`сообщение о лиде не поставлено в очередь (карточка ${taskId}): ${(e as Error).message}`));
  }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      // бронь на 2 минуты: упавший процесс не теряет сообщение, а параллельный не шлёт второе
      const rows = await this.db.many<{ id: string; body: string; attempts: number }>(
        `UPDATE lead_alerts SET attempts = attempts + 1, next_attempt_at = now() + interval '2 minutes'
          WHERE id IN (SELECT id FROM lead_alerts WHERE status = 'pending' AND next_attempt_at <= now()
                        ORDER BY id LIMIT 10 FOR UPDATE SKIP LOCKED)
          RETURNING id::text, body, attempts`);
      for (const r of rows.sort((a, b) => Number(a.id) - Number(b.id))) {
        await this.send(r).catch((e) => this.log.warn(`лид, сообщение ${r.id}: ${(e as Error).message}`));
      }
    } catch (e) {
      this.log.warn(`проход: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async send(r: { id: string; body: string; attempts: number }): Promise<void> {
    const chat = await this.telegram.chatIdOf(this.tenantId, this.ownerId);
    const res = chat ? await this.sender.deliver(chat, r.body) : 'unlinked';
    if (res === 'ok') {
      await this.db.query(`UPDATE lead_alerts SET status = 'sent', sent_at = now(), last_error = NULL WHERE id = $1`, [r.id]);
      return;
    }
    const why = res === 'unlinked' ? 'Telegram не подключён' : res === 'blocked' ? 'бот остановлен получателем' : 'Telegram не ответил';
    const wait = res === 'failed' ? alertRetrySec(r.attempts) : null;
    if (wait !== null) {
      await this.db.query(`UPDATE lead_alerts SET last_error = $2, next_attempt_at = now() + make_interval(secs => $3::int) WHERE id = $1`, [r.id, why, wait]);
      return;
    }
    await this.db.query(
      `INSERT INTO mail_outbox (tenant_id, user_id, to_email, subject, body_text, body_html, event_key, dedup_key)
       VALUES ($1, NULL, $2, 'Новый лид QEVO', $3, NULL, 'leads.alert', $4) ON CONFLICT (dedup_key) DO NOTHING`,
      [this.tenantId, this.email, `${r.body}\n\nПисьмо — потому что в Telegram не ушло: ${why}.`, `lead-alert:${r.id}`]);
    await this.db.query(`UPDATE lead_alerts SET status = 'mailed', sent_at = now(), last_error = $2 WHERE id = $1`, [r.id, why]);
    this.log.warn(`лид, сообщение ${r.id}: ${why} — отправлено письмом`);
  }
}
