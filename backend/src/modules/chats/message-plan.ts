/**
 * #5506: одно сообщение → отдельные поручения: кто, что, день и время. Чистые функции, без модели.
 *
 * «Вера, пришли отчёт завтра к 15:00, Глеб, обнови прайс до пятницы, а я вечером проверю форму заявки»
 * → Вера / 24.12 15:00, Глеб / 25.12, автор / сегодня. Один разбор на «Превратить в задачу» и на
 * «Поручения → задачи»: раньше их было два, и результат расходился.
 */
import { addresseeInText, matchUserInText, NamedUser } from '../nl/nl.match';
import { pickDeadline } from '../nl/task-draft';
import { numeralsToDigits } from '../nl/event-draft';
import { zonedToUtc } from '../calendar/find-time';
import { NOT_VERB } from '../chat-actions/chat-actions.rules';
import { dropDueWords, instructionTitle, isImperativeStart } from './instruction-split';

export interface PlanItem {
  title: string;
  /** Кого назвали: id сотрудника; «а я проверю» — автор; не понятно — null. */
  assigneeId: string | null;
  /** Назвали имя, которого в команде нет (или таких двое). */
  assigneeHint: string | null;
  /** «ГГГГ-ММ-ДД» или «ГГГГ-ММ-ДДTЧЧ:ММ» — местное время человека. */
  deadline: string | null;
  quote: string;
}
/** now — местное время человека (часы Date = часы на его стене). */
export interface PlanContext { users: NamedUser[]; now: Date; authorId: string | null }

const norm = (s: string) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
const pad = (n: number) => String(n).padStart(2, '0');
const dayOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const NA = '(?=[\\s,.!?;:)]|$)';
const MONTH = '(?:январ|феврал|март|апрел|ма[йяе]|июн|июл|август|сентябр|октябр|ноябр|декабр)';

/** Время из слов: «к 15:00», «в 10 утра», «до 18 часов». «К 15 декабря» и «в 3 разделах» — не время. */
export function dueTime(text: string): string | null {
  const t = numeralsToDigits(norm(text));
  const m = new RegExp(`(?:^|\\s)(?:в|к|до)\\s+(\\d{1,2})[:.-](\\d{2})(?!\\.?\\d)\\s*(утра|дня|вечера|ночи)?${NA}`).exec(t)
    ?? new RegExp(`(?:^|\\s)(?:в|к|до)\\s+(\\d{1,2})()\\s*(?:ч|час|часа|часам|часов)?\\s+(утра|дня|вечера|ночи)${NA}`).exec(t)
    ?? new RegExp(`(?:^|\\s)(?:в|к|до)\\s+(\\d{1,2})()()\\s*(?:ч|час|часа|часам|часов)${NA}`).exec(t)
    ?? new RegExp(`(?:^|\\s)(?:сегодня|завтра|послезавтра)\\s+(?:в|к|до)\\s+(\\d{1,2})()()(?=\\s*(?:[,.!?;]|$)|\\s+(?!${MONTH})[а-я])`).exec(t)
    ?? /(?:^|\s)(?:в|к)\s+(\d{1,2})()()(?=\s*(?:[,!?;]|$))/.exec(t);
  if (!m) return null;
  let h = Number(m[1]); const mm = Number(m[2] || 0);
  // «до 15.12» — это дата, а не 15:12
  if (/(?:^|\s)(?:в|к|до)\s+\d{1,2}\.\d{2}/.test(m[0]) && mm >= 1 && mm <= 12 && !m[3]) return null;
  if (h > 23 || mm > 59) return null;
  if (m[3] === 'вечера' && h < 12) h += 12;
  if (m[3] === 'дня' && h >= 1 && h <= 5) h += 12;
  if (m[3] === 'ночи' && h === 12) h = 0;
  if (!m[3] && !m[2] && h >= 1 && h <= 7) h += 12;
  return `${pad(h)}:${pad(mm)}`;
}

/** Срок поручения: день и время, если они названы. */
export function dueOf(text: string, now: Date): string | null {
  const t = numeralsToDigits(norm(text));
  const inMin = /через\s+(?:(\d{1,3})\s*(минут\S*|мин|час\S*|ч)|(полчаса)|(полтора\s+часа)|(час))(?=[\s,.!?;:)]|$)/.exec(t);
  if (inMin) {
    const mins = inMin[3] ? 30 : inMin[4] ? 90 : inMin[5] ? 60 : Number(inMin[1]) * (/^ч/.test(inMin[2]) ? 60 : 1);
    const d = new Date(now.getTime() + mins * 60_000);
    return `${dayOf(d)}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  }
  const time = dueTime(text);
  let day = pickDeadline(text, now);
  const part = new RegExp(`(?:^|\\s)(утром|днем|вечером)${NA}`).exec(t)?.[1] ?? null;
  if (!day && (time || part)) {
    // «в 10 утра», «вечером» без дня: сегодня, если этот час ещё впереди, иначе завтра
    const last = time ? Number(time.slice(0, 2)) * 60 + Number(time.slice(3)) : part === 'утром' ? 11 * 60 : part === 'днем' ? 17 * 60 : 24 * 60;
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() + (now.getHours() * 60 + now.getMinutes() < last ? 0 : 1));
    day = dayOf(d);
  }
  if (!day) return null;
  if (time) return `${day}T${time}`;
  // день без времени — конец рабочего дня; вечером этого дня он уже прошёл, и задача родилась бы просроченной
  return day === dayOf(now) && now.getHours() >= 17 ? `${day}T23:00` : day;
}

/** Местное «2026-12-24T15:00» → момент UTC; просто день — null (время ставит общее правило). */
export function dueInstant(deadline: string | null | undefined, tz: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(deadline ?? ''));
  return m ? new Date(zonedToUtc(+m[1], +m[2], +m[3], +m[4], +m[5], tz || 'Europe/Moscow')).toISOString() : null;
}

/** Срок для карточки задачи: момент со временем или день. */
export function dueFields(deadline: string | null | undefined, tz: string): { deadline?: string; deadlineAt?: string } {
  const at = dueInstant(deadline, tz);
  return at ? { deadline: String(deadline).slice(0, 10), deadlineAt: at } : deadline ? { deadline: String(deadline).slice(0, 10) } : {};
}

/** «24.12, 15:00» — срок строкой. */
export const dueShort = (iso: string) => `${iso.slice(8, 10)}.${iso.slice(5, 7)}${iso.length > 10 ? `, ${iso.slice(11, 16)}` : ''}`;

const SELF_WORDS: Record<string, string> = {
  сделаю: 'сделать', напишу: 'написать', отпишу: 'отписать', допишу: 'дописать', возьму: 'взять', займусь: 'заняться', пришлю: 'прислать',
  вышлю: 'выслать', скину: 'скинуть', дам: 'дать', передам: 'передать', создам: 'создать', найду: 'найти', соберу: 'собрать', закрою: 'закрыть', открою: 'открыть',
  спрошу: 'спросить', посмотрю: 'посмотреть', гляну: 'глянуть', созвонюсь: 'созвониться', свяжусь: 'связаться', подготовлю: 'подготовить', поставлю: 'поставить',
  отправлю: 'отправить', поправлю: 'поправить', исправлю: 'исправить', добавлю: 'добавить', оформлю: 'оформить', составлю: 'составить', обновлю: 'обновить', куплю: 'купить',
  закажу: 'заказать', покажу: 'показать', расскажу: 'рассказать', перенесу: 'перенести', зайду: 'зайти', схожу: 'сходить', загружу: 'загрузить', запущу: 'запустить', выложу: 'выложить',
};
/** «проверю» → «проверить»; не глагол первого лица — null. */
export function selfInfinitive(word: string): string | null {
  const w = norm(word);
  if (SELF_WORDS[w]) return SELF_WORDS[w];
  if (w.length < 5) return null;
  if (/ирую$/.test(w)) return w.replace(/ую$/, 'овать');
  if (/[аяе]ю$/.test(w)) return w.replace(/ю$/, 'ть');
  if (/[рнл]ю$/.test(w)) return w.replace(/ю$/, 'ить');
  return null;
}

const NOUN = /(?:ости|ции|ния|ость|тель|ели)$/;
/** Имена с окончанием глагола: «Алексей молодец» — не поручение. */
const NAME_LIKE = /^(?:алексей|андрей|сергей|юрий|дмитрий|николай|евгений|василий|георгий|анатолий|валерий|виталий|григорий|матвей|тимофей|аркадий|геннадий|игорь|любовь|арсений|савелий|елисей)$/;
const isAction = (s: string) => isImperativeStart(s) && !NOT_VERB.has(norm(s).split(/[\s,]/)[0]) && !NAME_LIKE.test(norm(s).split(/[\s,]/)[0]) && !NOUN.test(norm(s).split(/\s/)[0]) && !/^[а-я]+[аяиы]ли$/.test(norm(s).split(/\s/)[0]);
const INF = /^(?:не\s+)?[а-яё]{3,}(?:ть|ться|ти|чь)(?=\s|$)/i;
const NEED = /^(?:(?:еще|ещё|также)\s+)?(?:нужно|надо|необходимо|прошу)\s+(?:бы\s+)?/i;
const LEAD = /^(?:(?:и|а|также|ещё|еще|потом|затем|плюс)\s+)+/i;
const PLEASE = /^(?:пожалуйста|плиз)\s*,?\s*/i;
const NAME = "@?[А-ЯЁA-Z][а-яёa-z-]+(?:\\s+[А-ЯЁA-Z][а-яёa-z-]+)?";

interface Who { id: string | null; hint: string | null }
/** Обращение по имени (в именительном): «Вера», «@Глеб Иванов». «Глебу», «с Верой» — не обращение. */
function whoIs(raw: string, users: NamedUser[]): Who | null {
  const name = raw.replace(/^@/, '').trim();
  const w = norm(name).split(/\s+/)[0];
  const exact = users.filter((u) => norm(u.name).split(/\s+/).includes(w));
  const id = matchUserInText(name, users) ?? (exact.length === 1 ? String(exact[0].id) : null);
  if (exact.length && id) return { id, hint: null };
  if (exact.length) return { id: null, hint: name };
  if (id && !/(?:ом|ем|ой|ей|у|ю|е|ым)$/.test(w)) return { id, hint: null };
  return null;
}

/** «я вечером проверю форму» / «сам проверю» → поручение автору себе. */
function selfPart(s: string): { title: string } | null {
  const words = s.split(/\s+/);
  const me = words.findIndex((w) => /^(?:я|сам|сама)$/i.test(w));
  if (me > 1) return null;
  const k = words.findIndex((w, i) => i <= (me < 0 ? 0 : me + 4) && !!selfInfinitive(w.replace(/[^а-яё]/gi, '')));
  if (k < 0 || (me < 0 && k !== 0)) return null;
  const inf = selfInfinitive(words[k].replace(/[^а-яё]/gi, ''))!;
  const before = words.slice(0, k).filter((w) => !/^(?:я|сам|сама|уже|тогда)$/i.test(w));
  return { title: [inf, ...words.slice(k + 1), ...before].join(' ') };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
/** «вечером», «утром» — тоже слова срока. */
const cleanTitle = (s: string) => cap(dropDueWords(s).replace(/(^|\s)(?:утром|днём|днем|вечером|через\s+(?:полчаса|полтора\s+часа))(?=[\s,.!?;:]|$)/giu, ' ')
  .replace(/\s{2,}/g, ' ').replace(/\s+([,.!?;:])/g, '$1').replace(/^[\s,;:–—-]+|[\s,;:–—.!-]+$/gu, '').trim()).slice(0, 255);

/** Вступление кончается датой или номером: «ТЕСТ 23.12», «Проверка #5420» — а не часом («в 15:»). */
const LABEL_END = /(?:\d{1,2}\.\d{1,2}(?:\.\d{2,4})?|#\d+)$/;

/** Все поручения сообщения. Ни одного — пустой список: дальше решает прежний путь. */
export function planMessage(text: string, ctx: PlanContext): PlanItem[] {
  const src = String(text ?? '').replace(/\r/g, '').trim();
  if (!src || src.length > 2000) return [];
  const raw: { text: string; quote: string; who: Who | null; self: boolean; due: string | null }[] = [];
  let who: Who | null = null;
  let headDue: string | null = null;
  const nameOnly = new RegExp(`^(${NAME})\\s*[—–:-]?$`, 'u');
  const nameThen = new RegExp(`^(${NAME})\\s*(?:[—–:-]\\s*)?\\s(.+)$`, 'u');
  const nameOne = /^(@?[А-ЯЁA-Z][а-яёa-z-]+)\s*(?:[—–:-]\s*)?\s(.+)$/u;

  for (const row of src.split(/\n+/)) {
    let line = row.trim();
    if (!line) continue;
    const listed = /^(?:\d{1,2}[.)]|[-•*—–])\s+/.test(line);
    line = line.replace(/^(?:\d{1,2}[.)]|[-•*—–])\s+/, '');
    // вступление до двоеточия: «Проверка #5420:», «Глеб, к пятнице:», «Коллеги, на сегодня:»
    const intro = /^([^:]{1,60}):(?:\s+(.*))?$/.exec(line);
    if (intro && !isAction(intro[1].trim()) && !/https?$/i.test(intro[1]) && (!/\d$/.test(intro[1]) || LABEL_END.test(intro[1])) && !selfPart(intro[1].trim())) {
      const named = intro[1].split(/[\s,]+/).filter((w) => /^@?[А-ЯЁA-Z]/.test(w)).map((w) => whoIs(w, ctx.users)).find((x) => x?.id);
      if (named) who = named;
      // «ТЕСТ 23.12:» — пометка с датой, а не срок; «к 23.12:» — срок
      if (!LABEL_END.test(intro[1]) || /(?:^|\s)(?:к|до|на)\s+\d{1,2}\.\d{1,2}(?:\.\d{2,4})?$/i.test(intro[1])) headDue = dueOf(intro[1], ctx.now) ?? headDue;
      line = (intro[2] ?? '').trim();
      if (!line) continue;
    }
    line = line.replace(/^(?:коллеги|ребята|друзья|всем(?:\s+привет)?|привет(?:\s+всем)?|народ|команда)\s*[,!]\s*/i, '');
    // куски вместе с тем, чем они были разделены: продолжение склеиваем как было
    const tokens = line.split(/(\s*[,;]\s*(?:(?:и|а также|а ещё|а еще|а)\s+)?|\s+(?:и|а также)\s+|[.!?]\s+)/i);
    let first = true;
    // #5623: строка началась не с дела («и сми и дороже») — её куски к прошлому делу не клеим: выходила бессмыслица
    let loose = false;
    for (let i = 0; i < tokens.length; i += 2) {
      const sep = i ? tokens[i - 1] : '';
      const whole = tokens[i].trim().replace(LEAD, '').replace(PLEASE, '');
      if (!whole) continue;
      const act = (s: string): { text: string; self: boolean } | null => {
        const p = s.trim().replace(PLEASE, '');
        const need = NEED.test(p) ? p.replace(NEED, '') : null;
        if (need && INF.test(need)) return { text: need, self: false };
        if (isAction(p)) return { text: p, self: false };
        const me = selfPart(p);
        if (me) return { text: me.title, self: true };
        return null;
      };
      const next = (tokens[i + 2] ?? '').trim().replace(LEAD, '').replace(PLEASE, '');
      const only = nameOnly.exec(whole);
      if (only && next && (act(next) || INF.test(next))) {
        const w = whoIs(only[1], ctx.users);
        // имя, которого в команде нет: чужого исполнителя не подставляем; «Срочно, …» в начале — просто слово
        // «с Верой, Константином и отправь» — имя в другом падеже: продолжение дела, а не обращение
        const oblique = !w && !/^@/.test(only[1]) && (!!matchUserInText(only[1], ctx.users) || /(?:ом|ем|ой|у|ю)$/.test(norm(only[1])));
        if (oblique && raw.length) { const last = raw[raw.length - 1]; last.text += `${sep}${whole}`; last.quote += `${sep}${whole}`; continue; }
        if (w || i > 0 || /^@/.test(only[1])) { who = w ?? { id: null, hint: only[1].replace(/^@/, '') }; first = false; continue; }
        continue;
      }
      let a = act(whole);
      let owner = who;
      if (!a) {
        for (const re of [nameThen, nameOne]) {
          const m = re.exec(whole);
          const w = m ? whoIs(m[1], ctx.users) : null;
          const b = m && w ? act(m[2]) ?? (INF.test(m[2]) ? { text: m[2], self: false } : null) : null;
          if (b && !b.self) { a = b; who = w; owner = w; break; }
        }
      }
      if (!a && ((first && listed) || (who && i > 0 && tokens.length === 3)) && INF.test(whole)) a = { text: whole, self: false };
      if (!a) {
        // «пусть Глеб обновит прайс» — разбирает прежний путь; здесь это продолжение прошлого дела
        if (first) loose = true;
        if (raw.length && !first && !loose) { const last = raw[raw.length - 1]; last.text += `${sep || ' '}${whole}`; last.quote += `${sep || ' '}${tokens[i].trim()}`; }
        first = false;
        continue;
      }
      loose = false;
      raw.push({ text: a.text, quote: tokens[i].trim(), who: a.self ? { id: ctx.authorId, hint: null } : owner, self: a.self, due: null });
      first = false;
    }
  }

  return raw.slice(0, 10).map((r) => {
    const said = !r.self && !r.who && !/^(?:дай|отдай|передай|скинь|кинь)/i.test(r.text) ? addresseeInText(r.quote, ctx.users) : null;
    return {
      title: cleanTitle(r.self || INF.test(r.text) ? r.text : instructionTitle(r.text)),
      assigneeId: r.who?.id ?? said, assigneeHint: r.who?.hint ?? null,
      deadline: dueOf(r.quote, ctx.now) ?? headDue, quote: r.quote.replace(/[\s,;]+$/, '').slice(0, 300),
    };
  }).filter((x) => x.title.length >= 4);
}

/** Поручения строками описания: одно дело, человек и срок в каждой. */
export function planLines(items: PlanItem[], users: NamedUser[]): string {
  return `Поручения:\n${items.map((x) => {
    const name = x.assigneeId ? users.find((u) => String(u.id) === String(x.assigneeId))?.name ?? null : null;
    return `- ${x.title} — ${name ?? 'не назначен'}, ${x.deadline ? `до ${dueShort(x.deadline)}` : 'без срока'}`;
  }).join('\n')}`;
}
