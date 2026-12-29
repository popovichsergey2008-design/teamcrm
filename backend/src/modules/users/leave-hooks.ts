/**
 * Перед отключением сотрудника (#5682): раздел «Доступы» не даёт закрыть человека молча,
 * если на нём доступы компании. Через реестр — людям о «Доступах» знать незачем.
 */
type LeaveCheck = (tenantId: string, userId: string) => Promise<void>;
const checks: LeaveCheck[] = [];
export function onBeforeLeave(fn: LeaveCheck): void { checks.push(fn); }
/** Человека отключили — раздел может сообщить об этом ответственным. Ошибка здесь отключению не мешает. */
type LeaveDone = (tenantId: string, userId: string) => Promise<void>;
const done: LeaveDone[] = [];
export function onAfterLeave(fn: LeaveDone): void { done.push(fn); }
export async function afterLeave(tenantId: string, userId: string): Promise<void> {
  for (const fn of done) await fn(tenantId, userId).catch(() => undefined);
}
export async function assertMayLeave(tenantId: string, userId: string): Promise<void> {
  for (const fn of checks) await fn(tenantId, userId);
}
