import { createHash, randomBytes } from 'crypto';

/**
 * #5127: правила «Обучения агента» без базы.
 *
 * Зачем: владелец и его Claude Code обучают QEVO-бота для всей CRM, но так, чтобы ничего
 * не сломать. Поэтому у ключа (им пользуется Claude без человека) права уже, чем у человека
 * в консоли: читать всё, готовить черновики, проверять в песочнице. Включить для всех
 * компаний, откатить и выдать ключ — только человек, с кодом из приложения.
 */
export const AGENT_TOKEN_PREFIX = 'qevo_agent_';
export const MAX_AGENT_TOKENS = 5;
/** Роль консоли, открывающая «Обучение агента»: выдаёт владелец платформы в «Сотрудниках». */
export const TRAINER_ROLE = 'trainer';

export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

export function newAgentToken(): { token: string; hash: string; hint: string } {
  const token = AGENT_TOKEN_PREFIX + randomBytes(27).toString('base64url');
  return { token, hash: hashToken(token), hint: token.slice(-6) };
}

export const looksLikeAgentToken = (bearer: string) => bearer.startsWith(AGENT_TOKEN_PREFIX) && bearer.length >= 24 && bearer.length <= 120;

/** Что ключу можно без человека. Остальное под /api/pc/agent — 403 с объяснением. */
const TOKEN_WRITES: RegExp[] = [
  /^\/api\/pc\/agent\/prompts\/[^/]+\/versions$/,            // черновик глобальной версии
  /^\/api\/pc\/agent\/prompts\/[^/]+\/versions\/\d+\/sandbox$/, // включить в песочнице (пространство платформы)
  /^\/api\/pc\/agent\/sandbox\/ask$/,                          // спросить бота в песочнице
  /^\/api\/pc\/agent\/sandbox\/loops$/,                        // #5176: прогнать детектор петель на событии
  /^\/api\/pc\/agent\/sandbox\/meeting$/,                      // #5304: договорённости из созвона на готовой стенограмме
  /^\/api\/pc\/agent\/sandbox\/run$/,                          // #5309: прогон любого ключа без записи
  /^\/api\/pc\/agent\/handbook\/[^/]+$/,                        // #5309 п. 3: черновик раздела справки (PUT)
  /^\/api\/pc\/agent\/handbook\/[^/]+\/versions\/\d+\/sandbox$/,
  /^\/api\/pc\/agent\/qa$/,                                     // новый вопрос (POST)
  /^\/api\/pc\/agent\/qa\/[^/]+$/,                              // черновик ответа (PUT)
  /^\/api\/pc\/agent\/qa\/[^/]+\/versions\/\d+\/sandbox$/,
  /^\/api\/pc\/agent\/tools\/[^/]+$/,                          // #5309 п. 4: черновик описания инструмента (PUT)
  /^\/api\/pc\/agent\/tools\/[^/]+\/versions\/\d+\/sandbox$/,
  /^\/api\/pc\/agent\/settings\/[^/]+$/,                       // #5309 п. 5: черновик настройки (PUT)
  /^\/api\/pc\/agent\/settings\/[^/]+\/versions\/\d+\/sandbox$/,
  /^\/api\/pc\/agent\/evals$/,                                  // #5309 п. 7: набор проверок
  /^\/api\/pc\/agent\/evals\/\d+\/run$/,                         // прогнать набор
];
export function tokenMayCall(method: string, url: string): boolean {
  const path = url.split('?')[0];
  if (!path.startsWith('/api/pc/agent/') && path !== '/api/pc/agent') return false;
  const m = method.toUpperCase();
  if (m === 'GET') return true;
  if (m !== 'POST' && m !== 'PUT') return false;
  return TOKEN_WRITES.some((r) => r.test(path));
}
export const TOKEN_DENIED = 'Ключу обучения можно читать всё, готовить черновики промптов и проверять их в песочнице. Включить для всех компаний, откатить или выдать ключ может только человек в консоли владельца, с кодом из приложения.';

export function validName(name: unknown): string | null {
  const n = String(name ?? '').trim().replace(/\s+/g, ' ');
  return n.length >= 2 && n.length <= 120 ? n : null;
}

/** Предыдущая рабочая версия для отката: самая свежая из выведенных, что была до активной. */
export function rollbackTarget(versions: { version: number; status: string }[]): number | null {
  const active = versions.find((v) => v.status === 'active');
  if (!active) return null;
  const prev = versions.filter((v) => v.status === 'deprecated' && v.version < active.version).sort((a, b) => b.version - a.version)[0];
  return prev ? prev.version : null;
}
