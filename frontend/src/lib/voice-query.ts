/**
 * #1233: из сказанного — строка поиска. «Найди сделку Вектор.» → «Вектор»: распознавание само
 * ставит точку, а глагол и слово «задачу» в названиях не встречаются и только мешают.
 * Вопросы («какие задачи просрочены?») не трогаем — на них отвечает «Спросить ИИ».
 */
const VERB = /^(?:найди(?:те)?|найти|поищи(?:те)?|ищи|покажи(?:те)?|открой(?:те)?|find|search for|search|show|open)(?=\s)\s+(?:мне\s+|me\s+)?/i;
const KIND = /^(?:сделк[уи]|задач[уи]|проект[ы]?|клиент[а]?|чат[ы]?|файл[ы]?|встреч[уи]|сотрудника|человека|the\s+|(?:deal|task|project|client|chat|file|meeting)s?)(?=\s)\s*/i;
export function voiceQuery(said: string): string {
  const text = said.replace(/\s+/g, ' ').trim();
  if (/\?$/.test(text)) return text;
  const clean = text.replace(/[.!…,]+$/, '').trim();
  const rest = clean.replace(VERB, '');
  if (rest === clean) return clean;
  return rest.replace(KIND, '').replace(/^[«"“]|[»"”]$/g, '').trim() || rest;
}
