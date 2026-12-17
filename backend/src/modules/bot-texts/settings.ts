/**
 * #5309, п. 5: числа и правила, которые раньше жили в коде. Значение по умолчанию — как было в коде;
 * правят в «Обучении агента» (PUT /settings/{key}) с песочницей, «Включить для всех» — человек.
 */
export interface SettingDef { key: string; title: string; type: 'int' | 'time' | 'bool'; default: number | string | boolean; min?: number; max?: number; where: string }

export const SETTINGS: SettingDef[] = [
  { key: 'meeting.default_due_time', title: 'Срок поручения со созвона, если срок не назвали (на следующий день, ЧЧ:ММ)', type: 'time', default: '18:00', where: 'Итоги встречи → задачи' },
  { key: 'meeting.max_auto_tasks', title: 'Сколько задач из одного созвона создавать сразу', type: 'int', default: 10, min: 0, max: 50, where: 'Итоги встречи → автосоздание' },
  { key: 'loops.daily_limit', title: 'Фоновый помощник: сообщений в день одному человеку (если человек не менял сам)', type: 'int', default: 5, min: 1, max: 30, where: 'Фоновый помощник' },
  { key: 'catcher.enabled', title: 'Ловец договорённостей в чатах включён', type: 'bool', default: true, where: 'Плашка «договорились» в чате' },
];

/** Проверить и привести значение к типу настройки; ошибка — понятным текстом. */
export function settingValue(def: SettingDef, raw: unknown): number | string | boolean {
  if (def.type === 'int') {
    const n = Number(raw);
    if (!Number.isInteger(n) || (def.min !== undefined && n < def.min) || (def.max !== undefined && n > def.max)) {
      throw new Error(`${def.key}: целое число от ${def.min ?? '—'} до ${def.max ?? '—'}`);
    }
    return n;
  }
  if (def.type === 'time') {
    const s = String(raw ?? '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(s)) throw new Error(`${def.key}: время ЧЧ:ММ`);
    return s;
  }
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true' || raw === 'false') return raw === 'true';
  throw new Error(`${def.key}: true или false`);
}
