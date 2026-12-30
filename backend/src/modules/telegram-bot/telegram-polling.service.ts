import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { hostname } from 'os';
import { randomBytes } from 'crypto';
import { RedisService } from '../../cache/redis.service';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramBotService } from './telegram-bot.service';

/** Ключ замка лидера в Redis: опрашивает Telegram ровно один экземпляр API (blue/green при выкладке живут вместе). */
const LEADER_KEY = 'telegram:poll:leader';
const LEADER_TTL_S = 30;
/**
 * Сколько ждать обновления в одном getUpdates и общий срок запроса (#5727). Было 25 и 40 с: связь
 * замирала — и сорок секунд ни одно нажатие не доходило. Теперь это видно через три секунды.
 */
const POLL_TIMEOUT_S = 6;
const REQUEST_MS = (POLL_TIMEOUT_S + 3) * 1000;
const NOT_LEADER_SLEEP_MS = 3_000;
const ERROR_SLEEP_MS = 500;
const CONFLICT_SLEEP_MS = 2_000;
/** Обновление, которое уже взял другой процесс (выкладка), второй раз не разбираем. */
const SEEN_TTL_S = 24 * 3600;
/** При остановке процесса даём доделать начатое. */
const FINISH_MS = 10_000;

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
  private readonly inWork = new Set<Promise<void>>();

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
    // выкладка: Node в контейнере по SIGTERM сам не выходит, и замок лидера висел до минуты —
    // всё это время бот молчал (29.12, 14:17–14:19). Отпускаем сразу, новый процесс подхватит
    process.once('SIGTERM', () => { void this.onModuleDestroy(); });
  }

  async onModuleDestroy(): Promise<void> {
    this.stopped = true;
    if (!this.leader) return;
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([Promise.allSettled([...this.inWork]), new Promise((ok) => { timer = setTimeout(ok, FINISH_MS); })]);
    clearTimeout(timer);
    await this.release();
  }

  private async loop(): Promise<void> {
    this.log.log(`опрос Telegram включён (${this.me})`);
    while (!this.stopped) {
      try {
        if (!(await this.lead())) { await sleep(NOT_LEADER_SLEEP_MS); continue; }
        if (!this.webhookRemoved) await this.removeWebhook();
        const r = await this.sender.callFull<Update[]>('getUpdates', {
          offset: this.offset || undefined, timeout: POLL_TIMEOUT_S, allowed_updates: ['message', 'callback_query'],
        }, { waitMs: REQUEST_MS });
        // остановились, пока ждали: взятое, но не подтверждённое заберёт следующий лидер
        if (this.stopped) break;
        if (!r.ok) {
          // 409 — getUpdates держит кто-то ещё (второй экземпляр при выкладке) или снова стоит вебхук
          if (/webhook/i.test(r.description ?? '')) this.webhookRemoved = false;
          await sleep(r.status === 409 ? CONFLICT_SLEEP_MS : ERROR_SLEEP_MS);
          continue;
        }
        for (const u of r.result ?? []) {
          if (typeof u.update_id === 'number') this.offset = u.update_id + 1;
          // не ждём разбора: пока одному человеку думает ИИ, нажатия остальных не стоят. Порядок
          // сообщений одного человека держит сам бот (TelegramBotService.handle)
          this.take(u);
        }
      } catch (e) {
        this.log.warn(`опрос: ${(e as Error).message}`);
        await sleep(ERROR_SLEEP_MS);
      }
    }
  }

  private take(u: Update): void {
    const run: Promise<void> = this.fresh(u)
      .then((ok) => (ok ? this.bot.handle(u) : undefined))
      .catch((e) => { this.log.warn(`обновление ${u.update_id}: ${(e as Error).message}`); })
      .finally(() => { this.inWork.delete(run); });
    this.inWork.add(run);
  }

  private async fresh(u: Update): Promise<boolean> {
    try {
      return (await this.redis.client.set(`telegram:upd:${u.update_id}`, '1', 'EX', SEEN_TTL_S, 'NX')) === 'OK';
    } catch {
      return true; // без Redis лучше ответить дважды, чем промолчать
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
