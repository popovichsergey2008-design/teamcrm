/**
 * #5316 (ТЗ #5228, Б4): одна договорённость из созвона не должна стать тремя карточками.
 *
 * Модель разбора иногда возвращает одно и то же поручение несколько раз — с разными
 * исполнителями или без исполнителя. Склеиваем по названию (без регистра, пробелов и
 * знаков): остаётся первое; исполнитель — первый названный, срок — самый ранний.
 */
export const draftKey = (title: string): string =>
  title.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

export function mergeDuplicateDrafts<T extends { title: string; assigneeId: string | null; deadlineAt: string | null }>(drafts: T[]): T[] {
  const out: T[] = [];
  const byKey = new Map<string, T>();
  for (const d of drafts) {
    const key = draftKey(d.title);
    const kept = key ? byKey.get(key) : undefined;
    if (!kept) { out.push(d); if (key) byKey.set(key, d); continue; }
    if (!kept.assigneeId && d.assigneeId) kept.assigneeId = d.assigneeId;
    if (d.deadlineAt && (!kept.deadlineAt || new Date(d.deadlineAt) < new Date(kept.deadlineAt))) kept.deadlineAt = d.deadlineAt;
  }
  return out;
}
