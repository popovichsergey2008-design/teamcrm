/**
 * #5523 п. 1: «ждут проверки» и «в работе» — отбор в базе. Раньше бот считал сам по первым 25
 * задачам, и число каждый раз выходило другим.
 */
export interface StageFilter { filter: { stage?: 'review'; column?: string[] }; label: string }

const IN_PROGRESS = ['в работе', 'in progress', 'в процессе', 'doing'];

export function taskStage(raw: string): StageFilter {
  const s = raw.trim().toLowerCase().replace(/ё/g, 'е').replace(/_/g, ' ');
  if (!s) return { filter: {}, label: '' };
  if (/^(?:review|in review|testing|approval|(?:на |ждут |ждет )?(?:проверк\S*|тестировани\S*|согласовани\S*|приемк\S*)|waiting for review)$/.test(s)) {
    return { filter: { stage: 'review' }, label: 'ждут проверки' };
  }
  if (IN_PROGRESS.includes(s) || s === 'work') return { filter: { column: IN_PROGRESS }, label: 'в колонке «В работе»' };
  return { filter: { column: [raw.trim().toLowerCase()] }, label: `в колонке «${raw.trim()}»` };
}

/** Вопрос по-английски: латинские слова есть, русских букв нет. */
export function englishQuestion(text: string): boolean {
  return !/[а-яё]/i.test(text) && (text.match(/\b[a-z]{2,}\b/gi) ?? []).length >= 3;
}

/** «Какие задачи Сергея ждут проверки?», «Сколько задач у Сергея в работе?» — сразу к списку, без модели. */
export function stageQuestion(t: string): { assignee?: string; mine: boolean; status: 'review' | 'in_progress' } | null {
  const m = /^(?:а )?(?:(?:какие|сколько|покажи|дай|выведи|перечисли|список)\s+)?(?:мне )?(?:все )?(?:(мои|моих)\s+)?(?:у\s+([а-я]+)\s+)?задач\S*(?:\s+(?:у\s+)?([а-я]+?))?\s+(?:сейчас\s+)?(ждут проверки|ждет проверки|ждут приемки|на проверке|на тестировании|на согласовании|в работе)$/.exec(t);
  if (!m) return null;
  const who = m[2] ?? m[3];
  if (who && /^(?:проект\S*|нас|команд\S*|всех|есть|сейчас|которые|на|в|по|из)$/.test(who)) return null;
  const mine = !!m[1] || who === 'меня';
  return { mine, status: m[4] === 'в работе' ? 'in_progress' : 'review', ...(who && !mine ? { assignee: who } : {}) };
}
