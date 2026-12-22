import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { runsBackground } from '../../common/process-role';
import { AiService } from '../ai/ai.service';
import { SalesLeadsService } from '../sales-leads/sales-leads.service';
import { TelegramSender } from '../telegram/telegram.sender';
import { TelegramService } from '../telegram/telegram.service';
import { asksToStop, chainRetrySec, looksLikeOrder, nextMessage } from './tg-chain-rules';
import { TgChainRepository } from './tg-chain.repository';

const TICK_MS = 15_000;
const VOICE_MAX_SECONDS = 180;

const STEP_NAME: Record<string, string> = {
  t1: '«для какой команды смотрите Qevo»', t2: 'подсказка на второй день', t3: '«всё ли получается»',
  t4: '«прошла неделя»', t5: 'конец пробного периода', t6: '«спасибо, что выбрали Qevo»',
};
const THANKS = 'Спасибо! Передала ваш ответ команде Qevo.\n\nЕсли это была задача для команды, пришлите её с командой /task.';
const STOPPED = 'Хорошо, больше писать не буду. Уведомления о задачах и встречах останутся.';

/**
 * #5461: цепочка сообщений бота от Евгении (Т1–Т6) тем, кто зарегистрировался и подключил
 * Telegram. Журнал — tg_chain_messages, его показывает консоль владельца в «Пути регистраций».
 * Ответ человека уходит в его карточку на доске «Продажи QEVO» и Борису в Telegram (#5460).
 *
 * Выключить — TG_CHAIN=off. В зарубежной версии не работает: тексты русские.
 */
@Injectable()
export class TgChainService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('TgChain');
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly repo: TgChainRepository, private readonly telegram: TelegramService, private readonly sender: TelegramSender,
    private readonly leads: SalesLeadsService, private readonly ai: AiService,
  ) {}

  onModuleInit(): void {
    if (process.env.TG_CHAIN === 'off' || process.env.APP_LOCALE === 'en' || process.env.NODE_ENV === 'test') return;
    // ответы принимает любой процесс, рассылает — главный
    this.telegram.onText((chatId, text, ctx) => (ctx.free ? this.onReply(chatId, text) : Promise.resolve(false)));
    this.telegram.onVoice((chatId, v) => this.onVoice(chatId, v));
    if (!runsBackground() || !this.sender.enabled) return;
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }
  onModuleDestroy(): void { if (this.timer) clearInterval(this.timer); }

  async tick(now = new Date()): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const c of await this.repo.candidates()) {
        const m = nextMessage(c, now);
        if (m) await this.repo.enqueue(c, m);
      }
      for (const r of await this.repo.claim()) {
        await this.send(r).catch((e) => this.log.warn(`сообщение ${r.id}: ${(e as Error).message}`));
      }
    } catch (e) {
      this.log.warn(`проход: ${(e as Error).message}`);
    } finally {
      this.busy = false;
    }
  }

  private async send(r: { id: string; user_id: string; body: string; attempts: number; chat: string | null; stopped: boolean }): Promise<void> {
    if (!r.chat) return this.repo.failed(r.id, 'Telegram отключён', null);
    if (r.stopped) return this.repo.failed(r.id, 'попросил не писать', null);
    const res = await this.sender.deliver(r.chat, r.body);
    if (res === 'ok') return this.repo.sent(r.id);
    if (res === 'blocked') {
      await this.repo.failed(r.id, 'человек остановил бота', null);
      return this.repo.stop(r.user_id, 'blocked');
    }
    return this.repo.failed(r.id, 'Telegram не ответил', chainRetrySec(r.attempts));
  }

  /** true — это ответ Евгении, дальше (в задачи и дейлик) его не разбираем. */
  async onReply(chatId: string, text: string, voice = false): Promise<boolean> {
    const last = await this.repo.lastSent(chatId);
    if (!last) return false;
    const stop = asksToStop(text);
    if (stop ? last.stopped : !last.waiting || looksLikeOrder(text)) return false;
    if (stop) await this.repo.stop(last.user_id, 'asked');
    try {
      await this.leads.botReply({
        spaceTenantId: last.tenant_id, userId: last.user_id, text: voice ? `(голосовое) ${text}` : text, about: STEP_NAME[last.step] ?? last.step, stop,
      });
    } catch (e) {
      // человеку не говорим «передала», если это неправда
      this.log.error(`ответ пользователя ${last.user_id} не дошёл до доски: ${(e as Error).message}`);
      if (!stop) return false;
    }
    await this.repo.replied(last.id);
    if (stop) await this.sender.deliver(chatId, STOPPED);
    // продолжение той же мысли вторым сообщением — без второго «спасибо»
    else if (last.first) await this.sender.deliver(chatId, THANKS);
    return true;
  }

  private async onVoice(chatId: string, v: { fileId: string; duration: number }): Promise<boolean> {
    const last = await this.repo.lastSent(chatId);
    if (!last?.waiting || v.duration > VOICE_MAX_SECONDS) return false;
    const audio = await this.sender.fileBuffer(v.fileId);
    if (!audio) return false;
    const text = (await this.ai.transcribeAudio(last.tenant_id, audio, 'voice.ogg').catch(() => ''))?.trim();
    audio.fill(0);
    return text ? this.onReply(chatId, text, true) : false;
  }
}
