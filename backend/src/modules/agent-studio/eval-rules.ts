/**
 * #5309, п. 7: проверка одного случая набора. expected:
 *  contains[] — каждая строка должна встретиться в ответе (без учёта регистра);
 *  notContains[] — ни одна не должна;
 *  minItems / maxItems — сколько пунктов в ответе (tasks у разбора встречи, иначе массив JSON).
 */
export interface EvalExpected { contains?: string[]; notContains?: string[]; minItems?: number; maxItems?: number }

export function checkCase(result: { raw?: string; json?: unknown; tasks?: unknown[] }, exp: EvalExpected): { pass: boolean; reasons: string[] } {
  const text = `${result.raw ?? ''}\n${JSON.stringify(result.tasks ?? result.json ?? '')}`.toLowerCase();
  const reasons: string[] = [];
  for (const c of exp.contains ?? []) if (!text.includes(String(c).toLowerCase())) reasons.push(`нет «${c}»`);
  for (const c of exp.notContains ?? []) if (text.includes(String(c).toLowerCase())) reasons.push(`лишнее «${c}»`);
  const items = Array.isArray(result.tasks) ? result.tasks.length : Array.isArray(result.json) ? result.json.length : null;
  if (exp.minItems !== undefined && (items ?? 0) < exp.minItems) reasons.push(`пунктов ${items ?? 0}, нужно не меньше ${exp.minItems}`);
  if (exp.maxItems !== undefined && items !== null && items > exp.maxItems) reasons.push(`пунктов ${items}, нужно не больше ${exp.maxItems}`);
  return { pass: !reasons.length, reasons };
}
