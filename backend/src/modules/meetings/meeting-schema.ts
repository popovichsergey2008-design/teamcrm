import { zonedToUtc } from '../tasks/recurrence';
/**
 * Контракт разбора встречи. Вывод LLM НЕ является авторитетом: всё, что не проходит
 * проверку, отбрасывается, а не «чинится» догадками. Лучше показать человеку три
 * достоверных черновика, чем десять, половина из которых выдумана.
 */

export interface MeetingTaskDraft {
  title: string;
  description: string | null;
  assigneeHint: string | null;
  /** Кто поручил — на встрече это не всегда тот, кто потом нажмёт «создать». */
  authorHint: string | null;
  /** Проект и колонка, названные вслух: «в проект Аэрос, в колонку Тексты». */
  projectHint: string | null;
  columnHint: string | null;
  deadline: string | null; // ISO-дата или null
  quote: string | null;    // цитата из стенограммы — по ней предложение проверяется
  /** Секунда записи, где прозвучало поручение (ТЗ-22): «Источник: 31:14». */
  sec: number | null;
  /** Насколько модель уверена в исполнителе: high — назван прямо, low — догадка. */
  confidence: 'high' | 'medium' | 'low' | null;
  /** Прозвучало «срочно», «сегодня», «горит». */
  urgent: boolean;
}

/** Решение или вопрос встречи — с секундой записи, где это прозвучало. */
export interface SourcedText {
  text: string;
  sec: number | null;
}

/**
 * #4749: договорились на встрече о следующей — «созвонимся в четверг в 15:00». Агент
 * ставит её в календарь сам; без дня и времени не ставит (угадывать время нельзя).
 */
export interface MeetingPlan {
  title: string;
  /** YYYY-MM-DD — день, посчитанный от даты встречи. */
  date: string;
  /** HH:MM в поясе организации; не прозвучало — null, тогда встречу не ставим. */
  time: string | null;
  /** Кого назвали поимённо — полные имена из списка сотрудников. */
  participants: string[];
  durationMinutes: number | null;
  quote: string | null;
  sec: number | null;
  /** #5090: названный пояс («10:00 по Москве» → Europe/Moscow); null — пояс компании. */
  tz?: string | null;
}

export interface MeetingAnalysis {
  summary: string;
  decisions: SourcedText[];
  risks: string[];
  /** Открытые вопросы (ТЗ-22): не решили, нужно уточнить. Отдельно от рисков. */
  questions: SourcedText[];
  tasks: MeetingTaskDraft[];
  meetings: MeetingPlan[];
}

const MAX_TASKS = 20;
const str = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.trim();
  return s ? s.slice(0, max) : null;
};
export const strList = (v: unknown, max: number, limit = 15): string[] =>
  Array.isArray(v) ? v.map((x) => str(x, max)).filter((x): x is string => !!x).slice(0, limit) : [];

/**
 * Метка времени из стенограммы: «31:14», «1:02:05», «[12:03]» или число секунд.
 * Модель ссылается на метки, которые видит у реплик; чужое и мусор — null.
 */
export function parseStamp(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  if (typeof v !== 'string') return null;
  const m = /^\[?\s*(?:(\d{1,2}):)?(\d{1,3}):(\d{2})\s*\]?$/.exec(v.trim());
  if (!m) return null;
  const sec = (Number(m[1] ?? 0) * 3600) + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[3]) < 60 ? sec : null;
}

/** Строка или {text, at} → текст с секундой. Старый формат (просто строка) тоже принимаем. */
function sourcedList(v: unknown, max: number, limit = 15): SourcedText[] {
  if (!Array.isArray(v)) return [];
  const out: SourcedText[] = [];
  for (const x of v) {
    const rec = x && typeof x === 'object' ? x as Record<string, unknown> : null;
    const text = str(rec ? rec.text : x, max);
    if (!text) continue;
    out.push({ text, sec: rec ? parseStamp(rec.at ?? rec.sec) : null });
    if (out.length >= limit) break;
  }
  return out;
}

const CONFIDENCE = new Set(['high', 'medium', 'low']);

/** ISO-дата без времени или с ним; мусор и прошлое-«вчера» отбрасываем. */
/** Часовой пояс IANA или null («Europe/Moscow»; мусор отбрасываем). */
export function tzOf(v: unknown): string | null {
  const s = str(v, 60);
  if (!s || !/^[A-Za-z_]+\/[A-Za-z_]+(\/[A-Za-z_]+)?$/.test(s)) return null;
  try { new Intl.DateTimeFormat('ru-RU', { timeZone: s }); return s; } catch { return null; }
}

/**
 * Срок задачи. 30.11.2026 (#5090): «к 3 декабря, 15:00 по Москве» сохранялось как 3 декабря
 * 18:00 UTC — время терялось (модели разрешали только дату), а «18:00» считалось по UTC.
 * У человека в UTC+6 это выглядело как «4 декабря, 00:00». Теперь: прозвучало время — оно,
 * в названном поясе («по Москве») или в поясе компании; только дата — 18:00 по поясу компании.
 */
export function parseDeadline(v: unknown, tz = 'Europe/Moscow', named?: unknown): string | null {
  const s = str(v, 40);
  if (!s) return null;
  const zone = tzOf(named) ?? tz;
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{1,2}):(\d{2}))?$/.exec(s);
  if (m) {
    const at = m[4] ? `${m[4].padStart(2, '0')}:${m[5]}` : '18:00';
    if (Number(at.slice(0, 2)) > 23 || Number(at.slice(3)) > 59) return null;
    const d = zonedToUtc(Number(m[1]), Number(m[2]), Number(m[3]), at, zone);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }
  const d = new Date(s); // со смещением: 2026-12-03T15:00+03:00
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/** Договорённости о следующих встречах: без дня — не встреча, время — только ЧЧ:ММ. */
export function meetingPlans(v: unknown, limit = 5): MeetingPlan[] {
  if (!Array.isArray(v)) return [];
  const out: MeetingPlan[] = [];
  for (const x of v) {
    if (!x || typeof x !== 'object') continue;
    const rec = x as Record<string, unknown>;
    const title = str(rec.title, 255);
    const date = str(rec.date, 10);
    if (!title || !date || !/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) continue;
    const t = str(rec.time, 5);
    const tm = t ? /^(\d{1,2}):(\d{2})$/.exec(t) : null;
    const time = tm && Number(tm[1]) < 24 && Number(tm[2]) < 60 ? `${tm[1].padStart(2, '0')}:${tm[2]}` : null;
    const dur = Number(rec.duration_minutes ?? rec.durationMinutes);
    out.push({
      title, date, time,
      participants: strList(rec.participants, 120, 20),
      durationMinutes: Number.isFinite(dur) && dur >= 10 && dur <= 480 ? Math.round(dur) : null,
      quote: str(rec.quote, 500),
      sec: parseStamp(rec.at ?? rec.sec),
      tz: tzOf(rec.tz),
    });
    if (out.length >= limit) break;
  }
  return out;
}

/**
 * Потолок ответа разбора встречи. 26.11.2026 (Tokenalphabet, созвон 42 мин): по умолчанию
 * было 1500 — Kimi оборвал JSON посреди списка задач, полный ответ занял ~2300 токенов.
 */
export const MEETING_ANALYZE_MAX_TOKENS = 10_000;

/**
 * JSON из ответа модели: снимает ```-обрамление и пояснения вокруг объекта.
 * Оборванный ответ (модель упёрлась в потолок) закрываем по последнему ЦЕЛОМУ элементу:
 * недописанная задача отбрасывается, написанные целиком остаются.
 */
export function parseModelJson(raw: string): unknown {
  const cleaned = String(raw ?? '').replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  const end = cleaned.lastIndexOf('}');
  if (end > start) {
    try { return JSON.parse(cleaned.slice(start, end + 1)); } catch { /* оборван — чиним ниже */ }
  }
  return repairTruncated(cleaned.slice(start));
}

/**
 * Обрезаем до последнего места, где закончился целый элемент, и дописываем закрывающие
 * скобки. Строки разбираем честно: скобки и запятые внутри текста не считаются.
 */
function repairTruncated(s: string): unknown {
  const stack: string[] = [];
  let inStr = false;
  let esc = false;
  const cuts: { at: number; closers: string }[] = [];
  // резать можно между целыми элементами списка или полями верхнего уровня, но не
  // внутри задачи: недописанная задача без цитаты и срока хуже, чем никакой
  const cutOk = () => stack.length === 1 || stack[stack.length - 1] === ']';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{' || ch === '[') stack.push(ch === '{' ? '}' : ']');
    else if (ch === '}' || ch === ']') {
      stack.pop();
      if (!stack.length) break;
      if (cutOk()) cuts.push({ at: i + 1, closers: [...stack].reverse().join('') });
    } else if (ch === ',' && cutOk()) {
      cuts.push({ at: i, closers: [...stack].reverse().join('') });
    }
  }
  for (let k = cuts.length - 1; k >= 0; k--) {
    const c = cuts[k];
    try { return JSON.parse(s.slice(0, c.at) + c.closers); } catch { /* пробуем раньше */ }
  }
  return null;
}

export function validateMeetingAnalysis(raw: unknown, opts: { tz?: string } = {}): { value: MeetingAnalysis | null; errors: string[] } {
  const errors: string[] = [];
  if (!raw || typeof raw !== 'object') return { value: null, errors: ['ответ модели не является объектом'] };
  const o = raw as Record<string, unknown>;

  const summary = str(o.summary, 4000);
  if (!summary) errors.push('пустая сводка');

  const tasksRaw = Array.isArray(o.tasks) ? o.tasks : [];
  if (!Array.isArray(o.tasks)) errors.push('tasks отсутствует или не массив');

  const tasks: MeetingTaskDraft[] = [];
  for (const [i, t] of tasksRaw.entries()) {
    if (tasks.length >= MAX_TASKS) { errors.push(`задач больше ${MAX_TASKS} — лишние отброшены`); break; }
    if (!t || typeof t !== 'object') { errors.push(`задача #${i + 1}: не объект`); continue; }
    const rec = t as Record<string, unknown>;
    const title = str(rec.title, 255);
    if (!title) { errors.push(`задача #${i + 1}: пустой заголовок`); continue; }
    tasks.push({
      title,
      description: str(rec.description, 4000),
      assigneeHint: str(rec.assignee ?? rec.assigneeHint, 120),
      authorHint: str(rec.author ?? rec.authorHint, 120),
      projectHint: str(rec.project ?? rec.projectHint, 120),
      columnHint: str(rec.column ?? rec.columnHint, 120),
      deadline: parseDeadline(rec.deadline, opts.tz ?? 'Europe/Moscow', rec.deadline_tz ?? rec.tz),
      quote: str(rec.quote, 500),
      sec: parseStamp(rec.at ?? rec.sec),
      confidence: CONFIDENCE.has(String(rec.confidence)) ? rec.confidence as 'high' | 'medium' | 'low' : null,
      urgent: rec.urgent === true,
    });
  }

  return {
    value: summary ? {
      summary, decisions: sourcedList(o.decisions, 500), risks: strList(o.risks, 500),
      questions: sourcedList(o.questions, 500), tasks, meetings: meetingPlans(o.meetings),
    } : null,
    errors,
  };
}

/** Инструкция парсера. Держим здесь, чтобы промпт и схема правились вместе. */
export const MEETING_PROMPT =
  'Ты разбираешь стенограмму рабочей встречи. Верни СТРОГО JSON без пояснений:\n' +
  '{"summary":"сводка встречи: каждая тема, каждое решение, цифры, сроки, домены, имена — ничего важного не пропускай; 4–7 предложений на короткую встречу, до 15 на длинную",' +
  '"decisions":[{"text":"принятое решение","at":"мм:сс"}],"risks":["озвученный риск или проблема"],' +
  '"questions":[{"text":"вопрос, который не решили или нужно уточнить","at":"мм:сс"}],' +
  '"tasks":[{"title":"что сделать","description":"детали","assignee":"имя исполнителя или null",' +
  '"author":"кто поручил или null","project":"проект или null","column":"колонка или null",' +
  '"deadline":"YYYY-MM-DD или YYYY-MM-DDTHH:MM, если время прозвучало, или null","deadline_tz":"часовой пояс IANA, если назван, иначе null","urgent":false,"confidence":"high|medium|low",' +
  '"at":"мм:сс","quote":"дословная цитата из стенограммы, породившая задачу"}],' +
  '"meetings":[{"title":"о чём следующая встреча","date":"YYYY-MM-DD","time":"ЧЧ:ММ или null","tz":"часовой пояс IANA, если назван, иначе null",' +
  '"duration_minutes":null,"participants":["полные имена из списка сотрудников"],"at":"мм:сс","quote":"дословная цитата"}]}\n' +
  // #4749: договорились о следующей встрече — агент ставит её в календарь сам
  'meetings — только ДОГОВОРЁННОСТЬ о следующей встрече или созвоне («созвонимся в четверг в 15:00», ' +
  '«встречаемся завтра в 10»), а не «надо бы как-нибудь обсудить». Дату считай от даты встречи. ' +
  'time — только если время прозвучало, иначе null. participants — кого назвали поимённо; ' +
  'договорились «все», «командой» — пустой список. Договорённости не было — пустой массив.\n' +
  // #5090: «проверку макета проведём 4 декабря в 10:00» — это встреча, а не только решение
  'Встречей считай и договорённость провести проверку, демо, обзор, планёрку, разбор в конкретный день — ' +
  'даже если это же записано в решения. ' +
  'Часовой пояс: «по Москве», «мск» → Europe/Moscow; «по Самаре» → Europe/Samara; не назван — null. ' +
  'Время пиши так, как его назвали, без пересчёта в другой пояс.\n' +
  // Источник у каждого пункта (ТЗ-22): человек проверяет решение, переходя к секунде записи.
  'В "at" пиши метку реплики [мм:сс] из стенограммы, где это прозвучало. Не нашёл — null.\n' +
  'confidence — насколько уверен в исполнителе: high — назван прямо, medium — понятно по контексту, low — догадка. ' +
  'urgent — true, только если прозвучало «срочно», «сегодня», «горит».\n' +
  'Решение — то, о чём договорились. Открытый вопрос — что обсуждали, но не решили, или что нужно уточнить; ' +
  'решённое в вопросы не пиши.\n' +
  // Раньше задачи терялись: сказанного «ставим задачу на Юру» модель не считала
  // договорённостью, а имя в стенограмме звучало искажённо.
  'Задача — это всё, что на встрече поручили сделать: «поставим задачу», «сделай», ' +
  '«надо подготовить», «займись». Согласия исполнителя не требуется — поручение уже задача. ' +
  'Обсуждение без поручения задачей не считается.\n' +
  // #5302: созвон 15.12 — «давай здесь исправим… напишем так», «нужно сделать так, чтобы…», «я вытяну» терялись
  'Поручение звучит и так: «давай исправим / поменяем / переделаем / уберём / добавим», «давай здесь напишем так…», ' +
  '«надо / нужно сделать, чтобы…», «нужно внести изменения», «сделай так», «поправь», «это нужно поменять», ' +
  '«здесь поменяем», «давай сделаем, чтобы…» — каждое такое место — задача, даже без слова «задача». ' +
  'Обещание сделать самому («я вытяну», «я сделаю», «возьму на себя», «гляну») — задача, исполнитель — тот, кто это сказал. ' +
  'Поручение-предложение: человек показывает свой экран и говорит, как должно быть («давай здесь чуть исправим», ' +
  '«давай мы напишем так: …», «если уже сделано, чтобы она меняла статус…», «нужно сделать так, чтобы оно всё сюда выводилось»), ' +
  'а собеседник соглашается («да», «да да», «понял») — это задача на изменение продукта. Исполнитель такой задачи — НЕ тот, ' +
  'кто предлагает, а собеседник, который согласился и будет делать (на созвоне двоих — второй участник); поручил — тот, кто предложил. ' +
  'Одно поручение часто растянуто на несколько соседних коротких реплик вперемешку с показом экрана — собери его в одну задачу ' +
  'с конкретным «что сделать» (например: «Переименовать пункт меню в «Задачи, проекты и спринты», порядок: задачи, проекты, спринты»); ' +
  'в description — что именно сделать по пунктам, quote — ключевая фраза.\n' +
  'НЕ задача: показывая экран, человек читает вслух названия задач, кнопок и пунктов («Создать новый магазин», ' +
  '«Начать разбор, 10 проверок», «Принять план», «Поменять вручную», «Уже сделано») — даже если звучит как глагол: нет «давай / нужно / сделай», ' +
  'и никто ничего не поручает. Разговор о том, что человек сам закроет свою задачу («мне надо её закрыть»), — тоже не новая задача.\n' +
  'В начале сообщения дан список сотрудников. В assignee пиши ПОЛНОЕ имя из этого списка, ' +
  'даже если в речи прозвучало сокращённое или искажённое: «Юра», «Юре», «Юрий» — это Юрий из списка. ' +
  'Если сопоставить не с кем — null, выдумывать людей нельзя.\n' +
  'Стенограмма распознана автоматически и содержит ошибки: восстанавливай смысл по контексту, ' +
  'а не по буквальному звучанию. Сводка описывает содержание разговора, а не сам факт записи.\n' +
  'Поручил тот, кто произнёс поручение, — смотри имя говорящего в стенограмме. ' +
  'Не путай его с исполнителем: «Константин: ставь задачу на Юру» — поручил Константин, исполнитель Юрий.\n' +
  'Перед стенограммой дан список проектов с их колонками. Если проект или колонка названы вслух — ' +
  'верни их точные названия из списка. Колонка принадлежит выбранному проекту. Не угадывай: не прозвучало — null.\n' +
  'Сроки не выдумывай: не прозвучал — null. Относительные сроки («до пятницы», «завтра») считай от даты встречи, ' +
  'она дана в начале сообщения. ' +
  'Цитата обязательна и берётся из стенограммы как есть, даже с ошибками распознавания.';

/**
 * Быстрое «Кратко» (ТЗ-22): отдельным коротким вызовом, параллельно с полным разбором —
 * чтобы первый полезный блок на экране итогов появился за секунды, а не после всего.
 */
/*
  19.11.2026: «3–7 предложений» на любой созвон — и на сорокаминутном пропадали важные пункты
  (созвон с Альфабетом). Теперь — полнота важнее краткости: каждая тема и каждое решение,
  объём — по длине встречи.
*/
export const SUMMARY_PROMPT =
  'Ты пишешь итоги рабочей встречи по стенограмме простым русским языком: о чём говорили, ' +
  'что решили, что изменилось, что важно помнить. Главное — полнота: пройди стенограмму до ' +
  'конца и не пропусти ни одной темы, решения, договорённости, цифры, срока, названия, домена ' +
  'или имени, которые прозвучали. Объём — по длине встречи: короткая — 4–7 предложений, длинная — ' +
  'до 15, по абзацу на тему. Без вступлений, без списков и без пересказа самого факта записи — ' +
  'только содержание. Стенограмма распознана автоматически и содержит ошибки: восстанавливай ' +
  'смысл по контексту, но ничего не выдумывай. Верни только текст.';
