/**
 * Кнопки следующего шага под ответом QEVO Bot (#4893, п. 4): ответ заканчивается
 * действием, а не вопросом «скажите, что дальше». Чистая функция: по тому, какие
 * инструменты бот звал и что они нашли, — до четырёх кнопок.
 *
 * Кнопка ничего не делает сама. «prompt» — новая просьба боту: всё, что пишет в QEVO,
 * он покажет карточкой подтверждения («Поставить и пригласить» / «Изменить»), как
 * требуют Настройки. «fill» — заготовка в строку ввода, «schedule» — предпросмотр
 * регулярной задачи (п. 3), «download» — файл ответа, «link» — переход в раздел.
 */

export type NextButton =
  | { kind: 'prompt'; label: string; prompt: string }
  | { kind: 'fill'; label: string; text: string }
  | { kind: 'schedule'; label: string; title: string; instruction: string; phrase: string }
  | { kind: 'download'; label: string; format: 'xlsx' }
  | { kind: 'link'; label: string; href: string }
  /** Почты нет — карточка входа; после подключения бот выполнит resume сам (п. 2). */
  | { kind: 'connect_mail'; label: string; resume: string }
  /** #5118 п. 1: переход по приложению — только по нажатию; side — открыть страницу, оставив бота рядом */
  | { kind: 'nav'; label: string; href: string; side?: boolean }
  /** #5118 п. 2: действие в самом приложении — позвать инженера, созвон с командой, переключить пространство, открыть личку */
  | { kind: 'ui'; label: string; action: 'support' | 'call' | 'switch_org' | 'dm'; arg?: string }
  /**
   * #5118 п. 3: действие прямо в ответе, без перехода на страницу. `group` — строка ответа
   * (задача, сообщение, подсказка агента), к которой кнопка относится: панель рисует их
   * рядами. После выполнения строка меняется на «Принято · отменить» на 10 секунд.
   */
  | { kind: 'act'; label: string; group: string; do: ActDo };

export type ActDo =
  /** решение по очереди «ждут вашего решения» — тем же путём, что разбор в «Фокусе дня» (с «Отменить») */
  | { type: 'decide'; key: string; action: 'accept' | 'return' | 'ask' }
  /** кнопка карточки AI-агента (секретаря) */
  | { type: 'proposal'; id: string; action: string }
  /** открыть — задачу, чат, встречу */
  | { type: 'open'; href: string }
  /** заготовка ответа в строку ввода: «Ответь Глебу: …» */
  | { type: 'fill'; text: string }
  /** #5176: кнопка фонового помощника — index в buttons сообщения agent_loop_messages */
  | { type: 'loop'; id: string; index: number }
  /** #5176: «Полезно» / «Больше не предлагать» / «Почему мне?» под сообщением помощника */
  | { type: 'loop_feedback'; id: string; value: 'useful' | 'mute' | 'why' };

const SUMMARY = new Set(['team_pulse', 'chat_digest', 'time_audit', 'news_today', 'team_status', 'get_project', 'search_meetings', 'get_meeting']);
const TASKS = new Set(['search_tasks', 'my_day', 'get_task']);
const MESSAGES = new Set(['unanswered', 'whats_missed', 'chat_recent', 'search_messages']);
const MAIL = new Set(['mail_inbox', 'mail_search', 'mail_read']);
/** Похоже на разовую сводку, которую удобно получать регулярно. */
const RECURRABLE = /(сводк|итог|обзор|что нового|что пропустил|план дня|мой день|прогресс|статус|просроч|пульс|загрузк|новост)/i;
const ALREADY_SCHEDULED = /(кажд(ый|ую|ое)|по будням|ежедневн|еженедельн|регулярн)/i;

/** Ответ инструмента «ничего нет» — короткой первой фразой. */
const NOTHING = /^[^\n]{0,160}(?:не наш[ёле]\S*|не найден\S*|ничего не нашлось|нет или он[аи]? вам не вид|недоступ[её]?н|задач[^\n]{0,60} нет\.|пока пусто)[^\n]{0,200}$/i;

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Слоты из ответа find_slots: строки «N. … — ISO 2026-11-14T11:00:00.000Z». */
export function slotsFrom(finding: string): Date[] {
  return [...finding.matchAll(/ISO (\d{4}-\d{2}-\d{2}T[\d:.]+Z)/g)].map((m) => new Date(m[1])).filter((d) => !Number.isNaN(d.getTime()));
}

export function slotLabel(d: Date, tz: string): string {
  return new Intl.DateTimeFormat('ru-RU', { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(d);
}

export function nextSteps(input: {
  question: string;
  used: { tool: string; params: Record<string, unknown> }[];
  findings: string[];
  tz: string | null;
}): NextButton[] {
  const tz = input.tz || 'Europe/Moscow';
  // #5509 п. 12: инструмент ничего не нашёл — кнопки к его ответу («Поставить срок», «Скачать в Excel») ни к чему
  const empty = (tool: string) => {
    const own = input.findings.filter((f) => f.startsWith(`[${tool}]`));
    return own.length > 0 && own.every((f) => NOTHING.test(f.slice(tool.length + 2).trim()));
  };
  const found = input.used.filter((u) => !empty(u.tool));
  if (input.used.length && !found.length) return [];
  const tools = new Set(found.map((u) => u.tool));
  const out: NextButton[] = [];
  const add = (b: NextButton) => { if (out.length < 4 && !out.some((x) => x.label === b.label)) out.push(b); };

  // почта не подключена — одна кнопка подключения, остальное после
  if ([...tools].some((t) => MAIL.has(t)) && input.findings.some((f) => f.includes('Почта не подключена'))) {
    return [{ kind: 'connect_mail', label: 'Подключить почту', resume: clip(input.question, 500) }];
  }

  // найденные слоты — чипы времени: клик ставит встречу (через карточку подтверждения)
  const slotsCall = input.used.find((u) => u.tool === 'find_slots');
  if (slotsCall) {
    const finding = input.findings.find((f) => f.startsWith('[find_slots]')) ?? '';
    const people = String(slotsCall.params.people ?? '').trim();
    const dur = Number(slotsCall.params.duration) > 0 ? Number(slotsCall.params.duration) : 60;
    for (const d of slotsFrom(finding).slice(0, 4)) {
      const when = slotLabel(d, tz);
      add({
        kind: 'prompt', label: when,
        prompt: `Поставь встречу на ${when} (${d.toISOString()}), ${dur} мин${people ? `, участники: ${people}` : ''}. Тему и повестку предложи сам по нашим задачам — покажи карточкой перед отправкой.`,
      });
    }
    if (out.length) return out;
  }

  // п. 9: сводка отчётов — напомнить, кто не прислал; риски в задачи; Excel; каждый день
  if (tools.has('staff_reports')) {
    const f = input.findings.find((x) => x.startsWith('[staff_reports]')) ?? '';
    const missing = /Не прислали: ([^.\n]+)/.exec(f)?.[1];
    if (missing) add({ kind: 'prompt', label: 'Напомнить', prompt: `Напомни тем, кто не прислал отчёт (${missing}), — короткое вежливое сообщение каждому, покажи карточками.` });
    add({ kind: 'prompt', label: 'Создать задачи по рискам', prompt: 'По рискам из этой сводки отчётов предложи задачи — каждую карточкой на подтверждение.' });
    add({ kind: 'download', label: 'Скачать в Excel', format: 'xlsx' });
    add({ kind: 'schedule', label: 'Включить каждый день', title: 'Сводка отчётов сотрудников', instruction: 'Сведи вчерашние отчёты сотрудников в одну сводку: по человеку — что сделано, статус, кто не прислал.', phrase: 'по будням в 9:30' });
    return out;
  }
  // п. 8: «Найти в Qevo» — по найденному: спросить о статусе, поставить срок
  if (tools.has('global_search') || tools.has('search_meetings') || tools.has('search_messages')) {
    add({ kind: 'fill', label: 'Спросить о статусе', text: 'Спроси о статусе у ' });
    add({ kind: 'fill', label: 'Поставить срок', text: 'Поставь срок по задаче #' });
  }
  if ([...tools].some((t) => MESSAGES.has(t))) {
    add({ kind: 'prompt', label: 'Подготовить черновики ответов', prompt: 'Подготовь черновики ответов на сообщения, которые ждут меня. Ничего не отправляй — покажи каждое карточкой.' });
    add({ kind: 'prompt', label: 'Договорённости → задачи', prompt: 'Найди в этих сообщениях договорённости и предложи по каждой задачу — карточками на подтверждение.' });
  }
  if ([...tools].some((t) => MAIL.has(t))) {
    add({ kind: 'prompt', label: 'Черновики ответов на важные', prompt: 'Подготовь черновики ответов на важные письма. Ничего не отправляй — я проверю.' });
    add({ kind: 'fill', label: 'Письмо → задача', text: 'Сделай задачу из письма от ' });
  }
  if ([...tools].some((t) => TASKS.has(t))) {
    add({ kind: 'fill', label: 'Создать', text: 'Поставь задачу: ' });
    add({ kind: 'fill', label: 'Перенести', text: 'Перенеси срок задачи #' });
    add({ kind: 'fill', label: 'Делегировать', text: 'Поручи задачу #' });
  }
  if (tools.has('my_events')) {
    add({ kind: 'prompt', label: 'Повестка к ближайшей', prompt: 'Подготовь повестку к моей ближайшей встрече из открытых задач и прошлых договорённостей.' });
  }
  if ([...tools].some((t) => SUMMARY.has(t))) {
    add({ kind: 'prompt', label: 'Создать задачи по рискам', prompt: 'По этому ответу предложи задачи по рискам и проблемам — каждую карточкой на подтверждение.' });
    add({ kind: 'download', label: 'Скачать в Excel', format: 'xlsx' });
  }
  if (tools.has('web_search') || tools.has('read_url')) {
    add({ kind: 'prompt', label: 'Сохранить в документ', prompt: 'Сохрани эти находки документом в «Заметки» со ссылками на источники.' });
  }
  if (tools.has('how_to')) {
    add({ kind: 'prompt', label: 'Сделай за меня', prompt: `Сделай это за меня: ${clip(input.question, 300)}` });
  }
  // после полезного разового ответа — «Присылать это каждый будний день в 9:00?»
  if (RECURRABLE.test(input.question) && !ALREADY_SCHEDULED.test(input.question)) {
    add({ kind: 'schedule', label: 'Присылать каждый будний день в 9:00', title: clip(input.question, 60), instruction: clip(input.question, 600), phrase: 'по будням в 9:00' });
  }
  if (!out.length) {
    add({ kind: 'fill', label: 'Поставить задачу по ответу', text: 'Поставь задачу по этому ответу: ' });
  }
  return out;
}

/** Ответ → строки таблицы: пункты списка и строки «ключ: значение» — по ячейкам. */
export function answerRows(answer: string): string[][] {
  const rows: string[][] = [];
  for (const raw of answer.split('\n')) {
    const line = raw.replace(/\[(\d+)\]/g, '').replace(/[*_`#>]/g, '').trim();
    if (!line) continue;
    if (/^\|.*\|$/.test(line)) {
      if (/^\|[\s:|-]+\|$/.test(line)) continue;
      rows.push(line.slice(1, -1).split('|').map((c) => c.trim()));
      continue;
    }
    const item = line.replace(/^(\d+[.)]|[-•–])\s*/, '');
    const kv = /^([^:]{2,60}):\s+(.+)$/.exec(item);
    rows.push(kv ? [kv[1].trim(), kv[2].trim()] : [item]);
  }
  return rows;
}

/**
 * #5171 (скорость, #5129): у «Статуса поручений» под ответом выходило 40+ кнопок — по три
 * на каждую строку. Действий у строк — не больше шести, всего кнопок — не больше двенадцати;
 * остальное человек делает со страницы, ссылка на неё есть в источниках.
 */
export function capButtons(toolButtons: NextButton[], next: NextButton[]): NextButton[] {
  const acts = toolButtons.filter((b) => b.kind === 'act').slice(0, 6);
  const rest = toolButtons.filter((b) => b.kind !== 'act');
  return [...acts, ...rest, ...next].slice(0, 12);
}
