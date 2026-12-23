import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { DbService } from '../../database/db.service';
import { runsBackground } from '../../common/process-role';
import { TelegramSender } from '../telegram/telegram.sender';
import { TgAccountInfo } from './lead-alert-rules';
import { SalesLeadsService } from './sales-leads.service';

const TICK_MS = 10_000;

/**
 * #5513: человек из регистрации подключил бота — его аккаунт Telegram в карточку на доске
 * «Продажи QEVO» и сообщение о нём. Смотрим в базу, а не на событие: привязок несколько путей
 * (код, вход через бота, виджет), и ни один не должен потеряться при перезапуске.
 *
 * Подключивших давно (больше двух часов назад) только записываем в карточку, без сообщения.
 */
@Injectable()
export class LeadTelegramService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('LeadTelegram');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(private readonly db: DbService, private readonly sender: TelegramSender, private readonly leads: SalesLeadsService) {}

  onModuleInit(): void {
    if (!this.leads.enabled || !runsBackground() || !this.sender.enabled) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      // 10 секунд после привязки: карточка от регистрации через бота успевает появиться — второй не будет
      const rows = await this.db.many<{
        id: string; tenant_id: string; user_id: string; chat: string; linked_at: Date; fresh: boolean; seen: boolean; username: string | null; name: string | null;
      }>(
        `SELECT ta.id::text, ta.tenant_id::text, ta.user_id::text, ta.telegram_user_id::text AS chat, ta.linked_at,
                ta.linked_at > now() - interval '2 hours' AS fresh, (b.telegram_user_id IS NOT NULL) AS seen, b.username, b.first_name AS name
           FROM telegram_accounts ta
           JOIN signup_attribution a ON a.user_id = ta.user_id AND a.tenant_id = ta.tenant_id
           LEFT JOIN telegram_bot_users b ON b.telegram_user_id = ta.telegram_user_id
          WHERE ta.lead_synced_at IS NULL AND ta.linked_at < now() - interval '10 seconds'
          ORDER BY ta.linked_at DESC LIMIT 10`);
      for (const r of rows) {
        await this.one(r).catch((e) => this.log.warn(`привязка ${r.id}: ${(e as Error).message}`));
      }
    } catch (e) {
      this.log.warn(`проход: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async one(r: { id: string; tenant_id: string; user_id: string; chat: string; linked_at: Date; fresh: boolean; seen: boolean; username: string | null; name: string | null }) {
    let tg: TgAccountInfo = { username: r.username, name: r.name };
    // человек не писал боту сам (вход через виджет) — спрашиваем у Telegram
    if (!r.seen) {
      const c = await this.sender.call<{ username?: string; first_name?: string; last_name?: string }>('getChat', { chat_id: r.chat });
      if (c) tg = { username: c.username ?? null, name: [c.first_name, c.last_name].filter(Boolean).join(' ') || null };
      else if (r.fresh && Date.now() - new Date(r.linked_at).getTime() < 40_000) return; // ещё одна попытка в следующий проход
    }
    // сначала отметка: упадём посередине — лучше без второго сообщения, чем с двумя
    const mine = await this.db.one<{ id: string }>(
      `UPDATE telegram_accounts SET username = $2, tg_name = $3, lead_synced_at = now() WHERE id = $1 AND lead_synced_at IS NULL RETURNING id::text`,
      [r.id, tg.username?.slice(0, 64) ?? null, tg.name?.slice(0, 200) ?? null]);
    if (!mine) return;
    try {
      await this.leads.telegramLinked({ spaceTenantId: r.tenant_id, userId: r.user_id, tg, at: new Date(r.linked_at), notify: r.fresh });
    } catch (e) {
      await this.db.query(`UPDATE telegram_accounts SET lead_synced_at = NULL WHERE id = $1`, [r.id]).catch(() => undefined);
      throw e;
    }
  }
}
