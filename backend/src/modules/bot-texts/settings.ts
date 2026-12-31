import { DEFAULT_WORDS, parseWords } from '../catcher/catcher-words';

/**
 * #5309, п. 5: числа и правила, которые раньше жили в коде. Значение по умолчанию — как было в коде;
 * правят в «Обучении агента» (PUT /settings/{key}) с песочницей, «Включить для всех» — человек.
 */
export interface SettingDef { key: string; title: string; type: 'int' | 'time' | 'bool' | 'words'; default: number | string | boolean; min?: number; max?: number; where: string }

export const SETTINGS: SettingDef[] = [
  { key: 'meeting.default_due_time', title: 'Срок поручения со созвона, если срок не назвали (на следующий день, ЧЧ:ММ)', type: 'time', default: '18:00', where: 'Итоги встречи → задачи' },
  { key: 'meeting.max_auto_tasks', title: 'Сколько задач из одного созвона создавать сразу', type: 'int', default: 10, min: 0, max: 50, where: 'Итоги встречи → автосоздание' },
  { key: 'loops.daily_limit', title: 'Фоновый помощник: сообщений в день одному человеку (если человек не менял сам)', type: 'int', default: 5, min: 1, max: 30, where: 'Фоновый помощник' },
  { key: 'catcher.enabled', title: 'Ловец договорённостей в чатах включён', type: 'bool', default: true, where: 'Плашка «договорились» в чате' },
  // #5760: список слов меняют в консоли, вкладка «Ловец: качество»
  { key: 'catcher.words', title: 'Слова, по которым сообщение чата уходит на разбор ИИ («Группа: слово, слово», каждая группа с новой строки)', type: 'words', default: DEFAULT_WORDS, where: 'Окно «Создать задачу» в чатах' },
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
  if (def.type === 'words') {
    const s = String(raw ?? '').replace(/\r/g, '').split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).join('\n');
    if (s.length > 20_000) throw new Error('Список слишком длинный: до 20 000 знаков');
    if (!parseWords(s).length) throw new Error('В списке нет ни одного слова');
    return s;
  }
  if (typeof raw === 'boolean') return raw;
  if (raw === 'true' || raw === 'false') return raw === 'true';
  throw new Error(`${def.key}: true или false`);
}
