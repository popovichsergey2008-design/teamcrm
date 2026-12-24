import { latinName } from '../../../common/text/latin-name';
/**
 * #5118, волна 1, п. 1: переходы по приложению без нейросети.
 *
 * «Календарь на неделю», «доска Сайта», «чат с Олей» — это не вопрос, а просьба открыть
 * экран. Такие фразы разбираются правилами здесь: модель не вызывается, лимит вопросов
 * не тратится, ответ появляется сразу — кнопкой «Открыть …» (переход только по нажатию:
 * раньше «открой…» уводило со страницы бота, и вопрос «открой файл и перескажи» до бота
 * не доходил).
 *
 * Чистые функции без базы: словарь разделов и видов, снятие глагола, разбор «что именно
 * открыть». Проекты, чаты и люди по названию ищутся в NavService — тут только разбор фразы.
 */

export type PageHit = { path: string; title: string };

type Page = {
  /** варианты наборов основ слов: любой из них должен покрыть ВСЕ слова фразы */
  words: string[][];
  path: string;
  title: string;
  roles?: string[];
};

/** Нормализация: регистр, ё, знаки, лишние пробелы. */
export const norm = (s: string): string => s.toLowerCase().replace(/ё/g, 'е').replace(/[«»"'`.,!?…;:()\[\]]/g, ' ').replace(/\s+/g, ' ').trim();

/** Основа слова: «задачу», «задачи», «задач» → «задач». Короткие слова не трогаем. */
export const stem = (w: string): string => {
  if (w.length <= 4) return w;
  const s = w.replace(/(иями|ями|ами|ого|его|ому|ему|ыми|ими|ой|ей|ою|ею|ую|юю|ая|яя|ое|ее|ые|ие|ий|ый|ах|ях|ам|ям|ом|ем|ов|ев|у|ю|а|я|е|и|ы|ь|й)$/, '');
  return s.length >= 3 ? s : w;
};

/** Расстояние правки не больше одного: «вхадящ» ~ «входящ», «пулс» ~ «пульс». */
function oneEdit(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; let j = 0; let diff = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    diff += 1;
    if (diff > 1) return false;
    if (a.length > b.length) i += 1; else if (b.length > a.length) j += 1; else { i += 1; j += 1; }
  }
  return diff + (a.length - i) + (b.length - j) <= 1;
}

/**
 * #5222 (набор 120 фраз): опечатки — «вхадящие», «каледарь», «пулс каманды», «новасти».
 * Только для основ от 5 букв: начало слова той же длины (±1) отличается одной буквой.
 */
const near = (word: string, base: string): boolean => base.length >= 5 && word.length >= 4
  && [base.length - 1, base.length, base.length + 1].some((n) => n <= word.length && oneEdit(word.slice(0, n), base));

/** Слово фразы подходит к основе словаря: «календаре» → «календар», «чаты» начинается с «чат». */
const fits = (word: string, base: string): boolean => word.startsWith(base) || stem(word).startsWith(base) || base.startsWith(stem(word)) && stem(word).length >= 4
  || near(word, base);

/** Обращение к боту и глаголы перехода — убираем; остаётся «что открыть». */
const LEAD = /^(?:(?:qevo\s*bot|кево\s*бот|кевабот|бот)[\s,.!]*)?(?:пожалуйста\s+)?(?:(?:открой(?:те)?|открыть|покаж(?:и|ите)?|показать|перейди(?:те)?|перейти|зайди|зайти|отправь\s+меня|переключи(?:сь)?|включи|хочу|мне\s+нужн[аоы]?)(?:\s+(?:мне|пожалуйста|быстро|сейчас))*\s+)?(?:(?:в|на|во|к|ко)\s+)?/i;
const TAIL = /(?:\s+(?:пожалуйста|плиз|быстро|сейчас))+$/i;
/** Слова, которые ничего не уточняют: «мой календарь», «раздел задачи», «страницу входящих». */
const FILLER = new Set(['мой', 'моя', 'мои', 'мое', 'моем', 'моей', 'моих', 'раздел', 'разделе', 'страниц', 'страницу', 'страница', 'вкладк', 'вкладку', 'вкладка', 'экран', 'окно', 'меню', 'пункт', 'в', 'на', 'во', 'к', 'ко', 'по', 'за', 'с', 'со', 'у', 'и', 'весь', 'все', 'всю', 'общий', 'общая', 'общие']);

/** «Открой календарь на неделю» → «календарь на неделю»; `verb` — был ли глагол перехода. */
export function navTarget(text: string): { target: string; verb: boolean } {
  const t = norm(text).replace(TAIL, '');
  const m = LEAD.exec(t);
  const lead = m ? m[0] : '';
  const verb = /открой|открыть|покаж|показать|перейди|перейти|зайди|зайти|отправь|переключи|включи|хочу|нужн/.test(lead);
  return { target: t.slice(lead.length).trim(), verb };
}

/**
 * Две просьбы в одной фразе: «доска сайта и поставь Глебу задачу…» — переход плюс дело.
 * Делим по « и » перед глаголом действия; первая часть — переход, вторая уходит боту.
 */
export function splitCombined(text: string): { nav: string; rest: string } | null {
  // без \b: в JS он не знает кириллицу
  const m = /^(.+?)\s+(?:и|а потом|и потом|затем)\s+((?:поставь|создай|сделай|напиши|напомни|добавь|отправь|запланируй|назначь|перенеси|спроси|найди|перескажи|расскажи|покажи|объясни)(?:\s.*)?)$/i.exec(text.trim());
  if (!m) return null;
  const nav = m[1].trim();
  if (nav.length < 3 || nav.split(/\s+/).length > 6) return null;
  return { nav, rest: m[2].trim() };
}

/*
  Словарь разделов и видов. Порядок важен: частное раньше общего («календарь на неделю»
  раньше «календарь»). Пути — те, что понимает роутер приложения.
*/
const PAGES: Page[] = [
  // Фокус дня
  { words: [['фокус', 'дн'], ['фокус'], ['главн'], ['домой'], ['план', 'дн'], ['мой', 'ден']], path: '/focus', title: 'Фокус дня' },
  // Входящие и вкладки
  { words: [['входящ', 'проверк'], ['проверк'], ['входящ', 'ждут']], path: '/inbox', title: 'Входящие · на проверке' },
  { words: [['входящ', 'ии'], ['входящ', 'агент'], ['ии', 'предлага']], path: '/inbox/ai', title: 'Входящие · ИИ предлагает' },
  // #5222: AI-агент — панель меню; вкладки — по ссылке /secretary/…
  { words: [['журнал', 'агент'], ['журнал', 'ai', 'агент'], ['журнал', 'ии', 'агент']], path: '/secretary/journal', title: 'ИИ-агент · Журнал' },
  { words: [['обещан', 'агент'], ['обещан', 'ai', 'агент'], ['обещан', 'ии', 'агент']], path: '/secretary/commitments', title: 'ИИ-агент · Обещания' },
  { words: [['ai', 'агент'], ['ии', 'агент'], ['агент'], ['секретар']], path: '/secretary', title: 'ИИ-агент' },
  { words: [['черновик'], ['черновик', 'задач']], path: '/drafts', title: 'Черновики' },
  { words: [['ещ'], ['ещ', 'раздел'], ['все', 'раздел']], path: '/more', title: 'Ещё — все разделы' },
  { words: [['входящ', 'все']], path: '/inbox/all', title: 'Входящие · все' },
  { words: [['входящ', 'отложен'], ['отложен']], path: '/inbox/snoozed', title: 'Входящие · отложенные' },
  { words: [['входящ', 'готов']], path: '/inbox/done', title: 'Входящие · готово' },
  { words: [['входящ', 'важн'], ['входящ'], ['уведомлен'], ['колокольч']], path: '/inbox', title: 'Входящие' },
  // Задачи
  { words: [['мои', 'задач'], ['задач', 'на', 'мне']], path: '/tasks', title: 'Мои задачи' },
  { words: [['поручил'], ['поручен'], ['делегир'], ['что', 'я', 'поручил']], path: '/tasks/delegated', title: 'Что я поручил' },
  { words: [['все', 'задач'], ['общие', 'задач'], ['задач', 'компани'], ['реестр', 'задач'], ['реестр']], path: '/tasks/all', title: 'Все задачи компании' },
  { words: [['задач']], path: '/tasks', title: 'Задачи' },
  // Проекты, спринты
  { words: [['спринт']], path: '/projects/sprints', title: 'Спринты' },
  { words: [['скрам'], ['scrum']], path: '/projects/scrum', title: 'Scrum' },
  { words: [['все', 'проект'], ['проект'], ['доск'], ['канбан']], path: '/projects', title: 'Задачи, проекты и спринты' },
  // Чаты и встречи
  { words: [['встреч'], ['созвон'], ['протокол'], ['миты'], ['мит']], path: '/meetings', title: 'Встречи' },
  { words: [['заметк'], ['мои', 'заметк']], path: '/chat/notes', title: 'Заметки' },
  { words: [['чат'], ['чаты'], ['сообщен'], ['переписк'], ['мессендж'], ['диалог']], path: '/chat', title: 'Чаты' },
  // Календарь и виды
  { words: [['календар', 'завтр'], ['расписан', 'завтр']], path: '/calendar?view=day&date=tomorrow', title: 'Календарь · завтра' },
  { words: [['календар', 'ден'], ['календар', 'сегодня'], ['расписан', 'ден'], ['расписан', 'сегодня']], path: '/calendar?view=day', title: 'Календарь · день' },
  { words: [['календар', 'недел'], ['расписан', 'недел'], ['недел']], path: '/calendar?view=week', title: 'Календарь · неделя' },
  { words: [['календар', 'месяц'], ['расписан', 'месяц'], ['месяц']], path: '/calendar?view=month', title: 'Календарь · месяц' },
  { words: [['календар', 'список'], ['календар', 'списком']], path: '/calendar?view=list', title: 'Календарь · список' },
  { words: [['календар'], ['расписан']], path: '/calendar', title: 'Календарь' },
  // Остальные разделы
  { words: [['стикер'], ['напоминалк'], ['стикеры']], path: '/stickers', title: 'Стикеры' },
  { words: [['новост', 'опрос'], ['опрос']], path: '/news?filter=polls', title: 'Новости · Опросы' },
  { words: [['новост', 'спасиб'], ['благодарност']], path: '/news?filter=kudos', title: 'Новости · Спасибо' },
  { words: [['новост', 'объявлен'], ['объявлен']], path: '/news?filter=announcements', title: 'Новости · Объявления' },
  { words: [['новост'], ['лент'], ['лента'], ['новост', 'компани']], path: '/news', title: 'Новости' },
  { words: [['пульс', 'прогноз'], ['пульс', 'прогноз', 'срок'], ['прогноз', 'срок']], path: '/radar?show=forecast', title: 'Пульс команды · Прогноз сроков', roles: ['owner', 'manager'] },
  { words: [['пульс'], ['радар'], ['пульс', 'команд']], path: '/radar', title: 'Пульс команды', roles: ['owner', 'manager'] },
  { words: [['клиент'], ['сделк']], path: '/clients', title: 'Клиенты' },
  { words: [['поиск']], path: '/search', title: 'Поиск' },
  // Настройки и вкладки
  { words: [['отчет'], ['отчеты']], path: '/settings/reports', title: 'Отчёты' },
  { words: [['тариф'], ['оплат'], ['подписк'], ['счет'], ['биллинг'], ['тариф', 'оплат']], path: '/settings/billing', title: 'Тариф и оплата' },
  { words: [['услов', 'акци'], ['акци', 'месяц', 'команд'], ['услов', 'акци', 'месяц', 'команд'], ['услов', 'акци', 'плюс', 'месяц', 'команд'], ['акци', 'плюс', 'месяц', 'команд'], ['акци']], path: 'https://qevo.one/akcii/plus-mesyac-za-komandu/', title: 'Условия акции «+1 месяц за команду»' },
  { words: [['интеграц']], path: '/settings/integrations', title: 'Интеграции' },
  { words: [['команд'], ['сотрудник'], ['пространств'], ['команд', 'пространств']], path: '/settings/team', title: 'Команда и пространство' },
  { words: [['безопасн'], ['парол'], ['двухфактор']], path: '/settings/security', title: 'Безопасность' },
  { words: [['баз', 'знан'], ['регламент'], ['инфоцентр']], path: '/settings/knowledge', title: 'База знаний' },
  { words: [['почт'], ['почта']], path: '/settings/mail', title: 'Почта' },
  { words: [['навигац'], ['настройк', 'меню']], path: '/settings/navigation', title: 'Меню' },
  { words: [['уведомлен', 'настройк'], ['настройк', 'уведомлен']], path: '/profile/notify', title: 'Профиль · уведомления' },
  { words: [['профил'], ['аккаунт']], path: '/profile', title: 'Профиль' },
  { words: [['реферал'], ['рефералк'], ['пригласи', 'команд'], ['бонус']], path: '/settings/billing', title: 'Тариф и оплата · «Пригласить команду»' },
  { words: [['личн', 'кабинет'], ['кабинет'], ['настройк']], path: '/settings', title: 'Настройки' },
  { words: [['поддержк'], ['инженер'], ['забот'], ['служб', 'забот']], path: '/support', title: 'Служба заботы' },
];

/** Слова фразы без «пустых»; для совпадения со словарём каждое должно подойти. */
export function words(target: string): string[] {
  // «ai-агента» — два слова: дефис внутри названия раздела ничего не значит
  return norm(target).replace(/(\S)-(\S)/g, '$1 $2').split(' ').filter((w) => w && !FILLER.has(w) && !FILLER.has(stem(w)));
}

/**
 * Разделы и виды по словарю. Совпадение строгое: все слова фразы покрыты вариантом
 * словаря, и все слова варианта есть во фразе. «Задачи Глеба» так не совпадёт — и
 * правильно: это вопрос боту, а не переход. Несколько совпадений — до трёх кнопок.
 */
export function matchPages(target: string, role: string): PageHit[] {
  const ws = words(target);
  if (!ws.length || ws.length > 5) return [];
  const out: PageHit[] = [];
  for (const p of PAGES) {
    if (p.roles && !p.roles.includes(role)) continue;
    const ok = p.words.some((alt) => alt.every((base) => ws.some((w) => fits(w, base))) && ws.every((w) => alt.some((base) => fits(w, base))));
    if (ok && !out.some((x) => x.path === p.path)) out.push({ path: p.path, title: p.title });
    if (out.length >= 3) break;
  }
  return out;
}

export type EntityQuery =
  | { kind: 'task'; id: string }
  | { kind: 'project'; q: string }
  | { kind: 'person'; q: string }
  | { kind: 'chat'; q: string }
  /** без указания вида: «Сайт», «Маркетинг» — ищем среди проектов и чатов по названию */
  | { kind: 'any'; q: string };

/** Что именно открыть: задача по номеру, проект/доска, чат, человек — или просто название. */
export function entityQuery(target: string): EntityQuery | null {
  const t = norm(target);
  if (!t) return null;
  const num = /^(?:(?:задач\S*|карточк\S*|таск\S*)\s+)?(?:номер\s+|№\s*|#\s*)?(\d{1,7})$/.exec(t.replace(/#/g, ' # ').replace(/\s+/g, ' ').trim());
  if (num) return { kind: 'task', id: num[1] };
  let m = /^(?:проект|доск)\S*\s+(?:проекта\s+)?(.+)$/.exec(t);
  if (m) return { kind: 'project', q: m[1].trim() };
  m = /^(?:чат|переписк|диалог|личк|лс)\S*\s+(?:с|со)\s+(.+)$/.exec(t);
  if (m) return { kind: 'person', q: m[1].trim() };
  m = /^(?:написать|напиши)\s+(.+)$/.exec(t);
  if (m && m[1].split(' ').length <= 2) return { kind: 'person', q: m[1].trim() };
  m = /^(?:чат|переписк|диалог|канал|групп)\S*\s+(.+)$/.exec(t);
  if (m) return { kind: 'chat', q: m[1].trim() };
  const ws = words(t);
  if (ws.length >= 1 && ws.length <= 4) return { kind: 'any', q: ws.join(' ') };
  return null;
}

/** Название проекта или чата подходит к запросу: все слова запроса — основы слов названия. */
/** #5222: «кево», «киво» — так QEVO пишут по-русски («покаж доску демо кево ролики»). */
const ALIAS: Record<string, string> = { кево: 'qevo', киво: 'qevo', кьюево: 'qevo' };

export function nameMatches(query: string, name: string): boolean {
  const q = words(query).map((w) => ALIAS[w] ?? w);
  const n = norm(name).split(' ').filter(Boolean);
  if (!q.length || !n.length) return false;
  return q.every((w) => n.some((x) => fits(x, stem(w)) || fits(w, stem(x))));
}

/** Ключ имени для сравнения в падежах и уменьшительных: «Олей», «Оля», «Ольга» → «ол», «ол», «ольг». */
export const nameKey = (w: string): string => norm(w).split(' ')[0].replace(/(ей|ею|ой|ою|ью|ии|ия|ию|ие|е|и|у|ю|я|а|ь|й)$/, '');

/** Имя латиницей в одном виде для сравнения: Sergey / Sergei / Сергей → «serge», Yuri / Юрий → «iur». */
function latinKey(w: string): string {
  return latinName(w.replace(/ё/gi, 'е'), true).toLowerCase().replace(/[^a-z]/g, '')
    .replace(/x/g, 'ks').replace(/ph/g, 'f').replace(/kh/g, 'h').replace(/ck/g, 'k').replace(/c(?!h)/g, 'k').replace(/w/g, 'v')
    .replace(/[yj]/g, 'i').replace(/ie/g, 'e').replace(/i{2,}/g, 'i').replace(/[aeiou]{1,2}$/, '');
}
/** Запрос и имя на разных алфавитах: имя совпало целиком или его начало («Alex» — Алексей), фамилия — целиком. */
function latinMatches(query: string, fullName: string): boolean {
  const q = query.trim().split(/\s+/).map(latinKey).filter((w) => w.length >= 2);
  const parts = fullName.trim().split(/\s+/).map(latinKey).filter((w) => w.length >= 2);
  if (!q.length || !parts.length) return false;
  const first = parts[0] === q[0] || (q[0].length >= 3 && parts[0].startsWith(q[0]));
  if (q.length === 1) return first || parts.slice(1).includes(q[0]);
  return first && parts.slice(1).includes(q[1]);
}

/**
 * Человек подходит к имени из фразы: по ключам имени — одно начало другого, от двух букв.
 * Первое слово полного имени — имя: по нему и сравниваем; фамилия подходит только целиком
 * («Глебу» — Глеб, но не Глебова).
 */
export function personMatches(query: string, fullName: string): boolean {
  // #5523 п. 3: Sergey и Сергей — один человек
  if (/[a-z]/i.test(query) !== /[a-z]/i.test(fullName)) return latinMatches(query, fullName);
  const q = nameKey(query);
  const parts = norm(fullName).split(' ').filter(Boolean).map(nameKey);
  if (q.length < 2 || !parts.length) return false;
  const [first, ...rest] = parts;
  if (first.length >= 2 && (first.startsWith(q) || q.startsWith(first))) return true;
  return rest.some((p) => p.length >= 2 && p === q);
}

/** Подпись ответа: один вариант — «Открыть «Календарь · неделя»?», несколько — список. */
export function navText(hits: { title: string }[]): string {
  if (hits.length === 1) return `${hits[0].title} — открыть?`;
  return `Нашёл несколько — что открыть: ${hits.map((h) => `«${h.title}»`).join(', ')}?`;
}
