import { createHash, randomBytes } from 'crypto';

/**
 * #5127: ключи доступа по API — правила без базы.
 *
 * Зачем: внешний помощник (Claude на ноутбуке руководителя) должен обучать QEVO-бота —
 * навыки, память, быстрые ответы, автопилоты, знания — не зная пароля и не открывая
 * браузер. Ключ действует от имени выдавшего и ТОЛЬКО в своей области: оплата, права,
 * безопасность, удаление данных ему закрыты, что бы ни попросили.
 */
export const TOKEN_PREFIX = 'qevo_pat_';
/** Сколько живых ключей может быть у пространства: это инструмент, а не склад. */
export const MAX_ACTIVE_TOKENS = 10;
export type TokenScope = 'bot';
export const SCOPES: TokenScope[] = ['bot'];

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newToken(): { token: string; hash: string; hint: string } {
  const token = TOKEN_PREFIX + randomBytes(27).toString('base64url'); // 36 знаков после префикса
  return { token, hash: hashToken(token), hint: token.slice(-6) };
}

/** Похоже на наш ключ, а не на JWT: по префиксу решаем, какой проверкой идти. */
export const looksLikeToken = (bearer: string) => bearer.startsWith(TOKEN_PREFIX) && bearer.length >= 24 && bearer.length <= 120;

/**
 * Область «bot»: всё, что нужно для обучения бота, и чтение того, о чём он отвечает.
 * Пути — как их видит сервер, с префиксом /api. Правила — белый список: чего нет, то закрыто.
 */
const BOT_RULES: ReadonlyArray<{ methods: ReadonlyArray<string> | '*'; path: RegExp }> = [
  { methods: '*', path: /^\/api\/anthill(\/|$)/ },                    // бот: настройки, навыки, память, ответы, автопилоты, вопросы, журнал
  { methods: '*', path: /^\/api\/knowledge(\/|$)/ },                  // знания: поиск, переиндексация
  { methods: '*', path: /^\/api\/projects\/\d+\/hub(\/|$)/ },         // Инфоцентр проекта: файлы, паспорт, «изучить»
  { methods: ['GET'], path: /^\/api\/(projects|tasks|users|search|calendar|sprints|chats)(\/|$)/ }, // контекст — только чтение
  { methods: ['GET'], path: /^\/api\/auth\/organizations$/ },
];

export function scopeAllows(scope: string, method: string, url: string): boolean {
  if (scope !== 'bot') return false;
  const path = url.split('?')[0];
  const m = method.toUpperCase();
  return BOT_RULES.some((r) => r.path.test(path) && (r.methods === '*' || r.methods.includes(m)));
}

/** Текст отказа — чтобы помощник понял границу, а не перебирал маршруты. */
export const SCOPE_DENIED = 'Ключу доступа открыты только QEVO-бот (/api/anthill), знания (/api/knowledge), Инфоцентр проектов и чтение задач, проектов, команды и календаря';

export function validName(name: unknown): string | null {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  return n.length >= 2 && n.length <= 120 ? n : null;
}
