/**
 * #5605: ответ бота — один раз и без голых сносок.
 *
 * Бот отдаёт ответ кусками, а после правки (сноски, таблицы, кавычки) присылает его целиком с
 * пометкой replace. Кто её не учитывал — консоль обучения, служба заботы, — показывал две копии
 * подряд: первую со сносками, вторую без. Сборка ответа из кусков теперь одна на всех.
 */
export function joinDelta(text: string, e: { text: string; replace?: boolean }): string {
  return e.replace ? e.text : text + e.text;
}

const REF = /[ \t]?\[(\d{1,3}(?:\s*[,–-]\s*\d{1,3})*)\](?!\()/g;
const numbersOf = (s: string): number[] => s.split(',').flatMap((p) => {
  const [a, b] = p.split(/[–-]/).map((x) => Number(x.trim()));
  return b && b >= a && b - a < 20 ? Array.from({ length: b - a + 1 }, (_, i) => a + i) : [a];
});

/**
 * Сноска остаётся, только если её источник можно открыть; номера — по порядку списка под ответом
 * (раньше в тексте стояло [7], а в списке из двух источников седьмого не было).
 */
export function linkRefs<S extends { url?: string | null }>(answer: string, sources: S[]): { text: string; cited: S[] } {
  const cited: S[] = [];
  const text = answer.replace(REF, (m, list: string) => {
    const out: number[] = [];
    for (const n of numbersOf(list)) {
      const s = sources[n - 1];
      if (!s?.url) continue;
      if (!cited.includes(s)) cited.push(s);
      const k = cited.indexOf(s) + 1;
      if (!out.includes(k)) out.push(k);
    }
    return out.length ? `${/^\s/.test(m) ? m[0] : ''}${out.map((k) => `[${k}]`).join('')}` : '';
  });
  return { text, cited };
}

/** Там, где списка источников нет (письмо, служба заботы), сносок быть не должно. */
export const dropRefs = (answer: string): string => linkRefs(answer, []).text;
