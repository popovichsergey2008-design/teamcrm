/**
 * #5309, п. 7: проверка одного случая набора. expected:
 *  contains[] — каждая строка должна встретиться в ответе (без учёта регистра);
 *  notContains[] — ни одна не должна;
 *  minItems / maxItems — сколько пунктов в ответе (tasks у разбора встречи, иначе массив JSON).
 */
export interface EvalExpected { contains?: string[]; notContains?: string[]; minItems?: number; maxItems?: number }

/**
 * Сколько пунктов в ответе. #5523 п. 6: у «Задач из выделенных сообщений» ответ — {"tasks":[…]},
 * и список внутри объекта раньше не считался — всегда выходило 0.
 */
function itemsOf(result: { json?: unknown; tasks?: unknown[] }): number | null {
  if (Array.isArray(result.tasks)) return result.tasks.length;
  if (Array.isArray(result.json)) return result.json.length;
  if (!result.json || typeof result.json !== 'object') return null;
  const o = result.json as Record<string, unknown>;
  for (const k of ['tasks', 'items', 'commitments']) if (Array.isArray(o[k])) return (o[k] as unknown[]).length;
  const lists = Object.values(o).filter(Array.isArray) as unknown[][];
  return lists.length === 1 ? lists[0].length : null;
}

export function checkCase(result: { raw?: string; json?: unknown; tasks?: unknown[] }, exp: EvalExpected): { pass: boolean; reasons: string[] } {
  const text = `${result.raw ?? ''}\n${JSON.stringify(result.tasks ?? result.json ?? '')}`.toLowerCase();
  const reasons: string[] = [];
  for (const c of exp.contains ?? []) if (!text.includes(String(c).toLowerCase())) reasons.push(`нет «${c}»`);
  for (const c of exp.notContains ?? []) if (text.includes(String(c).toLowerCase())) reasons.push(`лишнее «${c}»`);
  const items = itemsOf(result);
  if (exp.minItems !== undefined && (items ?? 0) < exp.minItems) reasons.push(`пунктов ${items ?? 0}, нужно не меньше ${exp.minItems}`);
  if (exp.maxItems !== undefined && items !== null && items > exp.maxItems) reasons.push(`пунктов ${items}, нужно не больше ${exp.maxItems}`);
  return { pass: !reasons.length, reasons };
}
