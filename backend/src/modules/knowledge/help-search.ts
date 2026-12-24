/**
 * #5604: что и где искать на вопрос о самой QEVO. Чистые правила, без базы.
 *
 * Причины «то находит, то нет»: планировщик пересказывал вопрос своими словами («во сколько
 * работают живые инженеры» → «рабочие часы сотрудников»), и искали пересказ; а ТЗ и файлов из
 * задач в базе вдвое больше, чем справки, — они её вытесняли из выдачи.
 */
export const HELP_PREFIXES = ['Справочник QEVO · ', 'База знаний QEVO · '];

/** Вопрос человека — всегда; пересказ планировщика — вторым, если он другой. */
export function helpQueries(asked: string | null | undefined, planned: string): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const out: string[] = [];
  for (const q of [asked ?? '', planned]) {
    const t = q.replace(/\s+/g, ' ').trim().slice(0, 300);
    if (t && !out.some((x) => norm(x) === norm(t))) out.push(t);
  }
  return out;
}

/** Просят именно документы компании: ТЗ, регламент, договорённость по задаче. */
export function asksCompanyDocs(q: string): boolean {
  return /(?:^|[^а-яё])(?:тз|техзадани[а-яё]*|техническ[а-яё]+ задани[а-яё]*|регламент[а-яё]*|документаци[а-яё]*|требовани[а-яё]*|спецификаци[а-яё]*|у нас в компании|в нашей компании)(?![а-яё])|#\d{2,}/i.test(q);
}

/** Несколько выдач в одну: по местам, а не по очкам — у разных запросов они несравнимы. Первая весомее. */
export function mergeHits<T extends { content: string }>(lists: T[][], limit: number): T[] {
  const score = new Map<string, { hit: T; s: number }>();
  lists.forEach((l, li) => l.forEach((hit, i) => {
    const key = hit.content.replace(/\s+/g, ' ').slice(0, 200);
    const cur = score.get(key) ?? { hit, s: 0 };
    cur.s += (li === 0 ? 1.2 : 1) / (3 + i);
    score.set(key, cur);
  }));
  return [...score.values()].sort((a, b) => b.s - a.s).slice(0, limit).map((x) => x.hit);
}
