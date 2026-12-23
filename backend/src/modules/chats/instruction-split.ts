import { pickDeadline } from '../nl/task-draft';

/**
 * #5399: несколько поручений в одном сообщении — правилами, без модели.
 *
 * «Сергей, обнови баннер на главной, поправь прайс в тарифах и напиши трём партнёрам про акцию» —
 * три поручения: части через запятую, «;», «и», «а также», и КАЖДАЯ начинается с глагола в
 * повелительном наклонении (обнови, поправь, напиши, сделайте). Так «купи хлеб, молоко и сыр»
 * остаётся одним поручением: «молоко» и «сыр» — не глаголы.
 */
const IMPERATIVE = /^(?:пожалуйста\s+)?(?:не\s+)?([а-яё]{3,}(?:и|ь|й|йте|ите|ьте)(?:ся|сь)?)(?=\s|$)/i;
/** Слова на -и/-ь/-й, которые глаголами не бывают — частые ложные срабатывания. */
const NOT_VERB = /^(?:или|тоже|также|потом|затем|завтра|сегодня|вчера|если|чтобы|очень|всей|своей|моей|твоей|нашей|вашей|этой|той|какой|такой|другой|любой|новой|старой|главной|первой|второй|третьей|последней|ровно|сразу|ещё|еще|кстати|данной|общей)$/i;
const ADDRESS = /^[А-ЯЁ][а-яё]+(?:\s+[А-ЯЁ][а-яё]+)?\s*,\s*/;

/**
 * #5420: вступление перед поручениями — «Проверка #5399:», «Коллеги, на сегодня:», «По сайту:», «Всем:» —
 * не мешает их найти и не попадает в название. Срезаем короткий кусок до первого двоеточия (до 60 знаков,
 * без глагола-поручения в нём), затем обращение по имени («Глеб, …»).
 */
export function stripIntro(text: string): string {
  let t = String(text ?? '').replace(/\s+/g, ' ').trim();
  const m = /^([^:]{1,60}):\s+(.+)$/.exec(t);
  if (m && !isImperativeStart(m[1]) && !/https?$/i.test(m[1])) t = m[2];
  // «Коллеги, …», «Всем привет, …», «Ребята, …» — обращение ко всем
  t = t.replace(/^(?:коллеги|ребята|друзья|всем(?:\s+привет)?|привет(?:\s+всем)?|народ|команда)\s*[,!]\s*/i, '');
  return t.replace(ADDRESS, '');
}

export function isImperativeStart(part: string): boolean {
  const m = IMPERATIVE.exec(part.trim());
  return !!m && !NOT_VERB.test(m[1]);
}

export function splitInstructions(text: string): string[] {
  const clean = String(text ?? '').replace(/\s+/g, ' ').trim();
  if (!clean || clean.length > 600) return [];
  const body = stripIntro(clean);
  const chunks = body.split(/\s*(?:[,;]\s*(?:и|а также|а ещё|а еще)?\s*|\s+и\s+|\s+а также\s+|\.\s+)\s*/i).map((x) => x.trim()).filter(Boolean);
  // склеиваем обратно куски, которые не начинаются с глагола: это продолжение предыдущего поручения
  const parts: string[] = [];
  for (const c of chunks) {
    if (parts.length && !isImperativeStart(c)) parts[parts.length - 1] += `, ${c}`;
    else parts.push(c);
  }
  if (parts.length < 2 || !isImperativeStart(parts[0])) return [];
  return parts.map((p) => p.replace(/[.!?]+$/, '').trim()).filter((p) => p.length >= 4).slice(0, 6);
}

/**
 * #5491: у каждого поручения — свой срок, и только тот, что назван в нём самом. «Обнови цены до
 * пятницы, поправь футер и позвони завтра» → пятница, без срока, завтра. Модель сроки теряла или
 * ставила один на всех, поэтому дату из слов считает правило.
 */
export function partDeadlines(parts: string[], now: Date): (string | null)[] {
  return parts.map((p) => pickDeadline(p, now));
}

const stems = (s: string) => new Set((s.toLowerCase().replace(/ё/g, 'е').match(/[\p{L}\p{N}]{4,}/gu) ?? []).map((w) => w.slice(0, 5)));

/** Какой части сообщения соответствует задача, названная моделью: по общим словам, при равном числе — по порядку. */
export function matchPart(title: string, index: number, parts: string[], sameCount: boolean): number {
  const t = stems(title);
  const score = parts.map((p) => [...stems(instructionTitle(p))].filter((w) => t.has(w)).length);
  const best = Math.max(0, ...score);
  if (sameCount && score[index] === best) return index;
  return best > 0 && score.filter((x) => x === best).length === 1 ? score.indexOf(best) : sameCount ? index : -1;
}

/** «2026-12-25» → «25.12» — срок поручения строкой. */
export const shortDay = (iso: string) => iso.slice(0, 10).split('-').reverse().slice(0, 2).join('.');

/** Частые глаголы, у которых правило ниже ошибается. */
const IRREGULAR: Record<string, string> = {
  пришли: 'прислать', пошли: 'послать', вышли: 'выслать', найди: 'найти', зайди: 'зайти', приди: 'прийти', сходи: 'сходить',
  возьми: 'взять', дай: 'дать', отдай: 'отдать', создай: 'создать', передай: 'передать', посмотри: 'посмотреть', глянь: 'глянуть',
  проверь: 'проверить', напомни: 'напомнить', позвони: 'позвонить', звони: 'звонить', пиши: 'писать', жди: 'ждать', подожди: 'подождать',
  скинь: 'скинуть', кинь: 'кинуть', верни: 'вернуть', начни: 'начать', сними: 'снять', прими: 'принять', займись: 'заняться',
};
/** «обнови» → «обновить», «напиши» → «написать», «сделайте» → «сделать»: задача называется действием. */
export function toInfinitive(word: string): string {
  const w = word.toLowerCase();
  const base = w.endsWith('йте') || w.endsWith('ите') || w.endsWith('ьте') ? w.slice(0, -2) : w;
  const refl = /(?:ся|сь)$/.test(base) ? 'ся' : '';
  const core = refl ? base.slice(0, -2) : base;
  if (IRREGULAR[core]) return IRREGULAR[core] + (refl && !IRREGULAR[core].endsWith('ся') ? 'ся' : '');
  let inf: string;
  if (/уй$/.test(core)) inf = core.replace(/уй$/, 'овать');
  else if (/[ая]й$/.test(core)) inf = core.replace(/й$/, 'ть');
  else if (/ей$/.test(core)) inf = core.replace(/й$/, 'ть');
  else if (/ши$/.test(core)) inf = core.replace(/ши$/, 'сать');
  else if (/жи$/.test(core)) inf = core.replace(/жи$/, 'зать');
  else if (/ь$/.test(core)) inf = core.replace(/ь$/, 'ить');
  else if (/и$/.test(core)) inf = core.replace(/и$/, 'ить');
  else return word;
  return inf + refl;
}

/** Название поручения: глагол — в начальную форму, с заглавной, без точки в конце. */
export function instructionTitle(part: string): string {
  const t = part.replace(/^пожалуйста\s+/i, '').replace(/[.!?]+$/, '').trim();
  if (!t) return '';
  const [first, ...rest] = t.split(' ');
  const head = isImperativeStart(first) ? toInfinitive(first) : first;
  const out = [head, ...rest].join(' ');
  return out.charAt(0).toUpperCase() + out.slice(1);
}

const WD = '(?:понедельник|вторник|сред[ау]|четверг|пятниц[уы]|суббот[уы]|воскресень[ея])';
/**
 * #5422 п. 4: слова срока — в срок, а не в название: «Позвонить клиенту завтра» → «Позвонить клиенту».
 * Убираем «сегодня/завтра/послезавтра», «до пятницы», «к понедельнику», «в 15:00», «до конца дня/недели»,
 * «на этой/следующей неделе», «через 2 дня». Остальной текст не трогаем.
 */
export function dropDueWords(title: string): string {
  const t = String(title ?? '')
    .replace(new RegExp(`(^|\\s)(?:до|к|ко|в|во|на|в течение)\\s+(?:${WD}|конц[ауе]\\s+(?:дня|недели|месяца)|этой\\s+неделе|следующей\\s+неделе|обеда|вечера|утра)(?=[\\s,.!?;:]|$)`, 'giu'), ' ')
    .replace(/(^|\s)(?:сегодня|завтра|послезавтра|сейчас|срочно)(?:\s+(?:утром|днём|днем|вечером|после обеда))?(?=[\s,.!?;:]|$)/giu, ' ')
    .replace(/(^|\s)(?:к|до|в|на)\s+\d{1,2}(?:[:.-]\d{2}(?:\s*(?:утра|вечера|дня))?|\s*(?:ч|час|часа|часам|часов|утра|вечера|дня)|(?=\s*(?:[,!?;]|\.(?!\d)|$)))(?=[\s,.!?;:]|$)/giu, ' ')
    .replace(/(^|\s)через\s+(?:\d+|пару|час|полчаса|неделю|день)\s*(?:дн\S*|недел\S*|час\S*|мин\S*)?(?=[\s,.!?;:]|$)/giu, ' ')
    .replace(/\s+([,.!?;:])/g, '$1').replace(/\s{2,}/g, ' ').replace(/[\s,;:–—-]+$/u, '').trim();
  return t || String(title ?? '').trim();
}
