/**
 * Срок задачи из слов человека (#5592, #5574, #5598): день И время, по его часам.
 *
 * До этого у задачи разбирался только день, а время («завтра в 10») терялось и превращалось
 * в 18:00. Правило одно на все пути: первый экран, форма, кнопка «Бот», голос, Telegram.
 * Не названо — пусто: срок не придумываем. Чистые функции, без базы.
 */
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import { isEnglish, parseDueEn } from '../catcher/catcher-en';
import { numeralsToDigits } from './event-draft';
import { parseWhen } from '../stickers/sticker-rules';
import { pickDeadline } from './task-draft';

export interface PickedDue {
  /** День по часам человека, YYYY-MM-DD. */
  date: string | null;
  /** Точный момент, если названо время; иначе null — конец рабочего дня. */
  at: string | null;
  /** Срок сказан, но понять его нельзя: время уже прошло или слова расплывчатые. */
  unclear: boolean;
}

const NONE: PickedDue = { date: null, at: null, unclear: false };
// знак отделяем от слова: «в двенадцать.» — тоже числительное
const norm = (t: string) => numeralsToDigits(` ${String(t ?? '').toLowerCase().replace(/ё/g, 'е').replace(/([а-я])([.,!?;:])/g, '$1 $2')} `);
const pad = (n: number) => String(n).padStart(2, '0');

const DAY_WORD = '(?:сегодня|завтра|послезавтра|понедельник[а-я]*|вторник[а-я]*|сред[ауые]|четверг[а-я]*|пятниц[а-я]|суббот[а-я]|воскресень[а-я]|\\d{1,2}\\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря)|\\d{1,2}[.\\/]\\d{1,2}(?:[.\\/]\\d{2,4})?)';
const UNIT = '(?:час[а-я]*|ч|утра|дня|вечера|ночи)';
/** Что идёт за числом, если это не время: «в 10 филиалах», «к 5 клиентам», «до 15 декабря». */
const NOT_CLOCK = '(?!\\s+(?:январ|феврал|март|апрел|ма[йя]|июн|июл|август|сентябр|октябр|ноябр|декабр|числ|процент|руб|раз|шт|человек|дн[а-я]*|недел|месяц|мин|задач|[а-я]+(?:ах|ях|ам|ям|ов|ев|ами|ями)(?![а-я])))';

/** Время, названное в тексте: «в 10», «в 15:30», «к 9 утра». Числа, которые не время, пропускаем. */
export function clockIn(text: string): { hour: number; minute: number } | null {
  const t = norm(text);
  const forms = [
    // «в 15:00», «к 9-30», «после 19:00», «завтра 10:00»
    new RegExp(`(?:^|\\s)(?:в|к|до|на|после)\\s+(\\d{1,2})(?::|-(?=\\d{2}(?!\\d)))(\\d{2})(?!\\d)\\s*(утра|дня|вечера|ночи)?`),
    new RegExp(`(?:^|\\s)${DAY_WORD}[\\s,]+(\\d{1,2}):(\\d{2})(?!\\d)\\s*(утра|дня|вечера|ночи)?`),
    // «в 10 часов», «к 9 утра», «в 7 вечера»
    new RegExp(`(?:^|\\s)(?:в|к|до|после)\\s+(\\d{1,2})()\\s*(?:час[а-я]*|ч)?\\s*(утра|дня|вечера|ночи)(?![а-я])`),
    new RegExp(`(?:^|\\s)(?:в|к|до|после)\\s+(\\d{1,2})()\\s*(?:час[а-я]*|ч)(?![а-я])()`),
    // «завтра в 10 позвонить», «завтра в 10 30»
    new RegExp(`(?:^|\\s)${DAY_WORD}[\\s,]+(?:в|к|до)\\s+(\\d{1,2})(?:[ .](\\d{2}))?(?![\\d.:])${NOT_CLOCK}()`),
    // «на завтра на 10 утра», «на 7 вечера»; «на 3 дня» и «на 3 ночи» — это сколько, а не когда
    new RegExp('(?:^|\\s)на\\s+(\\d{1,2})()\\s*(?:час[а-я]*|ч)?\\s*(утра|вечера)(?![а-я])'),
    // «на завтра на 10 позвонить», «завтра на 10»
    new RegExp(`(?:^|\\s)${DAY_WORD}[\\s,]+на\\s+(\\d{1,2})()(?=\\s+[а-я]+(?:ть|ти|чь|ться|тись)(?![а-я])|[\\s.!?]*$)()`),
    // «в 10 завтра»
    new RegExp(`(?:^|\\s)(?:в|к)\\s+(\\d{1,2})()[\\s,]+${DAY_WORD}()`),
    // «завтра 10 утра»
    new RegExp(`(?:^|\\s)${DAY_WORD}[\\s,]+(\\d{1,2})()\\s*${UNIT.replace('час[а-я]*|ч|', '')}?\\s*(утра|дня|вечера|ночи)`),
    // «позвонить в 10» — в конце фразы
    new RegExp('(?:^|\\s)(?:в|к|до)\\s+(\\d{1,2})()\\s*(?:по\\s+(?:мск|москве))?[\\s.!?]*$()'),
  ];
  for (const re of forms) {
    const m = re.exec(t);
    if (!m) continue;
    let hour = Number(m[1]);
    const minute = m[2] ? Number(m[2]) : 0;
    const part = m[3] || '';
    if (hour > 23 || minute > 59) continue;
    if (part === 'вечера' && hour < 12) hour += 12;
    if (part === 'дня' && hour >= 1 && hour <= 6) hour += 12;
    if (part === 'ночи' && hour === 12) hour = 0;
    // «в 3» без уточнения — рабочие 15:00; «в 07:00» сказано точно
    if (!part && !m[2] && hour >= 1 && hour <= 7) hour += 12;
    return { hour, minute };
  }
  return null;
}

/** Сказано про срок, но не точно: дату не выдумываем, а переспрашиваем. */
const VAGUE = /(?:^|\s)(?:на днях|на следующей неделе|в ближайш[а-я]+ (?:время|дни)|скоро|попозже|как-нибудь|до праздник[а-я]+|после праздник[а-я]+|к (?:лету|осени|зиме|весне)|до (?:лета|осени|зимы|весны))(?![а-я])/;

/** Есть ли в тексте хоть что-то о времени: без этого сроку от модели верить нельзя. */
export function mentionsTime(text: string): boolean {
  const t = norm(text);
  return VAGUE.test(t) || new RegExp(`(?:^|[^а-я])${DAY_WORD}(?![а-я])`).test(t)
    || /(?:^|[^а-я])(?:недел|месяц|дн(?:я|ю|ей|ем)(?![а-я])|день|час|минут|утр|вечер|срок|дедлайн|числ|квартал|год|январ|феврал|март|апрел|ма[яйе](?![а-я])|июн|июл|август|сентябр|октябр|ноябр|декабр|нов(?:ый|ого|ому) год)/.test(t)
    || /\d{1,2}[.:\/-]\d{1,2}/.test(t)
    || /(?:today|tomorrow|tonight|morning|noon|day|week|month|hour|minute|deadline|due|by |eod|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|[ap]m(?![a-z]))/.test(t);
}

/** Срок из фразы. `tz` — часовой пояс человека, `now` — текущий момент. */
export function pickDue(text: string, now: Date, tz: string): PickedDue {
  const raw = String(text ?? '');
  if (isEnglish(raw)) {
    const d = parseDueEn(raw, now, tz);
    if (!d) return NONE;
    const p = zonedParts(d.at.getTime(), tz);
    const date = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    if (d.at.getTime() <= now.getTime()) return { date: null, at: null, unclear: true };
    return { date, at: p.hh === 18 && p.mm === 0 ? null : d.at.toISOString(), unclear: false };
  }
  const t = norm(raw);
  const zone = / по (?:мск|москве|московскому)(?![а-я])| мск(?![а-я])/.test(t) ? 'Europe/Moscow' : tz;
  const p = zonedParts(now.getTime(), zone);
  // «сейчас» часами человека: все правила дат работают с местным временем
  const local = new Date(p.y, p.m - 1, p.d, p.hh, p.mm);
  const instant = (date: string, h: number, m: number) => {
    const [y, mo, d] = date.split('-').map(Number);
    return new Date(zonedToUtc(y, mo, d, h, m, zone));
  };

  // «через 2 часа», «через полчаса» — от этой минуты
  const half = /(?:^|\s)через\s+(полчаса|полтора\s+часа)(?![а-я])/.exec(t);
  const rel = half ? null : /(?:^|\s)через\s+(\d+)?\s*(час[а-я]*|мин[а-я]*)(?![а-я])/.exec(raw.toLowerCase().replace(/ё/g, 'е'))
    ?? /(?:^|\s)через\s+(\d+)\s*(час[а-я]*|мин[а-я]*)(?![а-я])/.exec(t);
  if (half || rel) {
    const minutes = half ? (half[1] === 'полчаса' ? 30 : 90) : (rel![1] ? Number(rel![1]) : 1) * (/^мин/.test(rel![2]) ? 1 : 60);
    if (minutes > 0 && minutes <= 60 * 24 * 60) {
      const at = new Date(now.getTime() + minutes * 60_000);
      const q = zonedParts(at.getTime(), zone);
      return { date: `${q.y}-${pad(q.m)}-${pad(q.d)}`, at: at.toISOString(), unclear: false };
    }
  }

  const clock = clockIn(raw);
  const byWords = parseWhen(raw, local);
  // день из слов «25-го», «в конце месяца»; время оттуда не берём — оно считает временем и «в 3 филиала»
  const named = /(?:^|\s)(?:\d{1,2}(?:-?го|-?му|\s+числ[а-я]+)|в\s+конце\s+месяца)(?![а-я])/.test(t);
  let date = /(?:до|к)\s+(?:конц[ау]\s+(?:рабочего\s+)?дня|вечера|вечеру)(?![а-я])/.test(t) && !/завтра/.test(t)
    ? `${p.y}-${pad(p.m)}-${pad(p.d)}` : pickDeadline(raw, local) ?? (named ? byWords.date : null);
  // «на этой неделе» — до её пятницы
  if (!date && /(?:^|\s)на\s+этой\s+неделе/.test(t)) date = pickDeadline('до конца недели', local);

  const part = /(?:^|\s)утром(?![а-я])/.test(t) ? 10 : /(?:^|\s)(?:после\s+обеда|днем)(?![а-я])/.test(t) ? 15 : null;
  const time = clock ?? (part !== null && date ? { hour: part, minute: 0 } : null);
  if (!date && clock) {
    // время без дня: ещё не прошло — сегодня, прошло — завтра
    const today = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
    const next = new Date(p.y, p.m - 1, p.d + 1);
    date = clock.hour * 60 + clock.minute > p.hh * 60 + p.mm ? today : `${next.getFullYear()}-${pad(next.getMonth() + 1)}-${pad(next.getDate())}`;
  }
  if (!date) return { ...NONE, unclear: VAGUE.test(t) };
  if (!time) return { date, at: null, unclear: false };
  const at = instant(date, time.hour, time.minute);
  // «сегодня в 10», когда уже полдень: ставить задачу на прошедшее время нельзя
  if (at.getTime() <= now.getTime()) return { date: null, at: null, unclear: true };
  return { date, at: at.toISOString(), unclear: false };
}

const DAY_CASE = '(?:сегодня|завтра|послезавтра|понедельник[а-я]*|вторник[а-я]*|сред[ауые]|четверг[а-я]*|пятниц[а-я]|суббот[а-я]|воскресень[а-я])';
const NUM_WORD = '(?:\\d{1,2}(?:[:.-]\\d{2})?|(?:двадцать\\s+)?(?:один|два|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать|тринадцать|четырнадцать|пятнадцать|шестнадцать|семнадцать|восемнадцать|девятнадцать|двадцать)(?![а-яё])(?:\\s+(?:тридцать|сорок|пятнадцать|ноль ноль))?)';
const CLOCK_TAIL = `(?:[\\s,]+на\\s+${NUM_WORD}(?:\\s*(?:утра|вечера)|(?=\\s+[а-яё]+(?:ть|ти|чь|ться|тись)(?![а-яё])|[\\s.!]*$))|[\\s,]+(?:в|к|до|после)?\\s*${NUM_WORD}(?:\\s*(?:час[а-я]*|ч(?![а-я])|утра|дня|вечера|ночи))*(?:\\s+по\\s+(?:мск|москве))?|[\\s,]+(?:утром|днем|днём|вечером|после\\s+обеда))`;
const DUE_BODY = `(?:(?:к|ко|до|на|в|во)\\s+)?(?:${DAY_CASE}|конц[ау]\\s+(?:недели|месяца|(?:рабочего\\s+)?дня)|\\d{1,2}\\s+(?:января|февраля|марта|апреля|мая|июня|июля|августа|сентября|октября|ноября|декабря))(?:${CLOCK_TAIL})?|через\\s+(?:\\d+\\s+|полтора\\s+)?(?:полчаса|час[а-я]*|мин[а-я]*|дн[а-я]*|день|недел[а-я]*)|(?:в|к)\\s+\\d{1,2}:\\d{2}|(?:в|к)\\s+\\d{1,2}\\s+(?:час[а-я]*|утра|вечера)`;
const HEAD = new RegExp(`^(?:${DUE_BODY})[\\s,.:;—-]+(?=\\S)`, 'iu');
const TAIL = new RegExp(`[\\s,.;—-]+(?:${DUE_BODY})[\\s.!,]*$`, 'iu');
const URGENT_EDGE = /^(?:срочно|срочная задача)[\s,:—-]+(?=\S)|[\s,;—-]+срочно[\s.!]*$/iu;

/** Убрать срок с краёв названия: он стоит в своём поле. В середине фразы ничего не трогаем. */
export function stripDue(title: string): string {
  let t = String(title ?? '').trim();
  for (let i = 0; i < 3; i++) {
    const next = t.replace(HEAD, '').replace(TAIL, '').replace(URGENT_EDGE, '').trim();
    if (next === t || next.length < 3) break;
    t = next;
  }
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
}
