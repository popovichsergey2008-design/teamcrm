import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TelegramRoute, TG_DIRECT_IP, TgReply } from './telegram.route';

/** Сбои установки соединения — запрос до Telegram не дошёл, повтор безопасен. */
const CONNECT_FAILURES = new Set(['UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
/** Попыток и сколько ждать одну: см. TelegramSender.tg. */
const TRIES = 6;
const TRY_MS = 5_000;

/** Отправка сообщений в Telegram. No-op без TELEGRAM_BOT_TOKEN (dev/тесты). */
@Injectable()
export class TelegramSender implements OnModuleInit {
  private readonly logger = new Logger('TelegramSender');
  private readonly token: string | undefined;
  /** Имя бота из настроек (TELEGRAM_BOT_USERNAME): ссылка в профиле не зависит от связи с Telegram. */
  private readonly envName: string | null;
  private readonly route: TelegramRoute;

  constructor(config: ConfigService) {
    this.token = config.get<string>('TELEGRAM_BOT_TOKEN');
    this.envName = String(config.get<string>('TELEGRAM_BOT_USERNAME') ?? '').trim().replace(/^@/, '') || null;
    // пусто — только один путь, через DNS
    this.route = new TelegramRoute(String(config.get<string>('TELEGRAM_DIRECT_IP') ?? TG_DIRECT_IP).trim() || null);
  }

  /** Короткий запрос к Bot API двумя путями (telegram.route), с повтором как у tg(). wait — ждать один раз и дольше. */
  private async api(url: string, o: { method?: string; body?: unknown; wait?: number } = {}): Promise<TgReply> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.route.send({
          url, method: o.method, timeoutMs: o.wait ?? TRY_MS,
          ...(o.body !== undefined ? { body: JSON.stringify(o.body), headers: { 'content-type': 'application/json' } } : {}),
        });
      } catch (e) {
        const code = String((e as { code?: string }).code ?? '');
        if (o.wait || attempt >= TRIES || !(CONNECT_FAILURES.has(code) || code === 'TG_TIMEOUT')) throw e;
        this.logger.warn(`Telegram: нет ответа (${code}), попытка ${attempt + 1}`);
      }
    }
  }

  /** Имя бота узнаём заранее, чтобы первый же профиль после перезапуска получил ссылку. */
  onModuleInit(): void {
    if (this.token) void this.username();
  }

  get enabled() {
    return !!this.token;
  }

  /**
   * Запрос к Bot API с повтором (05.11, переезд в РФ): из России соединение с
   * api.telegram.org проходит в 30–50% попыток — остальные зависают на рукопожатии.
   * Удачный ответ приходит за ~0,3 с, поэтому попытку ждём 5 с, а не 10 по умолчанию,
   * и пробуем до шести раз: доходит ~95%, худшая задержка ~30 с. Повторяем сбои
   * соединения и свой таймаут попытки (в нём запрос почти всегда так и не ушёл); ответ
   * Telegram, даже с ошибкой, не повторяем. Загрузка и скачивание файлов идут со своим, долгим сроком.
   */
  private async tg(url: string, init?: RequestInit): Promise<Response> {
    for (let attempt = 1; ; attempt++) {
      // свой срок на попытку — только у коротких запросов; загрузка голосового и скачивание
      // файла приходят со своим сигналом (им нужно дольше) — повторяем лишь сбой соединения
      const own = init?.signal ? null : AbortSignal.timeout(TRY_MS);
      try {
        return await fetch(url, own ? { ...init, signal: own } : init);
      } catch (e) {
        const code = String((e as { cause?: { code?: string } }).cause?.code ?? '');
        const ownTimeout = !!own?.aborted;
        if (attempt >= TRIES || !(CONNECT_FAILURES.has(code) || ownTimeout)) throw e;
        this.logger.warn(`Telegram: соединение не установилось (${code || 'таймаут попытки'}), попытка ${attempt + 1}`);
      }
    }
  }

  /**
   * Имя бота для ссылки «открыть чат». Спрашиваем у самого Telegram (бот один раз
   * меняют — и ссылка из настроек вела бы в чужой чат), ответ запоминаем до перезапуска.
   *
   * Связь с Telegram из России рвётся (см. tg): раньше профиль ждал getMe до 30 с и,
   * не дождавшись, терял и ссылку «Открыть бота», и отметку «привязан» — люди получали
   * код и не знали, куда его нести (клиенты, 04.12). Теперь ответ не ждём: пока имя не
   * пришло, отдаём TELEGRAM_BOT_USERNAME из настроек; сеть спрашиваем в фоне, один раз
   * за раз, коротко.
   */
  private cachedName: string | null = null;
  private naming: Promise<string | null> | null = null;

  async username(): Promise<string | null> {
    if (!this.token) return null;
    if (this.cachedName) return this.cachedName;
    this.naming ??= this.askName().finally(() => { this.naming = null; });
    if (this.envName) return this.envName;
    return this.naming; // имени в настройках нет — ждём Telegram, но недолго
  }

  private async askName(): Promise<string | null> {
    try {
      const json = parse(await this.api(`https://api.telegram.org/bot${this.token}/getMe`, { wait: TRY_MS }));
      const name = (json?.result?.username as string | undefined) ?? null;
      if (name) this.cachedName = name;
      return name ?? this.envName;
    } catch (e) {
      this.logger.warn(`getMe failed: ${(e as Error).message}`);
      return this.envName; // не запоминаем: связь могла лечь на секунду
    }
  }

  /**
   * Прямая ссылка на присланный файл.
   *
   * Телеграм даёт только идентификатор файла — по нему сначала нужно спросить путь,
   * и лишь потом скачивать. Без этого шага голосовой дейлик уходил в распознавание
   * идентификатором вместо звука и не распознавался вовсе.
   *
   * Ссылка живёт около часа, поэтому получаем её в момент обработки, а не при приёме.
   */
  async fileUrl(fileId: string): Promise<string | null> {
    if (!this.token || !fileId) return null;
    try {
      const json = parse(await this.api(`https://api.telegram.org/bot${this.token}/getFile?file_id=${encodeURIComponent(fileId)}`));
      const path = json?.result?.file_path;
      return path ? `https://api.telegram.org/file/bot${this.token}/${path}` : null;
    } catch (e) {
      this.logger.warn(`getFile failed: ${(e as Error).message}`);
      return null;
    }
  }

  /**
   * Голосовое сообщение (ТЗ-21, утренний бриф): MP3 файлом, с подписью. Telegram
   * принимает голосовые в OGG/OPUS, MP3 и M4A. Возвращает, ушло ли.
   */
  async sendVoice(chatId: string | number, audio: Buffer, caption?: string): Promise<boolean> {
    if (!this.token) return false;
    try {
      const form = new FormData();
      form.append('chat_id', String(chatId));
      form.append('voice', new Blob([new Uint8Array(audio)], { type: 'audio/mpeg' }), 'brief.mp3');
      if (caption) form.append('caption', caption.slice(0, 1000));
      const res = await this.tg(`https://api.telegram.org/bot${this.token}/sendVoice`, { method: 'POST', body: form, signal: AbortSignal.timeout(60_000) });
      return res.ok;
    } catch (e) {
      this.logger.warn(`sendVoice failed: ${(e as Error).message}`);
      return false;
    }
  }

  /**
   * Отправка с ответом, дошло ли (#1525: итоги клиенту). «blocked» — человек остановил
   * бота или удалил чат (Telegram отвечает 403/400 chat not found): туда больше не пишем.
   */
  async deliver(chatId: string | number, text: string): Promise<'ok' | 'blocked' | 'failed'> {
    return (await this.deliverMessage(chatId, text)).status;
  }

  /** То же, но с номером сообщения (#5570: его потом дополняют) и без звука, если нужно. */
  async deliverMessage(chatId: string | number, text: string, o: { silent?: boolean } = {}): Promise<{ status: 'ok' | 'blocked' | 'failed'; messageId: string | null }> {
    const none = (status: 'blocked' | 'failed') => ({ status, messageId: null });
    if (!this.token) return none('failed');
    try {
      const res = await this.api(`https://api.telegram.org/bot${this.token}/sendMessage`, {
        method: 'POST', body: { chat_id: chatId, text: text.slice(0, 4096), disable_web_page_preview: true, ...(o.silent ? { disable_notification: true } : {}) },
      });
      const json = parse(res);
      if (res.ok) return { status: 'ok', messageId: json?.result?.message_id ? String(json.result.message_id) : null };
      const why = String(json?.description ?? '');
      return none(res.status === 403 || /chat not found|user is deactivated/i.test(why) ? 'blocked' : 'failed');
    } catch (e) {
      this.logger.warn(`deliver failed: ${(e as Error).message}`);
      return none('failed');
    }
  }

  /**
   * Вызов Bot API с ответом (#4619: кнопки бота, «печатает…», имя и описание бота).
   * Без токена — null; сбой сети или отказ Telegram — тоже null, с записью в журнал:
   * бот не должен ронять обработку вебхука из-за того, что Telegram не принял кнопку.
   */
  async call<T = unknown>(method: string, body: Record<string, unknown>): Promise<T | null> {
    const r = await this.callFull<T>(method, body);
    return r.ok ? (r.result as T) : null;
  }

  /**
   * То же, но с кодом и описанием отказа — опросу (#5173) важно отличать 409 «getUpdates
   * уже держит другой экземпляр» и «стоит вебхук» от сетевого сбоя. waitMs — свой срок
   * запроса, без повторов (long polling ждёт дольше обычных 5 с и повторяет сам).
   */
  async callFull<T = unknown>(method: string, body: Record<string, unknown>, init?: { waitMs?: number }): Promise<{ ok: boolean; result?: T; status?: number; description?: string }> {
    if (!this.token) {
      this.logger.debug(`(no token) ${method}`);
      return { ok: false, description: 'no token' };
    }
    try {
      const res = await this.api(`https://api.telegram.org/bot${this.token}/${method}`, { method: 'POST', body, wait: init?.waitMs });
      const json = parse(res);
      if (!res.ok || !json?.ok) {
        const description = String(json?.description ?? res.status).slice(0, 200);
        this.logger.warn(`${method} отклонён: ${description}`);
        return { ok: false, status: res.status, description };
      }
      return { ok: true, result: json.result as T, status: res.status };
    } catch (e) {
      this.logger.warn(`${method} failed: ${(e as Error).message}`);
      return { ok: false, description: (e as Error).message };
    }
  }

  /** Скачать присланный файл (голосовое демо, #4619). Больше maxBytes — не качаем. */
  async fileBuffer(fileId: string, maxBytes = 8 * 1024 * 1024): Promise<Buffer | null> {
    const url = await this.fileUrl(fileId);
    if (!url) return null;
    try {
      // один путь замер на середине файла — вторая попытка пойдёт другим
      const res = await this.api(url, { wait: 12_000 }).catch(() => this.api(url, { wait: 20_000 }));
      if (!res.ok) return null;
      return res.body.length > maxBytes ? null : res.body;
    } catch (e) {
      this.logger.warn(`download failed: ${(e as Error).message}`);
      return null;
    }
  }

  async sendMessage(chatId: string | number, text: string, replyMarkup?: unknown): Promise<void> {
    if (!this.token) {
      this.logger.debug(`(no token) -> ${chatId}: ${text.slice(0, 80)}`);
      return;
    }
    try {
      await this.api(`https://api.telegram.org/bot${this.token}/sendMessage`, { method: 'POST', body: { chat_id: chatId, text, reply_markup: replyMarkup } });
    } catch (e) {
      this.logger.warn(`sendMessage failed: ${(e as Error).message}`);
    }
  }
}

/** Ответ Bot API; не JSON (обрыв, страница ошибки) — null. */
function parse(r: TgReply): any {
  try { return JSON.parse(r.body.toString('utf8')); } catch { return null; }
}
