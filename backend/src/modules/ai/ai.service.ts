import { sharedSecret } from '../shared-secrets/secrets-registry';
import { Injectable, Logger, Optional } from '@nestjs/common';
import { isPromptEcho, stripHallucinationEdges } from './stt-hallucinations';
import { AiGuardService } from './ai-guard.service';
import { AiSpendService } from './ai-spend.service';
import { inCheck } from './check-context';
import { inLimitSql, isOwnInitiative } from './own-initiative';
import { AiGateway, AiPriority } from './ai-gateway';
import { deadlineSignal, rejectAfter } from './hedge';
import { ConfigService } from '@nestjs/config';
import { createHash } from 'crypto';
import { RedisService } from '../../cache/redis.service';
import { DbService } from '../../database/db.service';
import { AiProvider, KIMI_DEFAULT_MODEL, liveModel, MockAiProvider, mockEmbed, OPENAI_DEFAULT_MODEL, RealAiProvider, RealUsage, TranscribeOpts, TranscriptSegment } from './ai.provider';
import { AiSettingsService } from './ai-settings.service';
import { PromptsService } from '../prompts/prompts.service';
import { maskPII } from './pii';
import { AI_FEATURES, describeFeature, estimateCost, isMockModel } from './usage-catalog';
import { StandupPackage, validateStandupPackage } from './standup-schema';

const CACHE_TTL = 3600;
const estimateTokens = (s: string) => Math.ceil(s.length / 4);

/** #4666: быстрый ответ для того, кто ждёт на экране, и потолок по времени. */
export interface FastOpts {
  fast?: boolean;
  timeoutMs?: number;
  maxTokens?: number;
  /** #5697: см. GenerateOpts.cacheHour */
  cacheHour?: boolean;
}

/**
 * Единая точка egress к LLM/Whisper (master → AI-слой). Маскирование PII встроено
 * и НЕОТКЛЮЧАЕМО для текста, идущего в модель. Кэш ответов в Redis по (tenant + вход).
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger('AI');
  private readonly parserModel: string;
  /** Ключ OpenAI только для демо онбординга (ТЗ-24): у новой компании своего ключа нет. */
  /** Ключ демо — из реестра консоли владельца (§5.6), без него — из .env. */
  private get demoOpenai() { return sharedSecret('DEMO_OPENAI_API_KEY'); }

  constructor(
    config: ConfigService,
    private readonly redis: RedisService,
    private readonly db: DbService,
    private readonly settings: AiSettingsService,
    private readonly prompts: PromptsService,
    private readonly gateway: AiGateway,
    private readonly guard: AiGuardService,
    @Optional() private readonly spend?: AiSpendService,
  ) {
    this.parserModel = config.get<string>('AI_PARSER_MODEL') ?? 'claude-haiku-4-5';
  }

  /**
   * ИИ для демо в онбординге (ТЗ-24, решение 11.10). Свой ключ компании — если есть;
   * иначе ключ демо с сервера (только на демо, с лимитом попыток у вызывающего).
   * null — ни того, ни другого: демо идёт правилами, речь распознаёт браузер.
   */
  async demoAi(tenantId: string): Promise<{
    transcribe: ((audio: Buffer, filename: string) => Promise<string>) | null;
    generate: ((system: string, user: string) => Promise<string>) | null;
  }> {
    const s = await this.settings.resolve(tenantId);
    const own = s.openaiKey || s.anthropicKey || s.openrouterKey || s.kimiKey || s.yandex
      ? new RealAiProvider(s.openaiKey, s.anthropicKey, this.parserModel, s.brainModel, s.openrouterKey, s.kimiKey, s.yandex) : null;
    // ключ демо — наши деньги: под тем же выключателем и бюджетом, что общий ключ
    const demo = this.demoOpenai && (await this.guard.decision().catch(() => null))?.shared !== false
      ? new RealAiProvider(this.demoOpenai, undefined, OPENAI_DEFAULT_MODEL, OPENAI_DEFAULT_MODEL) : null;
    // Whisper — только OpenAI: компания с ключом Anthropic распознаёт речь ключом демо
    const stt = s.openaiKey ? own : demo;
    const llm = own ?? demo;
    return {
      transcribe: stt ? async (audio, filename) => {
        const text = await stt.transcribeAudio(audio, filename);
        // Whisper — по минутам звука; ~4 КБ на секунду webm/opus
        await this.recordUsage(tenantId, 'onboarding_demo', 'whisper-1', 0, 0, false,
          Number(((audio.length / 4000 / 60) * 0.006).toFixed(4))).catch(() => undefined);
        return text;
      } : null,
      generate: llm ? async (system, user) => {
        const text = await llm.generate(system, user, { maxTokens: 700 });
        await this.recordUsage(tenantId, 'onboarding_demo', own ? 'tenant' : OPENAI_DEFAULT_MODEL, 0, 0, false, 0.001).catch(() => undefined);
        return text;
      } : null,
    };
  }

  /**
   * ИИ для демо в Telegram-боте до регистрации (#4619). Организации ещё нет, поэтому
   * расход пишет вызывающий в свою таблицу (telegram_bot_demos), а не в ai_usage.
   * Речь — только ключом демо (DEMO_OPENAI_API_KEY), быстрой моделью (#4666).
   * Текст — ключом демо, иначе общими ключами сервера (Kimi первым, как везде).
   * null — нечем: голосовое просим написать текстом, текст разбираем правилами.
   */
  botDemoAi(): {
    transcribe: ((audio: Buffer, filename: string) => Promise<string>) | null;
    generate: ((system: string, user: string, timeoutMs: number) => Promise<string>) | null;
    model: string | null;
  } {
    const shared = this.guard.peek().shared;
    const demo = shared && this.demoOpenai ? new RealAiProvider(this.demoOpenai, undefined, OPENAI_DEFAULT_MODEL, OPENAI_DEFAULT_MODEL) : null;
    const g = this.settings.globalKeys();
    const global = shared && g.source === 'global'
      ? new RealAiProvider(g.openaiKey, g.anthropicKey, this.parserModel, g.brainModel, g.openrouterKey, g.kimiKey, g.yandex) : null;
    const llm = demo ?? global;
    return {
      transcribe: demo
        ? async (audio, filename) => stripHallucinationEdges(await demo.transcribeAudio(audio, filename, 'QEVO', { fast: true }))
        : null,
      generate: llm
        ? async (system, user, timeoutMs) => {
          const d = deadlineSignal(timeoutMs);
          try {
            // персональные данные из пересланной переписки в модель не уходят
            return await rejectAfter(llm.generate(system, maskPII(user).masked,{ fast: true, maxTokens: 600, signal: d.signal }), d.signal);
          } finally { d.cancel(); }
        }
        : null,
      model: demo ? OPENAI_DEFAULT_MODEL : global ? (g.kimiKey ? KIMI_DEFAULT_MODEL : 'global') : null,
    };
  }

  /**
   * Есть ли у компании настоящая модель (свой ключ или общий). Навыки, где заглушка
   * вместо модели дала бы бессмыслицу (готовый ответ, письмо клиенту, голос), без неё
   * честно молчат, а не показывают «ответ» заглушки.
   */
  async hasModel(tenantId: string): Promise<boolean> {
    return (await this.providerFor(tenantId)).provider.name !== 'mock';
  }

  /** #5478: есть ли чем распознавать речь (ключ OpenAI компании или общий). */
  async hasSpeech(tenantId: string): Promise<boolean> {
    const { provider } = await this.providerFor(tenantId);
    return (provider as { canTranscribe?: () => boolean }).canTranscribe?.() === true;
  }

  /** Лимит ИИ пространства на месяц кончился (#4779): своего ключа нет, общий исчерпан. */
  async limitExhausted(tenantId: string): Promise<boolean> {
    const l = await this.settings.limit(tenantId).catch(() => null);
    return !!l && !l.own && !l.allowed;
  }

  /**
   * Распознаётся ли речь (ТЗ-22): без него итоги встречи не из чего собрать, и экран
   * после звонка показывает короткий вариант. На проде заглушка стоит у компаний без
   * ключа — значит, не умеет; в тестах и разработке считается умеющей, иначе конвейер
   * встреч нельзя было бы проверить без ключа.
   */
  async canTranscribe(tenantId: string): Promise<boolean> {
    const { provider } = await this.providerFor(tenantId);
    if (provider.name === 'mock') return process.env.NODE_ENV !== 'production';
    return provider.canTranscribe?.() ?? false;
  }

  /**
   * Голос (ТЗ-21, этап 7): текст → MP3. null — синтеза нет (нет ключа OpenAI у компании):
   * тогда бриф остаётся текстом. Расход — по знакам (tts-1: $15 за миллион).
   */
  async speak(tenantId: string, text: string, feature = 'morning_voice', voice?: string): Promise<Buffer | null> {
    const { provider } = await this.providerFor(tenantId);
    if (!provider.speak) return null;
    const audio = await this.gateway.run(this.priorityOf(feature), () => provider.speak!(text, voice));
    if (audio) await this.recordUsage(tenantId, feature, 'tts-1', 0, 0, false, Number(((text.length / 1_000_000) * 15).toFixed(4)));
    return audio;
  }

  /** Подпись модели эмбеддингов арендатора: индекс должен помнить, чем его считали. */
  async embedModelFor(tenantId: string): Promise<string> {
    return (await this.providerFor(tenantId)).embedModel;
  }

  /** Провайдер для конкретного арендатора (BYOK: ключ арендатора > глобальный .env). */
  private async providerFor(tenantId: string) {
    // #5618: дневной предел проверок «Обучения агента» — останавливает только их, людей не касается
    if (inCheck()) await this.spend?.assertChecks();
    const s = await this.settings.resolve(tenantId);
    const provider: AiProvider = (s.openaiKey || s.anthropicKey || s.openrouterKey || s.kimiKey || s.yandex)
      ? new RealAiProvider(s.openaiKey, s.anthropicKey, this.parserModel, s.brainModel, s.openrouterKey, s.kimiKey, s.yandex)
      : new MockAiProvider();
    const embedModel = (s.openaiKey || s.openrouterKey) ? 'text-embedding-3-small' : 'mock-embed';
    const brainModel = s.brainModel
      ?? (s.kimiKey ? KIMI_DEFAULT_MODEL : s.anthropicKey ? 'claude-3-5-sonnet' : s.openaiKey ? OPENAI_DEFAULT_MODEL : s.openrouterKey ? 'meta-llama/llama-3.3-70b-instruct:free' : 'mock-llm');
    return { provider, embedModel, brainModel, source: s.source };
  }

  /**
   * Запрос общим ключом — под резервом бюджета месяца (§5.5): оценка резервируется до
   * запроса, после — списывается факт. Не влезает в потолок — как без общего ключа:
   * заглушка, возможности уходят на правила. Свой ключ компании резерв не трогает.
   */
  private async budgeted<T>(
    tenantId: string, feature: string, p: { provider: AiProvider; source: string },
    estUsd: number, run: (provider: AiProvider) => Promise<T>, actualUsd: (result: T, provider: AiProvider) => number,
  ): Promise<T> {
    if (p.source !== 'global') return run(p.provider);
    // бюджет не проверить (база недоступна) — платный запрос не пускаем (§10): правила вместо модели
    const hold = await this.guard.reserve(tenantId, feature, estUsd).catch((e) => {
      this.logger.warn(`резерв бюджета ИИ: ${(e as Error).message}`);
      return false as const;
    });
    if (hold === false) return run(new MockAiProvider());
    if (!hold) return run(p.provider);
    let spent = estUsd;
    try {
      const res = await run(p.provider);
      spent = actualUsd(res, p.provider);
      return res;
    } finally {
      void this.guard.settle(hold, spent).catch(() => undefined);
    }
  }

  transcribe(tenantId: string, audioRefOrText: string): Promise<string> {
    return this.providerFor(tenantId).then((p) => p.provider.transcribe(audioRefOrText)).then(stripHallucinationEdges);
  }

  /** Веб-запись голоса (аудио-буфер) → текст через Whisper (mock → '' при отсутствии ключа). */
  transcribeAudio(tenantId: string, audio: Buffer, filename: string, hint?: string, opts?: TranscribeOpts): Promise<string> {
    // выдумка Whisper на тишине в конце записи («С вами был …») — не речь человека
    return this.providerFor(tenantId).then((p) => p.provider.transcribeAudio(audio, filename, hint, opts))
      // #4808: на тишине модель возвращает сам словарь-подсказку — это не речь
      .then((t) => { const text = stripHallucinationEdges(t); return isPromptEcho(text, hint) ? '' : text; });
  }

  /**
   * То же, но с моделью распознавания — для журнала таймингов (#4666).
   */
  async transcribeAudioWithModel(
    tenantId: string, audio: Buffer, filename: string, hint?: string, opts?: TranscribeOpts,
  ): Promise<{ text: string; model: string }> {
    const { provider } = await this.providerFor(tenantId);
    const said = stripHallucinationEdges(await provider.transcribeAudio(audio, filename, hint, opts));
    const text = isPromptEcho(said, hint) ? '' : said;
    return { text, model: (provider as { lastSttModel?: string }).lastSttModel ?? (provider.name === 'mock' ? 'mock-stt' : 'whisper-1') };
  }

  /**
   * Стенограмма встречи с таймкодами. Куски режет вызывающий — у Whisper лимит 25 МБ.
   * PII здесь не маскируется: замаскировать речь в аудио нельзя. Маскирование применяется
   * дальше, к тексту стенограммы, перед отправкой в LLM на разбор.
   */
  async transcribeSegments(
    tenantId: string, audio: Buffer, filename: string, seconds: number, hint?: string,
  ): Promise<TranscriptSegment[]> {
    const { provider } = await this.providerFor(tenantId);
    const segments = await provider.transcribeSegments(audio, filename, hint);
    // Whisper тарифицируется по минутам звука, а не по токенам — пишем в расход стоимость
    const cost = Number(((Math.max(seconds, 0) / 60) * 0.006).toFixed(4));
    await this.recordUsage(tenantId, 'meeting_transcribe', provider.name === 'mock' ? 'mock-stt' : 'whisper-1', 0, 0, false, cost);
    return segments;
  }

  /**
   * Аналитическая генерация (AI Brain): маскирование PII + метеринг.
   * opts (PromptOps): переопределение модели/лимита и привязка расхода к версии промпта.
   */
  /**
   * Что важнее при заторе.
   *
   * Модель — общий и узкий ресурс, и очередь «кто пришёл, того и обслужили» означает,
   * что человек в поддержке ждёт, пока досчитается ночная сводка. Уровень выводим из
   * названия возможности: так его не нужно проставлять в тридцати местах вызова, и он
   * не разойдётся с правдой, когда появится тридцать первое.
   */
  private priorityOf(feature: string): AiPriority {
    if (feature.startsWith('support')) return 'support';
    if (feature === 'embedding') return 'index';
    if (feature.includes('summary') || feature.includes('digest') || feature.includes('standup')) return 'background';
    // утренний разбор Инфоцентра (#4659) никто не ждёт на экране — уступает людям
    if (feature === 'hub_librarian' || feature === 'hub_learning') return 'background';
    return 'user';
  }

  async generate(
    tenantId: string, system: string, user: string, feature = 'brain',
    opts?: {
      promptVersionId?: string | null; model?: string | null; params?: Record<string, unknown>;
      /** #5309: ключ PromptOps — активная версия вместо system; ключа нет — заводится с текстом из кода. */
      promptKey?: string; promptTitle?: string;
      /** Скриншоты к запросу: без них проверить «сделано» по картинке невозможно. */
      images?: { mime: string; base64: string }[];
    } & FastOpts,
  ): Promise<string> {
    return (await this.generateWithModel(tenantId, system, user, feature, opts)).text;
  }

  /** Запрос этого места поменяли в коде — обновить сохранённую версию, если её не правили люди. */
  refreshPrompt(key: string, body: string): Promise<void> { return this.prompts.refreshGlobalDefault(key, body); }

  /**
   * То же, но с моделью, которая ОТВЕТИЛА. Нужна там, где качество сравнивают по
   * версиям (разбор переписки): модель из настроек и модель после фолбэка — не одно и то же.
   */
  async generateWithModel(
    tenantId: string, system: string, user: string, feature = 'brain',
    opts?: {
      promptVersionId?: string | null; model?: string | null; params?: Record<string, unknown>;
      images?: { mime: string; base64: string }[];
      promptKey?: string; promptTitle?: string;
    } & FastOpts,
  ): Promise<{ text: string; model: string; degraded: boolean; usage?: RealUsage }> {
    // #5309: промпт этого места ведут в PromptOps — берём активную версию (компании или общую)
    if (opts?.promptKey && !opts.promptVersionId) {
      const pr = await this.prompts.resolve(tenantId, opts.promptKey, {}).catch(() => null);
      if (pr) {
        system = pr.body;
        opts = { ...opts, promptVersionId: pr.versionId, model: opts.model ?? pr.model ?? undefined, params: { ...(pr.params ?? {}), ...(opts.params ?? {}) } };
      } else void this.prompts.ensureGlobalDefault(opts.promptKey, system, opts.promptTitle);
    }
    const p = await this.providerFor(tenantId);
    const { brainModel } = p;
    const masked = maskPII(user).masked;
    const model = liveModel(opts?.model) || brainModel;
    const maxTokens = opts?.maxTokens
      ?? (typeof opts?.params?.max_tokens === 'number' ? (opts.params.max_tokens as number) : undefined);
    const inTok = estimateTokens(system + masked);
    let provider: AiProvider = p.provider;
    /*
      #4666: потолок по времени. Человек ждёт на экране — не успела модель, отказ
      «timeout», и вызывающий собирает ответ правилами. Запрос к модели отменяется.
    */
    const dl = opts?.timeoutMs ? deadlineSignal(opts.timeoutMs) : null;
    let text: string;
    try {
      text = await this.budgeted(tenantId, feature, p, estimateCost(model, inTok, maxTokens ?? 1500), (prov) => {
        provider = prov;
        const work = this.gateway.run(this.priorityOf(feature), () => prov.generate(system, masked, {
          model: opts?.model || undefined, maxTokens, images: opts?.images,
          ...(opts?.fast ? { fast: true } : {}), ...(opts?.cacheHour ? { cacheHour: true } : {}), ...(dl ? { signal: dl.signal } : {}),
        }));
        return dl ? rejectAfter(work, dl.signal) : work;
      }, (t, prov) => estimateCost(prov.lastModel || model, inTok, estimateTokens(t)));
    } finally {
      dl?.cancel();
    }
    // Пишем ту модель, которая ОТВЕТИЛА, а не ту, которую просили: при отказе
    // выбранной модели включается фолбэк, и отчёт о расходе показывал бы красивую
    // неправду — «работает gpt-5», хотя отвечала совсем другая.
    await this.recordUsage(
      tenantId, feature, provider.lastModel || model,
      inTok, estimateTokens(text), false, 0, opts?.promptVersionId ?? null, provider.lastUsage,
    );
    /*
      degraded — ключи есть, но ни один бэкенд не ответил (кончились деньги, сбой API),
      и вместо ответа — заглушка. Там, где это важно (разбор встречи), такой ответ нельзя
      выдавать за результат: «готово, 0 задач» прячет сбой и кнопку повтора.
    */
    return { text, model: provider.lastModel || model, degraded: provider.lastModel === 'mock-llm', usage: provider.lastUsage };
  }

  /** Потоковая генерация (Brain «печатается»): маскирование + метеринг как в generate(); onDelta — фрагменты. */
  async generateStream(
    tenantId: string, system: string, user: string, onDelta: (t: string, meta?: { replace?: boolean }) => void, feature = 'brain',
    opts?: { promptVersionId?: string | null; model?: string | null; params?: Record<string, unknown>; fast?: boolean },
  ): Promise<string> {
    const p = await this.providerFor(tenantId);
    const { brainModel } = p;
    const masked = maskPII(user).masked;
    const model = liveModel(opts?.model) || brainModel;
    const maxTokens = typeof opts?.params?.max_tokens === 'number' ? (opts.params.max_tokens as number) : undefined;
    const inTok = estimateTokens(system + masked);
    let provider: AiProvider = p.provider;
    const text = await this.budgeted(tenantId, feature, p, estimateCost(model, inTok, maxTokens ?? 1500), (prov) => {
      provider = prov;
      return this.gateway.run(
        this.priorityOf(feature),
        () => prov.generateStream(system, masked, { model: opts?.model || undefined, maxTokens, ...(opts?.fast ? { fast: true } : {}) }, onDelta),
      );
    }, (t, prov) => estimateCost(prov.lastModel || model, inTok, estimateTokens(t)));
    await this.recordUsage(
      tenantId, feature, provider.lastModel || model,
      estimateTokens(system + masked), estimateTokens(text), false, 0, opts?.promptVersionId ?? null, provider.lastUsage,
    );
    return text;
  }

  /** Эмбеддинг текста (PII маскируется до провайдера) + durable-метеринг. */
  async embed(tenantId: string, text: string, feature = 'embedding'): Promise<number[]> {
    const p = await this.providerFor(tenantId);
    const { embedModel } = p;
    const { masked } = maskPII(text);
    const tok = estimateTokens(masked);
    // Индексация — самая терпеливая работа в системе: пропускаем вперёд всех живых.
    const vec = await this.budgeted(tenantId, feature, p, estimateCost(embedModel, tok, 0),
      (prov) => this.gateway.run(this.priorityOf(feature), () => prov.embed(masked)),
      () => estimateCost(embedModel, tok, 0));
    await this.recordUsage(tenantId, feature, embedModel, estimateTokens(masked), 0, false);
    return vec;
  }

  /** #5688: векторы нашей справки — одни на все пространства, пока процесс жив. */
  private readonly sharedVec = new Map<string, Promise<number[]>>();

  /**
   * Вектор текста, одинакового у всех (справка QEVO). Раньше каждое новое пространство заново
   * оплачивало те же ~1000 кусков. Заглушку не запоминаем: сбой у одного не должен достаться всем.
   */
  async embedShared(tenantId: string, text: string): Promise<number[]> {
    const { embedModel } = await this.providerFor(tenantId);
    const key = `${embedModel}:${createHash('sha256').update(text).digest('hex')}`;
    const hit = this.sharedVec.get(key);
    if (hit) return hit;
    if (this.sharedVec.size >= 3000) this.sharedVec.clear();
    const work = this.embed(tenantId, text);
    this.sharedVec.set(key, work);
    try {
      const vec = await work;
      const stub = mockEmbed(maskPII(text).masked);
      if (vec.length === stub.length && vec.every((x, i) => x === stub[i])) this.sharedVec.delete(key);
      return vec;
    } catch (e) {
      this.sharedVec.delete(key);
      throw e;
    }
  }

  /** Агрегаты ИИ-расхода (мониторинг): вызовы, cache-hit, токены по фичам. */
  /**
   * Расход ИИ: сколько, на что и когда.
   *
   * Отчёт отвечает на три разных вопроса, и все три задавались вслух. «Сколько ушло» —
   * токены и деньги. «На что» — по возможностям системы, включая те, которые за период
   * НЕ сработали ни разу: ноль напротив строки объясняет ощущение «ИИ будто не
   * вызывается» лучше любого объяснения. «Когда» — по дням, чтобы всплеск было видно
   * глазами и можно было вспомнить, что в тот день делали.
   *
   * Деньги считаем здесь, а не берём из базы: `cost_estimate` заполняется только для
   * расшифровки записей, у текстовых моделей там нули, и отчёт показывал бы «0 ₽»
   * при миллионах токенов.
   */
  async usageStats(tenantId: string, days = 30) {
    // #5688: со своим ключом платит клиент — показываем всё; с общим — только то, что идёт в лимит
    const own = (await this.settings.resolve(tenantId)).source === 'tenant';
    const counts = (feature: string) => own || !isOwnInitiative(feature);
    const [rows, byDay] = await Promise.all([
      this.db.many<{
        feature: string; model: string; calls: string; hits: string;
        input_tokens: string; output_tokens: string; stored_cost: string; last_at: Date;
      }>(
        `SELECT feature, model, count(*)::int AS calls, sum((cache_hit)::int)::int AS hits,
                sum(input_tokens)::bigint AS input_tokens, sum(output_tokens)::bigint AS output_tokens,
                sum(cost_estimate) AS stored_cost, max(created_at) AS last_at
           FROM ai_usage
          WHERE tenant_id=$1 AND created_at > now() - ($2 || ' days')::interval
          GROUP BY feature, model`,
        [tenantId, days],
      ),
      this.db.many<{ day: string; calls: string; tokens: string; models: string[] }>(
        `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS day,
                count(*)::int AS calls,
                sum(input_tokens + output_tokens)::bigint AS tokens,
                array_agg(DISTINCT model) AS models
           FROM ai_usage
          WHERE tenant_id=$1 AND created_at > now() - ($2 || ' days')::interval
            AND ($3::boolean OR ${inLimitSql()})
          GROUP BY 1 ORDER BY 1`,
        [tenantId, days, own],
      ),
    ]);

    // Стоимость по дням считаем из тех же строк: отдельный запрос дал бы те же данные
    // ценой второго прохода по таблице.
    const costByDay = new Map<string, number>();
    const byFeature = new Map<string, {
      feature: string; title: string; where: string; group: string;
      calls: number; hits: number; inputTokens: number; outputTokens: number;
      cost: number; models: string[]; mockCalls: number; lastAt: Date | null;
    }>();

    for (const r of rows) {
      if (!counts(r.feature)) continue;
      const input = Number(r.input_tokens ?? 0);
      const output = Number(r.output_tokens ?? 0);
      const calls = Number(r.calls ?? 0);
      // у расшифровки цена уже посчитана по минутам звука — её и берём
      const cost = Number(r.stored_cost ?? 0) || estimateCost(r.model, input, output);
      const info = describeFeature(r.feature);

      const acc = byFeature.get(r.feature) ?? {
        feature: r.feature, title: info.title, where: info.where, group: info.group,
        calls: 0, hits: 0, inputTokens: 0, outputTokens: 0, cost: 0, models: [] as string[],
        mockCalls: 0, lastAt: null as Date | null,
      };
      acc.calls += calls;
      acc.hits += Number(r.hits ?? 0);
      acc.inputTokens += input;
      acc.outputTokens += output;
      acc.cost += cost;
      acc.models.push(r.model);
      if (isMockModel(r.model)) acc.mockCalls += calls;
      if (!acc.lastAt || (r.last_at && r.last_at > acc.lastAt)) acc.lastAt = r.last_at;
      byFeature.set(r.feature, acc);
    }

    // Дневная стоимость: раскладываем расход строк по дням пропорционально нельзя,
    // поэтому считаем отдельно — по тем же правилам, что и итог.
    const dayCost = await this.db.many<{ day: string; cost: string }>(
      `SELECT to_char(created_at::date, 'YYYY-MM-DD') AS day,
              sum(CASE WHEN cost_estimate > 0 THEN cost_estimate ELSE 0 END) AS cost
         FROM ai_usage
        WHERE tenant_id=$1 AND created_at > now() - ($2 || ' days')::interval
          AND ($3::boolean OR ${inLimitSql()})
        GROUP BY 1`,
      [tenantId, days, own],
    );
    for (const d of dayCost) costByDay.set(d.day, Number(d.cost ?? 0));

    const used = [...byFeature.values()].map((f) => ({
      ...f,
      models: [...new Set(f.models)],
      cost: Number(f.cost.toFixed(4)),
      tokens: f.inputTokens + f.outputTokens,
    }));

    // Возможности, которые за период не сработали ни разу. Показываем их наравне
    // с остальными: пустая строка — это ответ, а не отсутствие ответа.
    const idle = AI_FEATURES
      .filter((f) => counts(f.key) && !byFeature.has(f.key))
      .map((f) => ({
        feature: f.key, title: f.title, where: f.where, group: f.group,
        calls: 0, hits: 0, inputTokens: 0, outputTokens: 0, tokens: 0, cost: 0,
        models: [] as string[], mockCalls: 0, lastAt: null as Date | null,
      }));

    const totalCalls = used.reduce((s, f) => s + f.calls, 0);
    const cacheHits = used.reduce((s, f) => s + f.hits, 0);

    return {
      periodDays: days,
      /** #5688: свой ключ — в отчёте всё; общий — без того, что QEVO делает сам */
      ownKey: own,
      totalCalls,
      cacheHits,
      cacheHitRatio: totalCalls ? Number((cacheHits / totalCalls).toFixed(3)) : 0,
      totalTokens: used.reduce((s, f) => s + f.tokens, 0),
      inputTokens: used.reduce((s, f) => s + f.inputTokens, 0),
      outputTokens: used.reduce((s, f) => s + f.outputTokens, 0),
      totalCost: Number(used.reduce((s, f) => s + f.cost, 0).toFixed(4)),
      /** Вызовы, ушедшие в заглушку: конвейер сработал, но думала не модель. */
      mockCalls: used.reduce((s, f) => s + f.mockCalls, 0),
      byFeature: [...used, ...idle].sort((a, b) => b.tokens - a.tokens || a.title.localeCompare(b.title, 'ru')),
      byDay: byDay.map((d) => ({
        day: d.day,
        calls: Number(d.calls ?? 0),
        tokens: Number(d.tokens ?? 0),
        cost: Number((costByDay.get(d.day) ?? 0).toFixed(4)),
        models: d.models ?? [],
      })),
    };
  }

  /**
   * Пробный вызов выбранной модели.
   *
   * Список моделей в настройках приходит из API провайдера, но «модель есть в списке»
   * и «модель отвечает на наши запросы» — разные вещи: часть моделей живёт в другом
   * API, часть недоступна аккаунту. Раньше это выяснялось молча — запрос падал,
   * включался фолбэк, и человек считал, что работает выбранная модель.
   */
  async checkModel(tenantId: string): Promise<{
    requested: string; answered: string | null; ok: boolean; fallback: boolean; error: string | null;
  }> {
    const { provider, brainModel } = await this.providerFor(tenantId);
    try {
      const text = await provider.generate(
        'Ответь одним словом: ок.', 'Проверка связи.', { maxTokens: 20 },
      );
      const answered = provider.lastModel ?? null;
      const ok = !!text?.trim() && answered !== 'mock-llm';
      return {
        requested: brainModel,
        answered,
        ok,
        // фолбэк: ответила не та модель, которую выбрали
        fallback: ok && !!answered && answered !== brainModel,
        error: ok ? null : 'Ни одна модель не ответила — работает встроенная заглушка.',
      };
    } catch (e) {
      return { requested: brainModel, answered: null, ok: false, fallback: false, error: (e as Error).message };
    }
  }

  /** Durable запись расхода ИИ (для метеринга/биллинга/наблюдаемости). promptVersionId — привязка к версии (PromptOps). */
  async recordUsage(
    tenantId: string, feature: string, model: string, inputTokens: number, outputTokens: number, cacheHit: boolean,
    cost = 0, promptVersionId: string | null = null, real?: RealUsage | null,
  ): Promise<void> {
    // категория расхода (ТЗ-33, §22): речь, голос и векторы считаются отдельно от CRM-ИИ
    const category = /whisper|stt/i.test(model) ? 'STT' : /^tts/i.test(model) ? 'TTS' : feature === 'embedding' || /embedding/i.test(model) ? 'EMBEDDINGS' : 'AI_INTERNAL';
    await this.db.query(
      `INSERT INTO ai_usage (tenant_id, feature, model, input_tokens, output_tokens, cache_hit, cost_estimate, prompt_version_id, usage_category, purpose, real_input_tokens, real_output_tokens, cached_tokens, cache_hour_tokens)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [tenantId, feature, model, inputTokens, outputTokens, cacheHit, cost, promptVersionId, category, inCheck() ? 'check' : null, real?.in ?? null, real?.out ?? null, real?.cached ?? null, real?.hour ?? null],
    ).catch((e) => this.logger.warn(`ai_usage write failed: ${(e as Error).message}`));
  }

  /**
   * Маскирует транскрипт, отправляет в LLM, валидирует по схеме.
   * @returns masked-текст (что ушло в модель) + валидированный пакет (или ошибки).
   */
  async maskAndParse(
    tenantId: string,
    transcript: string,
  ): Promise<{ masked: string; pkg: StandupPackage | null; errors: string[] }> {
    const { masked } = maskPII(transcript);

    // PromptOps: версионируемая инструкция парсера (фолбэк — встроенный дефолт провайдера).
    const prompt = await this.prompts.resolve(tenantId, 'standup.parse', {});

    const cacheKey = `ai:parse:${tenantId}:${prompt?.versionId ?? 'default'}:${createHash('sha256').update(masked).digest('hex')}`;
    let raw = await this.redis.getJson<unknown>(cacheKey).catch(() => null);
    if (raw === null) {
      const { provider } = await this.providerFor(tenantId);
      raw = await provider.parseIntents(masked, prompt?.body);
      await this.redis.setJson(cacheKey, raw, CACHE_TTL).catch(() => undefined);
      await this.recordUsage(
        tenantId, 'standup_parse', this.parserModel, estimateTokens(masked), 0, false, 0, prompt?.versionId ?? null,
      );
    }

    const result = validateStandupPackage(raw);
    return { masked, pkg: result.value ?? null, errors: result.errors };
  }
}
