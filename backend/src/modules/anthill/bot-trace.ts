/**
 * #5127: след ответа QEVO-бота — то, что показывает «Как бот думал» под ответом.
 *
 * Зачем: обучать бота можно только видя, что он сделал: какой промпт (и какая его версия)
 * участвовал, что решил планировщик, какие инструменты звались, с чем и сколько ждали.
 * След хранится у сообщения ассистента (ai_messages.trace) и отдаётся вместе с ним.
 */
export interface BotTraceTool {
  tool: string;
  params: Record<string, unknown>;
  ms: number;
  /** Размер ответа инструмента и число источников — видно, нашёл он что-то или нет. */
  chars: number;
  sources: number;
  error?: boolean;
}

export interface BotTrace {
  startedAt: string;
  /** Полное время ответа. */
  ms: number;
  /** #5223: сколько прошло до готового плана (выбор инструментов) и шёл ли ответ быстрой моделью. */
  planMs?: number;
  answerFast?: boolean;
  /** rules — без модели (переход, быстрая команда, direct-инструмент); model — с моделью. */
  path: 'rules' | 'model';
  /** Быстрая команда, узнанная правилами, если была. */
  fast: string | null;
  skill: string | null;
  /** Промпты и их версии, участвовавшие в ответе — ключи совпадают с «Настройки бота → Промпты». */
  prompts: { key: string; version: number | null }[];
  plan: {
    calls: { tool: string; params: Record<string, unknown> }[];
    actions: { tool: string; params: Record<string, unknown> }[];
    skill: string | null;
    /** План составлен правилами (команда раздела), а не моделью. */
    byRules: boolean;
  } | null;
  tools: BotTraceTool[];
  answer?: { feature: string; ms: number; chars: number };
}

/** Параметры инструмента в след — без простыней текста: длинные строки режем, вложенность не копим. */
export function trimParams(params: Record<string, unknown> | undefined | null, max = 200): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params ?? {})) {
    if (typeof v === 'string') out[k] = v.length > max ? `${v.slice(0, max)}…` : v;
    else if (typeof v === 'number' || typeof v === 'boolean' || v === null) out[k] = v;
    else if (Array.isArray(v)) out[k] = v.slice(0, 20).map((x) => (typeof x === 'string' && x.length > max ? `${x.slice(0, max)}…` : x));
    else if (v && typeof v === 'object') out[k] = '{…}';
  }
  return out;
}
