import { noteMoneyError, providerOfUrl } from './money-errors';
import { dropHallucinations } from './stt-hallucinations';
import { hedge, HedgeRun } from './hedge';
import { createHash } from 'crypto';
import { Logger } from '@nestjs/common';
import { AppException } from '../../common/http/app-exception';

const providerLog = new Logger('AiProvider');

/**
 * Провайдеры AI. Реальные Whisper/Anthropic используются при наличии ключей в env,
 * иначе — детерминированный mock (конвейер полностью работает и тестируется без секретов).
 * Парсер mock'а понимает мини-DSL: "#<id> done 120m", "#<id> progress blocker: ...".
 */
/** Точечные переопределения из версии промпта (PromptOps): модель/лимит токенов под конкретный промпт. */
export interface GenerateOpts {
  model?: string;
  maxTokens?: number;
  /**
   * Картинки к запросу: скриншоты из задачи, которые модель должна ПОСМОТРЕТЬ.
   *
   * Нужны проверке выполнения: «сделал» в задаче обычно доказывают снимком экрана,
   * и без картинки проверять нечего. Формат общий для обоих провайдеров, различия
   * в теле запроса живут ниже, в самих вызовах.
   */
  images?: { mime: string; base64: string }[];
  /**
   * #4666: человек ждёт ответа на экране — быстрые модели внахлёст (Kimi без
   * рассуждения, gpt-4o-mini, …) вместо «думающей» K3. См. hedge.ts.
   */
  fast?: boolean;
  /** Отмена запроса: вызывающий поставил потолок по времени и уже не ждёт. */
  signal?: AbortSignal;
  /** #5697: просить Kimi хранить начало запроса час, а не пять минут (запись вдвое дороже, повтор в 10 раз дешевле). */
  cacheHour?: boolean;
}

/** Распознавание речи: короткая команда — быстрой моделью (#4666). */
export interface TranscribeOpts {
  fast?: boolean;
}

/** Реплика стенограммы: время от начала записи + текст. */
export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
}

/** cached — вход по сниженной цене; hour — записано на час. Обе части входят в in. */
export interface RealUsage { in: number; out: number; cached?: number; hour?: number }

export interface AiProvider {
  name: string;
  /** Какая модель ответила на самом деле — заполняется после generate. */
  lastModel?: string;
  /** #5618: токены по счёту поставщика (usage в ответах) — для учёта денег. */
  lastUsage?: RealUsage;
  transcribe(audioRefOrText: string): Promise<string>;
  /** Транскрипция загруженного аудио-буфера (веб-запись голоса) → текст. '' если реальный Whisper недоступен. */
  transcribeAudio(audio: Buffer, filename: string, hint?: string, opts?: TranscribeOpts): Promise<string>;
  /**
   * Транскрипция С ТАЙМКОДАМИ (стенограмма встречи). Куски длинной записи нарезает
   * вызывающий: у Whisper лимит 25 МБ на запрос. [] — распознавание недоступно.
   */
  /** hint — словарь встречи (имена, рабочие слова): заметно снижает число ошибок распознавания. */
  transcribeSegments(audio: Buffer, filename: string, hint?: string): Promise<TranscriptSegment[]>;
  /** schemaHint — версионируемая инструкция парсера (PromptOps); при отсутствии берётся встроенный дефолт. */
  parseIntents(maskedText: string, schemaHint?: string): Promise<unknown>;
  embed(text: string): Promise<number[]>;
  /** Аналитическая генерация (AI Brain): system + user → текст ответа. */
  generate(system: string, user: string, opts?: GenerateOpts): Promise<string>;
  /** Потоковая генерация: onDelta вызывается по мере поступления фрагментов; возвращает полный текст. */
  /** onDelta: кусок ответа; meta.replace — стрим оборвался, пришёл весь ответ заново (заменить показанное). */
  generateStream(system: string, user: string, opts: GenerateOpts | undefined, onDelta: (text: string, meta?: { replace?: boolean }) => void): Promise<string>;
  /** Синтез речи (ТЗ-21, утренний бриф): MP3 или null, если синтеза нет (нет ключа OpenAI). */
  speak?(text: string, voice?: string): Promise<Buffer | null>;
  /** Есть ли распознавание речи (Whisper): без ключа OpenAI записи остаются без стенограммы. */
  canTranscribe?(): boolean;
}

export const EMBED_DIM = 1536;

/** Детерминированный псевдо-эмбеддинг (1536, единичной длины) — для dev/CI без ключей. */
export function mockEmbed(text: string): number[] {
  const seed = createHash('sha256').update(text).digest();
  // xorshift128, засеянный первыми байтами хеша
  let a = seed.readUInt32LE(0) || 1, b = seed.readUInt32LE(4) || 2, c = seed.readUInt32LE(8) || 3, d = seed.readUInt32LE(12) || 4;
  const rnd = () => {
    const t = a ^ (a << 11);
    a = b; b = c; c = d;
    d = (d ^ (d >>> 19) ^ (t ^ (t >>> 8))) >>> 0;
    return d / 0xffffffff;
  };
  const v = new Array(EMBED_DIM);
  let norm = 0;
  for (let i = 0; i < EMBED_DIM; i++) { const x = rnd() * 2 - 1; v[i] = x; norm += x * x; }
  norm = Math.sqrt(norm) || 1;
  for (let i = 0; i < EMBED_DIM; i++) v[i] /= norm;
  return v;
}

function parseMockDsl(text: string): unknown {
  const actions: any[] = [];
  const segments = text.split(/[;\n]+/).map((s) => s.trim()).filter(Boolean);
  for (const seg of segments) {
    const idMatch = seg.match(/#(\d+)/);
    if (!idMatch) continue;
    const action: any = { task_id: idMatch[1] };
    const low = seg.toLowerCase();

    if (/\b(done|готов|сделал|закрыл|завершил)\b/.test(low)) action.status_change = 'DONE';
    else if (/\b(progress|в работе|делаю|начал|приступил)\b/.test(low)) action.status_change = 'IN_PROGRESS';
    else if (/\b(todo|вернул|отложил)\b/.test(low)) action.status_change = 'TODO';

    const t = low.match(/(\d+)\s*(m|min|мин|минут[аы]?|h|ч|час[аов]*)/);
    if (t) {
      const n = Number(t[1]);
      action.time_logged_minutes = /^(h|ч|час)/.test(t[2]) ? n * 60 : n;
    }
    const bl = seg.match(/(?:blocker|блокер|заблок\w*)\s*[:\-—]?\s*(.+)$/i);
    if (bl) action.blocker_detected = bl[1].trim();

    actions.push(action);
  }
  return { actions, confidence: actions.length ? 0.92 : 0 };
}

/**
 * Детерминированный разбор стенограммы без LLM: реплика вида «Имя: беру/сделаю…»
 * считается договорённостью и превращается в задачу. Формат ответа — тот же JSON,
 * что вернула бы модель, поэтому вся цепочка валидации работает как на проде.
 */
function mockMeetingAnalysis(transcript: string): string {
  const lines = transcript.split('\n').filter(Boolean);
  const tasks = lines
    .map((l) => /^\[[\d:]+\]\s*([^:]{2,40}):\s*(.*(?:беру|сделаю|подготовлю|займусь).*)$/i.exec(l))
    .filter((m): m is RegExpExecArray => !!m)
    .slice(0, 5)
    .map((m) => ({
      title: m[2].trim().slice(0, 120),
      description: null,
      assignee: m[1].trim(),
      deadline: null,
      quote: m[0].replace(/^\[[\d:]+\]\s*/, ''),
    }));
  return JSON.stringify({
    summary: `Разобрано реплик: ${lines.length}. (Демо-разбор: подключите ключ ИИ для осмысленной сводки.)`,
    decisions: [],
    risks: [],
    tasks,
  });
}

/**
 * Повестка без LLM: берём факты из материала и подаём их пунктами.
 *
 * Ничего не выдумываем — как и настоящая модель по своей инструкции. Разница только
 * в том, что живая модель переформулирует факт в вопрос, а здесь он остаётся фактом.
 */
function mockAgenda(user: string): string {
  const facts = user.split('\n')
    .filter((line) => line.trim().startsWith('•'))
    .map((line) => line.trim().replace(/^•\s*/, '— '));
  return facts.length ? facts.join('\n') : '— Обсудить текущие дела';
}

/** #5198: ключи ИИ есть, но ни один поставщик не ответил (счёт, доступ, сеть). */
export const AI_UNAVAILABLE_TEXT = 'ИИ сейчас недоступен: поставщики нейросети не отвечают. Попробуйте чуть позже. Если повторяется — напишите в поддержку или подключите свой ключ в «Настройки → Интеграции → ИИ».';

export class MockAiProvider implements AiProvider {
  name = 'mock';
  async transcribe(audioRefOrText: string): Promise<string> {
    // текстовый дейлик: ref в формате "text:<содержимое>" → транскрипт = содержимое
    if (audioRefOrText.startsWith('text:')) return audioRefOrText.slice(5);
    // голос без реального Whisper — канонический заглушечный транскрипт
    return audioRefOrText;
  }
  async transcribeAudio(_audio: Buffer, _filename: string, _hint?: string): Promise<string> {
    void _audio; void _filename; void _hint; // без ключа OpenAI распознать запись нельзя — пусто (UI подскажет)
    return '';
  }
  async transcribeSegments(_audio: Buffer, _filename: string): Promise<TranscriptSegment[]> {
    void _audio; void _filename;
    return [];
  }
  async parseIntents(maskedText: string, _schemaHint?: string): Promise<unknown> {
    void _schemaHint; // mock понимает мини-DSL и не нуждается в инструкции
    return parseMockDsl(maskedText);
  }
  async embed(text: string): Promise<number[]> {
    return mockEmbed(text);
  }
  /** failed — ключи есть, но ни один поставщик не ответил (#5198): тогда говорим это прямо. */
  async generate(_system: string, user: string, _opts?: GenerateOpts, failed = false): Promise<string> {
    void _opts;
    // Разбор встречи: без LLM собираем ответ по схеме прямо из стенограммы —
    // берём реплики с явной договорённостью. Это делает путь «встреча → задача»
    // проверяемым на CI, где ключей ИИ нет.
    if (/стенограмму рабочей встречи/.test(_system)) return mockMeetingAnalysis(user);
    // «Кратко» итогов встречи (ТЗ-22): без LLM — честная заглушка по числу реплик
    if (/краткие итоги рабочей встречи/.test(_system)) {
      const lines = user.split('\n').filter((l) => l.trim()).length;
      return `Разобрано реплик: ${lines}. (Демо-итоги: подключите ключ ИИ для осмысленной сводки.)`;
    }
    // Повестка встречи: факты уже собраны правилами, «формулировка» без LLM —
    // это те же факты пунктами. Путь «встреча → повестка» остаётся проверяемым на CI.
    if (/секретарь встречи/i.test(_system)) return mockAgenda(user);
    // #5198: «в базе знаний не нашлось» при упавших поставщиках вводило в заблуждение —
    // искали ошибку в базе знаний, а не работал ИИ
    if (failed) return AI_UNAVAILABLE_TEXT;
    const hasCtx = /\[\d+\]/.test(user);
    return hasCtx
      ? 'На основе найденных материалов из архива компании (см. источники ниже). [1]\n\n(Демо-ответ: подключите ключ Kimi, OpenAI или Anthropic в «Настройки → Интеграции → ИИ».)'
      : 'В базе знаний не нашлось релевантных материалов по этому вопросу.';
  }
  async generateStream(system: string, user: string, opts: GenerateOpts | undefined, onDelta: (t: string) => void): Promise<string> {
    // mock: без LLM реального стрима нет — эмулируем «печать», отдавая ответ по словам
    const full = await this.generate(system, user, opts);
    for (const part of full.split(/(\s+)/)) if (part) onDelta(part);
    return full;
  }
}

/** Реальный провайдер (OpenAI Whisper + Anthropic) — активен только при наличии ключей. */
/*
  Kimi (Moonshot AI, 19.10): OpenAI-совместимый chat/completions. Когда у компании выбрана
  модель Kimi, вся текстовая работа ИИ идёт через неё, остальные ключи — запасной путь.
  Речи, озвучки и эмбеддингов у Kimi нет: расшифровка встреч, голос и поиск по базе знаний
  остаются на ключе OpenAI (или OpenRouter для эмбеддингов).
*/
export const KIMI_BASE_URL = 'https://api.moonshot.ai/v1';
/*
  #5696 (29.12.2026): Kimi отключает всю серию K2 в конце декабря. Общая модель — kimi-k3.2-flash:
  на наших данных быстрее и втрое дешевле kimi-k2.6 и чаще права (помощник 20 из 24 против 11).
*/
export const KIMI_DEFAULT_MODEL = 'kimi-k3.2-flash';
/** Модели, которые Kimi отключает или уже отключил. */
export const isRetiredModel = (m?: string | null) => /^(kimi-k2|moonshot-v1)/i.test(m ?? '');
/** Выбрана отключаемая модель (в настройках, промпте или .env) — работаем на общей. */
export const liveModel = <T extends string | null | undefined>(m: T): T | string => (isRetiredModel(m) ? KIMI_DEFAULT_MODEL : m);
const kimiFastModel = () => liveModel(process.env.KIMI_FAST_MODEL || KIMI_DEFAULT_MODEL);
/** Поставщик говорит, что такой модели нет или она закрыта, — поможет другая модель тем же ключом. */
export const isModelGone = (msg: string) =>
  /not found the model|model[_ ]not[_ ]found|model.{0,80}(not (exist|found|available|supported)|does not exist|no longer|deprecat|discontinu|retired)|HTTP 404\b/i.test(msg);

/*
  25.12.2026: общая модель OpenAI. gpt-5.4-mini ($0,75/$4,5) за час прогонов съедала счёт, а
  gpt-4o-mini OpenAI отключает 14.01.2027. gpt-6-luna ($0,1/$0,5) — её официальная замена;
  запасная — gpt-5.6-luna ($0,2/$1,2). Меняются без выкладки: AI_FAST_OPENAI_MODEL, OPENAI_BACKUP_MODEL.
*/
export const OPENAI_DEFAULT_MODEL = 'gpt-6-luna';
export const OPENAI_BACKUP_MODEL = process.env.OPENAI_BACKUP_MODEL || 'gpt-5.6-luna';

/** #4808: модель с рассуждением (gpt-5.x, gpt-6, o-серия) — свой формат лимита токенов. */
export function isReasoningModel(model: string): boolean {
  return /^(?:openai\/)?(?:gpt-5|gpt-6|o\d)/i.test(model) && !/chat-latest|search-api/i.test(model);
}
// #4921: K3.1 Pro — тест вместо K3 для разбора и постановки задач (дешевле K3: $2/$10 против $3/$15)
export const KIMI_FALLBACK_MODELS = ['kimi-k3.2-flash', 'kimi-k3.1-pro', 'kimi-k3'];
export const isKimiModel = (m?: string | null) => /^kimi/i.test(m ?? '');

/*
  Kimi на паузе (19.11.2026). Кончились деньги на счёте («suspended due to insufficient balance»)
  или ключ отозван — раньше каждый запрос сначала стучался в Kimi (до трёх попыток) и лишь потом
  шёл к запасной модели: лишние секунды на каждом ответе. Теперь такая ошибка ставит Kimi на паузу
  на KIMI_PAUSE_MS: запросы сразу идут к запасной модели, а по истечении паузы следующий запрос
  снова пробует Kimi сам. Пополнили счёт — Kimi вернётся без перезапуска и без чьих-то действий.
  Пауза — по ключу: у каждой компании свой ключ и свой счёт.
*/
const KIMI_PAUSE_MS = 10 * 60_000;
const kimiPausedUntil = new Map<string, number>();
/** Ошибка, после которой бессмысленно стучаться ещё: нет денег, ключ не принят, доступ закрыт. */
export const isKimiAccountError = (msg: string) =>
  /insufficient|balance|suspend|recharge|quota|billing|invalid[_ ]api[_ ]key|unauthori[sz]ed|HTTP 40[123]\b/i.test(msg);
const kimiKeyOf = (key: string | null | undefined) => (key ?? '').slice(-12);
export function kimiPaused(key: string | null | undefined, now = Date.now()): boolean {
  const until = kimiPausedUntil.get(kimiKeyOf(key));
  if (!until) return false;
  if (until <= now) { kimiPausedUntil.delete(kimiKeyOf(key)); return false; }
  return true;
}
export function noteKimiResult(key: string | null | undefined, error: string | null, now = Date.now()): void {
  const k = kimiKeyOf(key);
  if (!k) return;
  if (error === null) { if (kimiPausedUntil.delete(k)) providerLog.log('Kimi снова отвечает — пауза снята'); return; }
  noteMoneyError('kimi', key, error);
  if (isKimiAccountError(error) && !kimiPausedUntil.has(k)) {
    kimiPausedUntil.set(k, now + KIMI_PAUSE_MS);
    providerLog.warn(`Kimi на паузе ${KIMI_PAUSE_MS / 60_000} мин: ${error.slice(0, 160)} — работает запасная модель, потом проверю снова`);
  }
}

/*
  Yandex AI Studio (16.11): OpenAI-совместимый chat/completions. Модели в выборе — «yandex:<id>»
  (yandex:yandexgpt/latest): у самого Яндекса адрес gpt://<каталог>/<id>, каталог знает ключ.
  Из России отвечает напрямую — поэтому он и запасной путь, когда OpenAI или Kimi недоступны.
*/
export const YANDEX_BASE_URL = 'https://llm.api.cloud.yandex.net/v1';
export const YANDEX_PREFIX = 'yandex:';
export const isYandexModel = (m?: string | null) => (m ?? '').startsWith(YANDEX_PREFIX);
/** Запасная модель Яндекса: отвечает за ~1 с и держит русский лучше прочих в каталоге. */
export const YANDEX_FALLBACK_MODEL = process.env.YANDEX_FALLBACK_MODEL || 'yandexgpt/latest';
/** Чат-модели Яндекса в выборе, если список не отдался (ноябрь 2026). */
export const YANDEX_KNOWN_MODELS = ['yandexgpt/latest', 'yandexgpt-5.1/latest', 'yandexgpt-lite/latest', 'aliceai-llm/latest', 'aliceai-llm-flash/latest', 'deepseek-v4-flash/latest', 'deepseek-v4.1-flash/latest', 'qwen3.6-35b-a3b/latest'];

/**
 * Рассуждение Kimi. У K3 оно всегда включено и по умолчанию «max» — это минуты и
 * дорогой выход на каждый мелкий вызов (подписи, черновики, разбор сообщений). Для
 * внутренних задач хватает «low»; KIMI_REASONING_EFFORT меняет это без выкладки кода.
 */
/**
 * Запас сверх потолка вызывающего (26.11.2026). Потолки ставились под краткие ответы
 * gpt-4o-mini, а длинный JSON (разбор созвона, чата) по-русски в них не влезал и резался
 * посреди — разбор терял всё. Платим за фактический ответ, краткость задаёт промпт.
 */
export const OUT_HEADROOM = 4000;

/** Потолок ответа для OpenAI без рассуждения: с запасом, но не выше предела модели. */
export function openaiOutCap(model: string, maxTokens: number): number {
  // gpt-4o, gpt-4o-mini, gpt-4.1*: предел ответа 16 384 (у 4.1 больше — берём общий)
  if (/^gpt-4o|^gpt-4\.1/i.test(model)) return Math.min(maxTokens + OUT_HEADROOM, 16_384);
  return maxTokens; // предел неизвестен — не рискуем отказом
}

function kimiExtras(model: string): { body: Record<string, unknown>; reserve: number } {
  if (/^kimi-k3/i.test(model)) {
    const effort = process.env.KIMI_REASONING_EFFORT || 'low';
    // рассуждение входит в max_completion_tokens: без запаса ответ обрывается пустым
    return { body: { reasoning_effort: effort }, reserve: effort === 'low' ? 8000 : 32000 };
  }
  return { body: {}, reserve: 16000 }; // новая серия, правил которой ещё не знаем
}

export class RealAiProvider implements AiProvider {
  name = 'real';

  /**
   * Синтез речи OpenAI (tts-1): говорит по-русски, ~1–2 ₽ за утренний бриф. Только с
   * ключом OpenAI — у OpenRouter и Anthropic синтеза нет. Предел запроса — 4096 знаков.
   */
  canTranscribe(): boolean {
    return !!this.openaiKey;
  }

  async speak(text: string, voice = 'alloy'): Promise<Buffer | null> {
    if (!this.openaiKey) return null;
    const res = await fetch('https://api.openai.com/v1/audio/speech', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.openaiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: 'tts-1', voice, input: text.slice(0, 4096), response_format: 'mp3' }),
      signal: AbortSignal.timeout(120_000),
    });
    if (!res.ok) throw new Error(`TTS HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
    return Buffer.from(await res.arrayBuffer());
  }
  /**
   * Модель, которая ДЕЙСТВИТЕЛЬНО ответила.
   *
   * Выбранная модель может не принять запрос — устарела, недоступна аккаунту, живёт
   * в другом API. Тогда срабатывает фолбэк, и раньше об этом никто не узнавал:
   * в расход писалась запрошенная модель, а отвечала другая. Отчёт показывал красивую
   * неправду, а «почему ответы не похожи на выбранную модель» оставалось загадкой.
   */
  lastModel?: string;
  constructor(
    private readonly openaiKey: string | undefined,
    private readonly anthropicKey: string | undefined,
    private readonly model: string,
    private readonly brainModel?: string,
    private readonly openrouterKey?: string,
    private readonly kimiKey?: string,
    /** Yandex AI Studio: ключ API и каталог (gpt://<каталог>/…). */
    private readonly yandex?: { key: string; folder: string } | null,
  ) {
    this.brainModel = liveModel(brainModel);
  }

  /** Запрос в Яндекс: id без префикса «yandex:», адрес модели — с каталогом. */
  private yandexChat(model: string, system: string, user: string, maxTokens: number, signal?: AbortSignal): Promise<string> {
    const y = this.yandex!;
    const id = model.startsWith(YANDEX_PREFIX) ? model.slice(YANDEX_PREFIX.length) : model;
    // у YandexGPT потолок ответа 8000
    return this.chatCompletion(`${YANDEX_BASE_URL}/chat/completions`, y.key, `gpt://${y.folder}/${id}`, system, user, Math.min(maxTokens, 8000),
      { Authorization: `Api-Key ${y.key}`, 'OpenAI-Project': y.folder }, [], signal);
  }

  /** Модель Kimi для запроса: явная модель Kimi, иначе выбранная у компании, иначе K3. */
  private kimiModelFor(model: string): string {
    if (isKimiModel(model)) return model;
    if (isKimiModel(this.brainModel)) return this.brainModel!;
    return KIMI_DEFAULT_MODEL;
  }

  /**
   * Идёт ли запрос в Kimi первым. Да — если просят модель Kimi или у компании выбрана
   * модель Kimi: «вся работа ИИ на Kimi» значит и навыки, у которых в пресете записана
   * чужая модель (агенты, библиотека промптов). Без выбора модели и с одним ключом Kimi —
   * тоже Kimi.
   */
  private kimiFirst(model: string): boolean {
    if (!this.kimiKey) return false;
    return isKimiModel(model) || isKimiModel(this.brainModel) || !model;
  }

  lastUsage?: RealUsage;
  /** Запасной путь и ускоритель шлют несколько запросов — платим за каждый, поэтому складываем. */
  private noteUsage(u: any, hour = false): void {
    const i = Number(u?.prompt_tokens ?? u?.input_tokens); const o = Number(u?.completion_tokens ?? u?.output_tokens ?? 0);
    if (!Number.isFinite(i) || i <= 0) return;
    const cached = (this.lastUsage?.cached ?? 0) + (Number(u?.prompt_tokens_details?.cached_tokens ?? u?.cached_tokens) || 0);
    const kept = (this.lastUsage?.hour ?? 0) + (hour ? Number(u?.prompt_tokens_details?.cache_write_tokens) || 0 : 0);
    this.lastUsage = {
      in: (this.lastUsage?.in ?? 0) + i, out: (this.lastUsage?.out ?? 0) + (Number.isFinite(o) ? o : 0),
      ...(cached ? { cached } : {}), ...(kept ? { hour: kept } : {}),
    };
  }

  private kimiBody(model: string, system: string, content: unknown, maxTokens: number, stream = false, cacheHour = false) {
    const x = kimiExtras(model);
    return JSON.stringify({
      model, max_completion_tokens: maxTokens + x.reserve, ...x.body, ...(stream ? { stream: true } : {}),
      ...(cacheHour ? { prompt_cache_options: { mode: 'implicit', ttl: '1h' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content }],
    });
  }

  private async kimiChat(
    model: string, system: string, user: string, maxTokens: number, images: { mime: string; base64: string }[] = [],
    signal?: AbortSignal, cacheHour = false,
  ): Promise<string> {
    // K3 мультимодальный: картинки — тем же форматом image_url, что у OpenAI
    const content: unknown = images.length
      ? [
        { type: 'text', text: user },
        ...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } })),
      ]
      : user;
    // на паузе (нет денег на счёте) — сразу к запасной модели, без похода в сеть
    if (kimiPaused(this.kimiKey)) throw new Error('Kimi на паузе: счёт не пополнен — отвечает запасная модель');
    const res = await fetchNet(`${KIMI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.kimiKey}`, 'content-type': 'application/json' },
      body: this.kimiBody(model, system, content, maxTokens, false, cacheHour),
      // рассуждение K3 занимает время: ждём дольше, чем обычную модель
      signal: withSignal(AbortSignal.timeout(Number(process.env.KIMI_TIMEOUT_MS ?? 180_000)), signal),
    });
    const json: any = await res.json().catch(() => ({}));
    if (json?.error) {
      const msg = typeof json.error === 'string' ? json.error : (json.error.message || JSON.stringify(json.error));
      noteKimiResult(this.kimiKey, msg);
      throw new Error(msg);
    }
    if (!res.ok) { noteKimiResult(this.kimiKey, `HTTP ${res.status}`); throw new Error(`HTTP ${res.status}`); }
    noteKimiResult(this.kimiKey, null);
    this.noteUsage(json?.usage, cacheHour);
    // рассуждение приходит отдельно (reasoning_content) — в ответ идёт только content
    return json?.choices?.[0]?.message?.content ?? '';
  }

  private async kimiStream(model: string, system: string, user: string, maxTokens: number, onDelta: (t: string) => void, signal?: AbortSignal): Promise<string> {
    if (kimiPaused(this.kimiKey)) throw new Error('Kimi на паузе: счёт не пополнен — отвечает запасная модель');
    const res = await fetchNet(`${KIMI_BASE_URL}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.kimiKey}`, 'content-type': 'application/json' },
      body: this.kimiBody(model, system, user, maxTokens, true),
      signal: withSignal(AbortSignal.timeout(Number(process.env.KIMI_TIMEOUT_MS ?? 180_000)), signal),
    });
    if (!res.ok) {
      const msg = `HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`;
      noteKimiResult(this.kimiKey, msg);
      throw new Error(msg);
    }
    noteKimiResult(this.kimiKey, null);
    let full = '';
    await this.readSSE(res, (o) => { this.noteUsage(o?.usage ?? o?.choices?.[0]?.usage); const d = o?.choices?.[0]?.delta?.content; if (d) { full += d; onDelta(d); } });
    return full;
  }

  /** Вызов OpenAI-совместимого chat/completions (OpenAI и OpenRouter — один формат). Бросает ошибку API. */
  private async chatCompletion(
    url: string, key: string, model: string, system: string, user: string, maxTokens: number,
    extraHeaders: Record<string, string> = {}, images: { mime: string; base64: string }[] = [],
    signal?: AbortSignal,
  ): Promise<string> {
    // Картинки идут списком блоков рядом с текстом — формат OpenAI и OpenRouter общий.
    const content: unknown = images.length
      ? [
        { type: 'text', text: user },
        ...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.base64}` } })),
      ]
      : user;
    /*
      #4808: модели с рассуждением (gpt-5.x, o-серия) не принимают max_tokens, а их лимит
      включает и само рассуждение — даём запас и просим думать коротко: здесь ждёт человек.
    */
    const reasoning = isReasoningModel(model);
    const res = await fetchNet(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...extraHeaders },
      body: JSON.stringify({
        model,
        ...(reasoning ? { max_completion_tokens: Math.max(maxTokens * 4, 2000), reasoning_effort: 'low' } : { max_tokens: url.startsWith('https://api.openai.com/') ? openaiOutCap(model, maxTokens) : maxTokens }),
        messages: [{ role: 'system', content: system }, { role: 'user', content }],
      }),
      ...(signal ? { signal } : {}),
    });
    const json: any = await res.json().catch(() => ({}));
    if (json?.error) {
      const msg = typeof json.error === 'string' ? json.error : (json.error.message || JSON.stringify(json.error));
      noteMoneyError(providerOfUrl(url), key, `HTTP ${res.status}: ${json.error?.code ?? ''} ${msg}`);
      throw new Error(msg);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    this.noteUsage(json?.usage);
    return json?.choices?.[0]?.message?.content ?? '';
  }

  private async anthropicChat(
    model: string, system: string, user: string, maxTokens: number,
    images: { mime: string; base64: string }[] = [],
    signal?: AbortSignal,
  ): Promise<string> {
    // У Anthropic картинка — блок с base64-источником; порядок «сначала снимки,
    // потом вопрос» модель понимает лучше, чем наоборот.
    const content: unknown = images.length
      ? [
        ...images.map((i) => ({ type: 'image', source: { type: 'base64', media_type: i.mime, data: i.base64 } })),
        { type: 'text', text: user },
      ]
      : user;
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': this.anthropicKey!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      // запас сверх потолка, как у Kimi; у Claude 3.5 предел ответа 8192 — больший запрос он отклоняет целиком
      body: JSON.stringify({ model, max_tokens: Math.min(maxTokens + OUT_HEADROOM, 8192), system, messages: [{ role: 'user', content }] }),
      ...(signal ? { signal } : {}),
    });
    const json: any = await res.json().catch(() => ({}));
    if (json?.error) {
      noteMoneyError('anthropic', this.anthropicKey, String(json.error?.message ?? ''));
      throw new Error(json.error?.message || JSON.stringify(json.error));
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    this.noteUsage(json?.usage);
    return json?.content?.[0]?.text ?? '';
  }

  async transcribe(audioRefOrText: string): Promise<string> {
    if (audioRefOrText.startsWith('text:')) return audioRefOrText.slice(5);
    if (!this.openaiKey) return audioRefOrText;
    // audioRefOrText — URL временного аудио (Telegram file). Скачиваем и шлём в Whisper.
    const audio = await fetch(audioRefOrText).then((r) => r.arrayBuffer());
    return this.whisper(Buffer.from(audio), 'audio.ogg');
  }

  async transcribeAudio(audio: Buffer, filename: string, hint?: string, opts?: TranscribeOpts): Promise<string> {
    if (!this.openaiKey) return '';
    // словарь нужен и короткой команде: без него «QEVO» слышится как «Тим Сирей»,
    // а сотрудник, записанный в базе латиницей, превращается в кого-то другого
    /*
      #4666: короткая команда — быстрой моделью распознавания (gpt-4o-mini-transcribe):
      отвечает быстрее и реже сочиняет «Продолжение следует…» на коротком клипе.
      Модель не принята ключом — тот же клип в whisper-1, человек ничего не замечает.
    */
    const fastModel = process.env.STT_FAST_MODEL ?? 'gpt-4o-mini-transcribe';
    if (opts?.fast && fastModel && fastModel !== 'whisper-1') {
      try {
        const json = await this.whisperRaw(audio, filename || 'audio.webm', 'json', hint, fastModel);
        if (typeof json?.text === 'string') { this.lastSttModel = fastModel; return json.text; }
      } catch (e) {
        if (e instanceof AppException) throw e; // пустой счёт: вторая модель того же ключа не поможет
        providerLog.warn(`быстрое распознавание ${fastModel}: ${(e as Error).message} — whisper-1`);
      }
    }
    this.lastSttModel = 'whisper-1';
    // #4792: короткой команде — не больше 45 с и на запасной модели: при плохой связи
    // человек ждал до пяти минут (20 с быстрой + 300 с whisper-1), и окно «крутилось»
    if (opts?.fast) {
      const json = await this.whisperRaw(audio, filename || 'audio.webm', 'json', hint, 'whisper-1', 45_000);
      return json?.text ?? '';
    }
    return this.whisper(audio, filename || 'audio.webm', hint);
  }

  /** Чем распознали последнюю запись — для журнала таймингов. */
  lastSttModel?: string;

  async transcribeSegments(audio: Buffer, filename: string, hint?: string): Promise<TranscriptSegment[]> {
    if (!this.openaiKey) return [];
    const json = await this.whisperRaw(audio, filename || 'audio.mp3', 'verbose_json', hint);
    const segments = Array.isArray(json?.segments) ? json.segments : [];
    // на тишине Whisper сочиняет фразы из роликов — убираем их до стенограммы
    return dropHallucinations(segments.map((s: any) => ({
      start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text ?? '').trim(),
      noSpeechProb: Number(s.no_speech_prob), avgLogprob: Number(s.avg_logprob),
    })).filter((s: { text: string }) => s.text.length > 0))
      .map(({ start, end, text }) => ({ start, end, text }));
  }

  /** OpenAI Whisper: аудио-буфер → распознанный текст. */
  private async whisper(audio: Buffer, filename: string, hint?: string): Promise<string> {
    const json = await this.whisperRaw(audio, filename, 'json', hint);
    return json?.text ?? '';
  }

  /**
   * Общий вызов Whisper. verbose_json даёт сегменты с таймкодами — основа стенограммы.
   *
   * Язык указываем явно: на коротких и шумных записях определение языка ошибается,
   * и русская речь распознаётся как похожая на слух латиница.
   *
   * hint — словарь встречи: имена участников и рабочие слова. Whisper принимает его
   * как контекст и заметно реже коверкает то, чего не ожидает: «на Юру» вместо
   * «на евро», «стенограмма» вместо «синаграмма».
   */
  private async whisperRaw(audio: Buffer, filename: string, format: 'json' | 'verbose_json', hint?: string, model = 'whisper-1', timeoutMs?: number): Promise<any> {
    const form = new FormData();
    form.append('file', new Blob([new Uint8Array(audio)]), filename);
    form.append('model', model);
    form.append('response_format', format);
    form.append('language', 'ru');
    if (hint) form.append('prompt', hint.slice(0, 880)); // Whisper читает не больше ~224 токенов
    /*
      #4998 (19.11.2026): связь до OpenAI идёт через выходной узел и изредка рвётся —
      «fetch failed», и человек надиктовывал одно и то же по три раза. Обрыв сети
      (не ответ сервера с ошибкой) — повторяем один раз через секунду.
    */
    const send = () => fetch('https://api.openai.com/v1/audio/transcriptions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.openaiKey!}` },
      body: form,
      // час записи режется на куски, но каждый кусок — минуты; короткой команде столько не надо
      signal: AbortSignal.timeout(timeoutMs ?? (model === 'whisper-1' ? 300_000 : 20_000)),
    });
    const res = await send().catch(async (e: Error) => {
      if (e?.name === 'TimeoutError' || !/fetch failed|ECONNRESET|socket|network|terminated/i.test(String(e?.message))) throw e;
      providerLog.warn(`распознавание: сеть оборвалась (${e.message}) — повтор`);
      await new Promise((r) => setTimeout(r, 1000));
      return send();
    });
    if (!res.ok) {
      const body = (await res.text().catch(() => '')).slice(0, 200);
      /*
        29.11.2026: на счёте OpenAI кончились деньги — голос не распознавался нигде, а человек
        видел «ошибку сервера». Счёт пустой — говорим прямо; второй модели не мучаем.
      */
      noteMoneyError('openai', this.openaiKey, `HTTP ${res.status}: ${body}`);
      if (res.status === 429 && /no credits|insufficient_quota|billing|exceeded your current quota/i.test(body)) {
        throw new AppException('UNPROCESSABLE', 'Распознавание речи временно недоступно: закончился баланс сервиса распознавания. Напишите текстом — мы уже знаем и пополняем.', { reason: 'stt_no_credits' });
      }
      throw new Error(`Whisper HTTP ${res.status}: ${body}`);
    }
    return res.json();
  }

  async parseIntents(maskedText: string, schemaHint?: string): Promise<unknown> {
    const hint0 = schemaHint ??
      'Верни СТРОГО JSON {"actions":[{"task_id":number,"status_change":"DONE|IN_PROGRESS|TODO",' +
      '"time_logged_minutes":number,"blocker_detected":string}],"confidence":0..1}. ' +
      'Только JSON, без пояснений.';
    // Разбор стендапа — тоже работа ИИ: с Kimi идёт через Kimi, а не только через Anthropic
    if (this.kimiKey && (isKimiModel(this.brainModel) || !this.anthropicKey)) {
      try {
        const text = await this.kimiChat(this.kimiModelFor(''), hint0, maskedText, 1024);
        this.lastModel = this.kimiModelFor('');
        return JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
      } catch (e) {
        providerLog.warn(`parseIntents: kimi — ${(e as Error).message}`);
        if (!this.anthropicKey) return { actions: [], confidence: 0 };
      }
    }
    if (!this.anthropicKey) return new MockAiProvider().parseIntents(maskedText, schemaHint);
    const hint = schemaHint ??
      'Верни СТРОГО JSON {"actions":[{"task_id":number,"status_change":"DONE|IN_PROGRESS|TODO",' +
      '"time_logged_minutes":number,"blocker_detected":string}],"confidence":0..1}. ' +
      'Только JSON, без пояснений.';
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': this.anthropicKey,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: this.model,
        max_tokens: 1024,
        system: hint,
        messages: [{ role: 'user', content: maskedText }],
      }),
    });
    const json: any = await res.json();
    const text = json?.content?.[0]?.text ?? '{}';
    try {
      return JSON.parse(text.replace(/^```json\s*|\s*```$/g, ''));
    } catch {
      return { actions: [], confidence: 0 };
    }
  }

  async generate(system: string, user: string, opts?: GenerateOpts): Promise<string> {
    if (opts?.fast) {
      try {
        return await this.generateFast(system, user, opts);
      } catch (e) {
        // потолок вышел — дальше правила у вызывающего; не вышел — обычный путь
        if (opts.signal?.aborted) throw e;
        providerLog.warn(`быстрые модели не ответили: ${(e as Error).message} — обычный путь`);
      }
    }
    const maxTokens = opts?.maxTokens ?? 1500;
    const sig = opts?.signal;
    const model = liveModel(opts?.model) || this.brainModel || '';
    const isYandex = isYandexModel(model);
    const isOpenRouter = model.includes('/') && !isYandex; // id вида vendor/model[:free] → OpenRouter
    const OR_URL = 'https://openrouter.ai/api/v1/chat/completions';
    const ORH = { 'HTTP-Referer': 'https://qevo.one', 'X-Title': 'QEVO' };
    const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

    // Упорядоченные попытки: сначала выбранная модель/провайдер, затем ЛЮБОЙ рабочий бэкенд (чтобы
    // из-за неудачной free-модели не сваливаться в mock, когда есть рабочий ключ).
    const imgs = opts?.images ?? [];
    const attempts: { name: string; usedModel: string; ifGone?: boolean; run: () => Promise<string> }[] = [];
    const kimiModel = this.kimiModelFor(model);
    const kimiFirst = this.kimiFirst(model) && !isYandex;
    // выбрана модель Яндекса — она первой
    if (isYandex && this.yandex) attempts.push({ name: `yandex(${model})`, usedModel: model, run: () => this.yandexChat(model, system, user, maxTokens, sig) });
    if (kimiFirst) attempts.push({ name: `kimi(${kimiModel})`, usedModel: kimiModel, run: () => this.kimiChat(kimiModel, system, user, maxTokens, imgs, sig, opts?.cacheHour) });
    // #4921: новая модель Kimi (K3.1 Pro) недоступна аккаунту или упала — сначала прежняя K3,
    // а не чужой провайдер: разбор задач должен остаться на Kimi
    if (kimiFirst && /^kimi-k3\.1/i.test(kimiModel)) attempts.push({ name: 'kimi(kimi-k3)', usedModel: 'kimi-k3', run: () => this.kimiChat('kimi-k3', system, user, maxTokens, imgs, sig) });
    // #5696: модель у Kimi закрыли — другая модель тем же ключом: у компании он может быть единственным
    const kimiSpare = kimiModel === KIMI_DEFAULT_MODEL ? 'kimi-k3.1-pro' : KIMI_DEFAULT_MODEL;
    if (kimiFirst) attempts.push({ name: `kimi(${kimiSpare})`, usedModel: kimiSpare, ifGone: true, run: () => this.kimiChat(kimiSpare, system, user, maxTokens, imgs, sig) });
    if (isOpenRouter && this.openrouterKey) attempts.push({ name: `openrouter(${model})`, usedModel: model, run: () => this.chatCompletion(OR_URL, this.openrouterKey!, model, system, user, maxTokens, ORH, imgs, sig) });
    if (this.anthropicKey && (!model || /^claude/i.test(model))) attempts.push({ name: `anthropic(${model || 'default'})`, usedModel: model || 'claude-3-5-sonnet-latest', run: () => this.anthropicChat(model || 'claude-3-5-sonnet-latest', system, user, maxTokens, imgs, sig) });
    // запасной путь — Яндекс (16.11): из России отвечает напрямую, когда OpenAI или Kimi за каналом недоступны
    const yandexBackup = this.yandex && !isYandex
      ? { name: `yandex(${YANDEX_FALLBACK_MODEL})`, usedModel: `${YANDEX_PREFIX}${YANDEX_FALLBACK_MODEL}`, run: () => this.yandexChat(YANDEX_FALLBACK_MODEL, system, user, maxTokens, sig) }
      : null;
    if (this.openaiKey && !isOpenRouter && !isKimiModel(model) && !isYandex) attempts.push({ name: `openai(${model || OPENAI_DEFAULT_MODEL})`, usedModel: model || OPENAI_DEFAULT_MODEL, run: () => this.chatCompletion(OPENAI_URL, this.openaiKey!, model || OPENAI_DEFAULT_MODEL, system, user, maxTokens, {}, imgs, sig) });
    // фолбэки на любой доступный ключ: первым — Яндекс, он не зависит от обходного канала
    if (yandexBackup) attempts.push(yandexBackup);
    if (this.openaiKey) attempts.push({ name: 'openai(fallback)', usedModel: OPENAI_BACKUP_MODEL, run: () => this.chatCompletion(OPENAI_URL, this.openaiKey!, OPENAI_BACKUP_MODEL, system, user, maxTokens, {}, imgs, sig) });
    if (this.anthropicKey) attempts.push({ name: 'anthropic(fallback)', usedModel: 'claude-3-5-sonnet-latest', run: () => this.anthropicChat('claude-3-5-sonnet-latest', system, user, maxTokens, imgs, sig) });
    if (this.kimiKey && !kimiFirst) attempts.push({ name: 'kimi(fallback)', usedModel: kimiModel, run: () => this.kimiChat(kimiModel, system, user, maxTokens, imgs, sig) });
    if (this.openrouterKey) attempts.push({ name: 'openrouter(fallback)', usedModel: isOpenRouter ? model : 'meta-llama/llama-3.3-70b-instruct:free', run: () => this.chatCompletion(OR_URL, this.openrouterKey!, isOpenRouter ? model : 'meta-llama/llama-3.3-70b-instruct:free', system, user, maxTokens, ORH, imgs, sig) });

    let lastError = '';
    for (const a of attempts) {
      if (a.ifGone && !isModelGone(lastError)) continue;
      // вызывающий больше не ждёт — не перебираем остальные ключи впустую
      if (sig?.aborted) throw new Error('timeout');
      try {
        const t = await a.run();
        if (t && t.trim()) { this.lastModel = a.usedModel; return t; }
        providerLog.warn(`generate: ${a.name} — пустой ответ`);
        lastError = '';
      } catch (e) {
        lastError = (e as Error).message;
        providerLog.warn(`generate: ${a.name} — ошибка: ${(e as Error).message}`);
      }
    }
    this.lastModel = 'mock-llm'; // ни один бэкенд не ответил — работает заглушка
    return new MockAiProvider().generate(system, user, opts, attempts.length > 0);
  }

  /**
   * Быстрый ответ (#4666): быстрые модели внахлёст, первая непустая побеждает.
   *
   * Kimi остаётся первым, если он основной у компании, — но без рассуждения
   * (KIMI_FAST_MODEL, по умолчанию общая модель Kimi). Через AI_FAST_HEDGE_MS
   * без ответа параллельно спрашиваем следующую модель: человек ждёт на экране,
   * а лишний короткий запрос стоит доли цента.
   */
  private async generateFast(system: string, user: string, opts: GenerateOpts): Promise<string> {
    const maxTokens = opts.maxTokens ?? 600;
    const kimiFast = kimiFastModel();
    const runs: HedgeRun[] = [];
    const kimi: HedgeRun | null = this.kimiKey
      ? { name: `kimi(${kimiFast})`, usedModel: kimiFast, run: (s) => this.kimiChat(kimiFast, system, user, maxTokens, [], s) }
      : null;
    const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';
    const others: HedgeRun[] = [];
    /*
      #4808, заказчик: «поменять нейроагента на более высокий». Постановка голосом и текстом,
      ответы бота — первой общая модель OpenAI (с 25.12 — gpt-6-luna, была gpt-5.4-mini);
      ключ его не знает — тут же следующий по списку, человек ничего не замечает.
    */
    const openaiFast = process.env.AI_FAST_OPENAI_MODEL || OPENAI_DEFAULT_MODEL;
    if (this.openaiKey) others.push({ name: `openai(${openaiFast})`, usedModel: openaiFast, run: (s) => this.chatCompletion(OPENAI_URL, this.openaiKey!, openaiFast, system, user, maxTokens, {}, [], s) });
    if (this.anthropicKey) others.push({ name: 'anthropic(haiku)', usedModel: 'claude-3-5-haiku-latest', run: (s) => this.anthropicChat('claude-3-5-haiku-latest', system, user, maxTokens, [], s) });
    if (this.yandex) others.push({ name: 'yandex(yandexgpt-lite)', usedModel: `${YANDEX_PREFIX}yandexgpt-lite/latest`, run: (s) => this.yandexChat('yandexgpt-lite/latest', system, user, maxTokens, s) });
    if (this.openrouterKey && !this.openaiKey) others.push({ name: 'openrouter(gpt-4o-mini)', usedModel: 'openai/gpt-4o-mini', run: (s) => this.chatCompletion('https://openrouter.ai/api/v1/chat/completions', this.openrouterKey!, 'openai/gpt-4o-mini', system, user, maxTokens, { 'HTTP-Referer': 'https://qevo.one', 'X-Title': 'QEVO' }, [], s) });
    const openaiFirst = !!this.openaiKey && process.env.AI_FAST_PREFER !== 'kimi';
    if (kimi && !openaiFirst && this.kimiFirst(opts.model || this.brainModel || '')) runs.push(kimi, ...others);
    else runs.push(...others, ...(kimi ? [kimi] : []));
    // запасная модель OpenAI — последней страховкой
    if (this.openaiKey && openaiFast !== OPENAI_BACKUP_MODEL) runs.push({ name: `openai(${OPENAI_BACKUP_MODEL})`, usedModel: OPENAI_BACKUP_MODEL, run: (s) => this.chatCompletion(OPENAI_URL, this.openaiKey!, OPENAI_BACKUP_MODEL, system, user, maxTokens, {}, [], s) });
    // модель с рассуждением отвечает за 1,5–3 с — внахлёст зовём следующую позже
    const r = await hedge(runs, Number(process.env.AI_FAST_HEDGE_MS ?? (openaiFirst && isReasoningModel(openaiFast) ? 2500 : 700)), opts.signal);
    this.lastModel = r.usedModel;
    return r.text;
  }

  /** Читает SSE-поток fetch-ответа, вызывая onData для каждого data-события (JSON). */
  private async readSSE(res: Response, onData: (obj: any) => void): Promise<void> {
    const reader = (res.body as ReadableStream<Uint8Array> | null)?.getReader();
    if (!reader) throw new Error('нет тела потока');
    const decoder = new TextDecoder();
    let buf = '';
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith('data:')) continue;
        const payload = line.slice(5).trim();
        if (payload === '[DONE]') return;
        try { onData(JSON.parse(payload)); } catch { /* keep-alive / частичная строка — пропускаем */ }
      }
    }
  }

  /** Потоковый chat/completions (OpenAI/OpenRouter). */
  private async openaiStream(url: string, key: string, model: string, system: string, user: string, maxTokens: number, onDelta: (t: string) => void, extraHeaders: Record<string, string> = {}, signal?: AbortSignal): Promise<string> {
    const res = await fetch(url, {
      method: 'POST',
      ...(signal ? { signal } : {}),
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...extraHeaders },
      // #5222: модели с рассуждением (gpt-5.x) не принимают max_tokens — как в chatCompletion
      body: JSON.stringify({
        model, stream: true,
        // #5618: без этого OpenAI не присылает в потоке, сколько токенов посчитал
        ...(url.startsWith('https://api.openai.com/') ? { stream_options: { include_usage: true } } : {}),
        ...(isReasoningModel(model) ? { max_completion_tokens: Math.max(maxTokens * 4, 2000), reasoning_effort: 'low' } : { max_tokens: maxTokens }),
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let full = '';
    await this.readSSE(res, (o) => { this.noteUsage(o?.usage ?? o?.choices?.[0]?.usage); const d = o?.choices?.[0]?.delta?.content; if (d) { full += d; onDelta(d); } });
    return full;
  }

  /** Потоковый Anthropic messages. */
  private async anthropicStream(model: string, system: string, user: string, maxTokens: number, onDelta: (t: string) => void): Promise<string> {
    const res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': this.anthropicKey!, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxTokens, system, stream: true, messages: [{ role: 'user', content: user }] }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let full = '';
    await this.readSSE(res, (o) => { if (o?.type === 'content_block_delta' && o?.delta?.text) { full += o.delta.text; onDelta(o.delta.text); } });
    return full;
  }

  async generateStream(system: string, user: string, opts: GenerateOpts | undefined, onDelta: (t: string, meta?: { replace?: boolean }) => void): Promise<string> {
    const maxTokens = opts?.maxTokens ?? 1500;
    // #5171 п. 3: помним, что уже показали, — при откате на обычную генерацию не дублировать
    let sent = '';
    const tap = (t: string) => { sent += t; onDelta(t); };
    const model = liveModel(opts?.model) || this.brainModel || '';
    const isYandex = isYandexModel(model);
    const isOpenRouter = model.includes('/') && !isYandex;
    const ORH = { 'HTTP-Referer': 'https://qevo.one', 'X-Title': 'QEVO' };
    /*
      #5223: простой вопрос — быстрая модель без рассуждения, первые слова через 1–2 с.
      Основная модель с рассуждением (K3.1 Pro) молчала по 10–20 с, прежде чем начать.
      Не вышло — обычный путь ниже; показанное уже начало ответа учитывается так же.
    */
    if (opts?.fast && !sent) {
      const kimiFast = kimiFastModel();
      /*
        #5222 (прогон набора): K2.6 изредка молчит по две минуты — ответ шёл 120 с. Нет первых
        слов за FAST_FIRST_MS — бросаем и идём обычным путём; весь быстрый поток — не дольше 40 с.
      */
      const ctl = new AbortController();
      const firstWait = setTimeout(() => ctl.abort(new Error('быстрая модель молчит')), Number(process.env.AI_FAST_FIRST_MS ?? 8000));
      const sig = AbortSignal.any([ctl.signal, AbortSignal.timeout(40_000)]);
      const tapFast = (t: string) => { clearTimeout(firstWait); tap(t); };
      try {
        /*
          #5222: прогон набора — K2.6 ошибался в арифметике цен; первой — быстрая модель OpenAI.
          #5242 (14.12): канал до OpenAI подвисал — первые слова не шли 8 с, и ответ уходил основной
          модели ещё на 40+ с (74 с вместо 2,5). Теперь страховка: нет первых слов за AI_FAST_HEDGE_MS
          (2,5 с) — параллельно запускаем Kimi; отвечает та, что заговорила первой, вторая отменяется.
        */
        const openaiFast = process.env.AI_FAST_OPENAI_MODEL || OPENAI_DEFAULT_MODEL;
        const canOpenai = !!this.openaiKey && process.env.AI_FAST_PREFER !== 'kimi';
        const canKimi = !!this.kimiKey && !kimiPaused(this.kimiKey);
        type Lane = { id: string; model: string; ctl: AbortController; run: Promise<string> | null; failed: boolean };
        const lanes: Lane[] = [];
        let winner: Lane | null = null;
        let decide!: (l: Lane | null) => void;
        const decided = new Promise<Lane | null>((r) => { decide = r; });
        const settle = () => { if (!winner && lanes.length && lanes.every((l) => l.failed) && !pendingHedge) decide(null); };
        let pendingHedge = false;
        const launch = (id: string, model: string, go: (tapL: (t: string) => void, signal: AbortSignal) => Promise<string>) => {
          const lane: Lane = { id, model, ctl: new AbortController(), run: null, failed: false };
          const tapL = (t: string) => {
            if (!winner) { winner = lane; clearTimeout(firstWait); clearTimeout(hedge); for (const o of lanes) if (o !== lane) o.ctl.abort(new Error('другая модель ответила быстрее')); decide(lane); }
            if (winner === lane) tapFast(t);
          };
          lane.run = go(tapL, AbortSignal.any([lane.ctl.signal, sig]));
          lane.run.then((full) => {
            if (!winner && full?.trim()) { winner = lane; for (const o of lanes) if (o !== lane) o.ctl.abort(new Error('другая модель ответила быстрее')); decide(lane); } else if (!winner) { lane.failed = true; settle(); }
          })
            .catch(() => {
              lane.failed = true;
              // OpenAI упал сразу (ошибка, а не молчание) — Kimi запускаем, не дожидаясь страховочной паузы
              if (lane.id === 'openai' && pendingHedge) { clearTimeout(hedge); startKimi(); }
              settle();
            });
          lanes.push(lane);
        };
        const startKimi = () => { pendingHedge = false; if (canKimi && !winner && !lanes.some((l) => l.id === 'kimi')) launch('kimi', kimiFast, (t, sg) => this.kimiStream(kimiFast, system, user, maxTokens, t, sg)); settle(); };
        if (canOpenai) launch('openai', openaiFast, (t, sg) => this.openaiStream('https://api.openai.com/v1/chat/completions', this.openaiKey!, openaiFast, system, user, maxTokens, t, {}, sg));
        pendingHedge = canOpenai && canKimi;
        const hedge = setTimeout(startKimi, canOpenai ? Number(process.env.AI_FAST_HEDGE_MS ?? 2500) : 0);
        sig.addEventListener('abort', () => { if (!winner) decide(null); }, { once: true });
        if (!canOpenai && !canKimi) decide(null);
        const lane = await decided;
        clearTimeout(hedge);
        if (lane?.run) {
          const full = await lane.run;
          this.lastModel = lane.model;
          if (full && full.trim()) return full;
        }
      } catch (e) {
        providerLog.warn(`быстрый поток: ${(e as Error).message} — обычный путь`);
        if (sent) { const full = await this.generate(system, user, { ...opts, fast: false }); if (full) onDelta(full, { replace: true }); return full; }
      } finally {
        clearTimeout(firstWait);
      }
    }
    try {
      let full = '';
      if (isYandex && this.yandex) {
        const y = this.yandex;
        full = await this.openaiStream(`${YANDEX_BASE_URL}/chat/completions`, y.key, `gpt://${y.folder}/${model.slice(YANDEX_PREFIX.length)}`, system, user, maxTokens, tap,
          { Authorization: `Api-Key ${y.key}`, 'OpenAI-Project': y.folder });
      } else if (this.kimiFirst(model)) full = await this.kimiStream(this.kimiModelFor(model), system, user, maxTokens, tap);
      else if (isOpenRouter && this.openrouterKey) full = await this.openaiStream('https://openrouter.ai/api/v1/chat/completions', this.openrouterKey, model, system, user, maxTokens, tap, ORH);
      else if (this.anthropicKey && (!model || /^claude/i.test(model))) full = await this.anthropicStream(model || 'claude-3-5-sonnet-latest', system, user, maxTokens, tap);
      else if (this.openaiKey && !isOpenRouter && !isKimiModel(model)) full = await this.openaiStream('https://api.openai.com/v1/chat/completions', this.openaiKey, model || OPENAI_DEFAULT_MODEL, system, user, maxTokens, tap);
      else throw new Error('нет бэкенда для стрима');
      if (full && full.trim()) return full;
      throw new Error('пустой поток');
    } catch (e) {
      // стрим не удался → обычная генерация (полный набор фолбэков) одним куском, чтобы не терять ответ
      providerLog.warn(`generateStream fallback: ${(e as Error).message}`);
      const full = await this.generate(system, user, opts);
      if (full) {
        // показанный кусок — начало полного ответа: дошлём хвост; иначе заменим целиком
        if (!sent) onDelta(full);
        else if (full.startsWith(sent)) { if (full.length > sent.length) onDelta(full.slice(sent.length)); }
        else onDelta(full, { replace: true });
      }
      return full;
    }
  }

  async embed(text: string): Promise<number[]> {
    const input = text.slice(0, 8000);
    // OpenAI напрямую, иначе через OpenRouter (та же модель text-embedding-3-small → 1536, совместимо
    // с уже проиндексированными чанками). Так ключ OpenRouter полностью заменяет OpenAI и для поиска.
    if (this.openaiKey) {
      try { const v = await this.embedVia('https://api.openai.com/v1/embeddings', this.openaiKey, 'text-embedding-3-small', input); if (v) return v; } catch { /* фолбэк ниже */ }
    }
    if (this.openrouterKey) {
      try {
        const v = await this.embedVia('https://openrouter.ai/api/v1/embeddings', this.openrouterKey, 'openai/text-embedding-3-small', input, { 'HTTP-Referer': 'https://qevo.one', 'X-Title': 'QEVO' });
        if (v) return v;
      } catch { /* mock ниже */ }
    }
    return mockEmbed(text);
  }

  /** Эмбеддинг через OpenAI-совместимый endpoint; возвращает null при неверной размерности (страховка колонки vector(1536)). */
  private async embedVia(url: string, key: string, model: string, input: string, extraHeaders: Record<string, string> = {}): Promise<number[] | null> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'content-type': 'application/json', ...extraHeaders },
      body: JSON.stringify({ model, input }),
    });
    const json: any = await res.json();
    if (json?.error) noteMoneyError(providerOfUrl(url), key, `HTTP ${res.status}: ${json.error?.code ?? ''} ${json.error?.message ?? ''}`);
    const vec = json?.data?.[0]?.embedding;
    return Array.isArray(vec) && vec.length === EMBED_DIM ? vec : null;
  }
}

/** Обрыв сети, а не ответ сервиса: повтор имеет смысл (как TelegramSender). */
const NET_FAILURES = new Set([
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET', 'ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'EPIPE', 'EAI_AGAIN',
]);

export function netCode(e: unknown): string | null {
  const c = (e as { cause?: { code?: string; name?: string } })?.cause;
  const code = String(c?.code ?? '');
  return code || (c?.name === 'SocketError' ? 'UND_ERR_SOCKET' : null);
}

/**
 * fetch к модели через туннели на старом сервере (26.11.2026). Изредка соединение рвётся
 * («fetch failed») — раньше это сразу уходило к запасной модели, а запасной OpenAI идёт
 * тем же путём и рвался вместе с ним: вместо ответа заглушка. Теперь один повтор при
 * сетевом обрыве (не при ошибке сервиса и не при отмене), а в лог — код и через сколько.
 */
export async function fetchNet(url: string, init: RequestInit, attempts = 2): Promise<Response> {
  const t0 = Date.now();
  for (let i = 1; ; i++) {
    try {
      return await fetch(url, init);
    } catch (e) {
      const code = netCode(e);
      const sec = Math.round((Date.now() - t0) / 1000);
      const host = url.replace(/^https?:\/\/([^/]+).*$/, '$1');
      if (!code || !NET_FAILURES.has(code) || init.signal?.aborted || i >= attempts) {
        throw new Error(`${(e as Error).message}${code ? ` (${code}, ${host}, через ${sec} с)` : ''}`);
      }
      providerLog.warn(`сеть до ${host}: ${code} через ${sec} с — повтор`);
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
}

/** Свой таймаут запроса плюс отмена вызывающим (если она есть). */
function withSignal(own: AbortSignal, outer?: AbortSignal): AbortSignal {
  return outer ? AbortSignal.any([own, outer]) : own;
}
