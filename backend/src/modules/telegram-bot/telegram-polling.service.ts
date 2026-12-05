import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { hostname } from 'os';
import { randomBytes } from 'crypto';
import { RedisService } from '../../cache/redis.service';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramBotService } from './telegram-bot.service';

/** Ключ замка лидера в Redis: опрашивает Telegram ровно один экземпляр API (blue/green при выкладке живут вместе). */
const LEADER_KEY = 'telegram:poll:leader';
const LEADER_TTL_S = 60;
/** Сколько ждать обновления в одном getUpdates (long polling) и общий срок запроса. */
const POLL_TIMEOUT_S = 25;
const REQUEST_MS = (POLL_TIMEOUT_S + 15) * 1000;
const NOT_LEADER_SLEEP_MS = 15_000;
const ERROR_SLEEP_MS = 3_000;
const CONFLICT_SLEEP_MS = 7_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * #5173: обновления Telegram забираем сами (getUpdates), а не ждём вебхук.
 *
 * С российского сервера исходящая связь с api.telegram.org идёт через туннель и работает,
 * а входящая — от Telegram к нашему адресу — периодически не проходит: в getWebhookInfo
 * висел «Connection timed out», и «/start» нового человека доходил с опозданием в десятки
 * минут или не доходил вовсе (клиенты не могли привязать Telegram, 04–05.12). Опрос
 * изнутри от этого не зависит.
 *
 * Правила: лидер — один (замок в Redis с продлением), при старте лидер снимает вебхук
 * (иначе Telegram не отдаёт getUpdates), обновления идут в тот же диспетчер, что и
 * вебхук. Выключить: TELEGRAM_POLLING=0 (тогда снова нужен setWebhook). На dev токена
 * бота нет — там опрос не запускается.
 */
@Injectable()
export class TelegramPollingService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TelegramPolling');
  private readonly me = `${hostname()}-${process.pid}-${randomBytes(3).toString('hex')}`;
  private readonly enabled: boolean;
  private stopped = false;
  private leader = false;
  private webhookRemoved = false;
  private offset = 0;

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
    private readonly sender: TelegramSender,
    private readonly bot: TelegramBotService,
  ) {
    this.enabled = this.sender.enabled && String(config.get('TELEGRAM_POLLING') ?? '1') !== '0';
  }

  onModuleInit(): void {
    if (!this.enabled) return;
    // даём приложению подняться: первые секунды после старта заняты миграциями и прогревом
    setTimeout(() => { void this.loop(); }, 3_000);
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (this.leader) await this.release();
  }

  private async loop(): Promise<void> {
    this.log.log(`опрос Telegram включён (${this.me})`);
    while (!this.stopped) {
      try {
        if (!(await this.lead())) { await sleep(NOT_LEADER_SLEEP_MS); continue; }
        if (!this.webhookRemoved) await this.removeWebhook();
        const r = await this.sender.callFull<Update[]>('getUpdates', {
          offset: this.offset || undefined, timeout: POLL_TIMEOUT_S, allowed_updates: ['message', 'callback_query'],
        }, { signal: AbortSignal.timeout(REQUEST_MS) });
        if (!r.ok) {
          // 409 — getUpdates держит кто-то ещё (второй экземпляр при выкладке) или снова стоит вебхук
          if (/webhook/i.test(r.description ?? '')) this.webhookRemoved = false;
          await sleep(r.status === 409 ? CONFLICT_SLEEP_MS : ERROR_SLEEP_MS);
          continue;
        }
        for (const u of r.result ?? []) {
          if (typeof u.update_id === 'number') this.offset = u.update_id + 1;
          try { await this.bot.handle(u); } catch (e) { this.log.warn(`обновление ${u.update_id}: ${(e as Error).message}`); }
        }
      } catch (e) {
        this.log.warn(`опрос: ${(e as Error).message}`);
        await sleep(ERROR_SLEEP_MS);
      }
    }
  }

  /** Взять или продлить замок лидера. Потеряли — больше не опрашиваем, пока не возьмём снова. */
  private async lead(): Promise<boolean> {
    try {
      const c = this.redis.client;
      if (this.leader) {
        const owner = await c.get(LEADER_KEY);
        if (owner === this.me) { await c.expire(LEADER_KEY, LEADER_TTL_S); return true; }
        this.leader = false;
        this.log.warn('замок лидера потерян — опрос остановлен на этом экземпляре');
      }
      const got = await c.set(LEADER_KEY, this.me, 'EX', LEADER_TTL_S, 'NX');
      if (got === 'OK') { this.leader = true; this.log.log('этот экземпляр — лидер опроса Telegram'); }
      return this.leader;
    } catch (e) {
      // Redis недоступен — не рискуем двумя опросчиками, ждём
      this.log.warn(`замок лидера: ${(e as Error).message}`);
      return false;
    }
  }

  private async release(): Promise<void> {
    try {
      const c = this.redis.client;
      if ((await c.get(LEADER_KEY)) === this.me) await c.del(LEADER_KEY);
    } catch { /* процесс и так завершается */ }
  }

  /** Вебхук и getUpdates несовместимы: снимаем вебхук, накопленные обновления не теряем. */
  private async removeWebhook(): Promise<void> {
    const r = await this.sender.callFull<boolean>('deleteWebhook', { drop_pending_updates: false });
    if (r.ok) { this.webhookRemoved = true; this.log.log('вебхук снят — обновления идут опросом'); }
    else await sleep(ERROR_SLEEP_MS);
  }
}

interface Update { update_id: number; [k: string]: unknown }
