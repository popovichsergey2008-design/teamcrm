/**
 * Перед отключением сотрудника (#5682): раздел «Доступы» не даёт закрыть человека молча,
 * если на нём доступы компании. Через реестр — людям о «Доступах» знать незачем.
 */
type LeaveCheck = (tenantId: string, userId: string) => Promise<void>;
const checks: LeaveCheck[] = [];
export function onBeforeLeave(fn: LeaveCheck): void { checks.push(fn); }
export async function assertMayLeave(tenantId: string, userId: string): Promise<void> {
  for (const fn of checks) await fn(tenantId, userId);
}
