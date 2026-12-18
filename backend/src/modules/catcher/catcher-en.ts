/**
 * #5259 п. 6: Ловец договорённостей для английской версии (web.qevo.app).
 *
 * Русские правила (catcher-rules) держатся на окончаниях глаголов и не видят английских
 * фраз вовсе. Здесь — те же три вида договорённости, английскими словами:
 *  - обещание от первого лица: «I'll send the report by Friday», «will do the deck tomorrow»;
 *  - просьба собеседнику: «can you send the invoice by Friday?», «please check the build today»;
 *  - поручение по имени: «John, update the pricing page tomorrow».
 * Сроки: today, tonight, EOD, tomorrow (morning/afternoon), by Friday, this/next week,
 * end of week, in N days/hours, at 3 pm / at 15:00. Срока нет — плашка спросит.
 */
import { zonedParts, zonedToUtc } from '../calendar/find-time';
import type { Due, WorkCalendar } from './catcher-dates';
import type { Agreement, DetectContext } from './catcher-rules';
import { peopleNamed } from './catcher-names';

const DAY = 86_400_000;
const WD: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

function shift(y: number, m: number, d: number, n: number) {
  const t = new Date(Date.UTC(y, m - 1, d) + n * DAY);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), wd: t.getUTCDay() };
}
const hm = (s: string | undefined, fb: [number, number]): [number, number] => {
  const m = /^(\d{1,2}):(\d{2})/.exec(s ?? '');
  return m ? [+m[1], +m[2]] : fb;
};

/** Английский текст: латиница есть, кириллицы нет. */
export const isEnglish = (text: string): boolean => /[a-z]{2}/i.test(text) && !/[а-яё]/i.test(text);

/** Срок из английской фразы. */
export function parseDueEn(raw: string, now: Date, tz: string, cal: WorkCalendar = {}): Due | null {
  const t = ` ${raw.toLowerCase().replace(/[!?.,;()"]/g, ' ').replace(/\s+/g, ' ')} `;
  const p = zonedParts(now.getTime(), tz);
  const [endH, endM] = hm(cal.workEnd, [18, 0]);
  const today = { y: p.y, m: p.m, d: p.d, wd: new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay() };
  const nowMin = p.hh * 60 + p.mm;
  const at = (day: { y: number; m: number; d: number }, h = endH, mi = endM) => new Date(zonedToUtc(day.y, day.m, day.d, h, mi, tz));

  // время: «at 3 pm», «by 15:00», «before 10am»
  // #5341 п. 3: и сразу после дня — «tomorrow 10 am», «today 3pm»
  const c = /\s(?:at|by|before|until|tomorrow|today|tonight)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?(?=\s)/.exec(t);
  let clock: [number, number] | null = null;
  if (c && (c[2] || c[3])) {
    let h = +c[1];
    if (c[3] === 'pm' && h < 12) h += 12;
    if (c[3] === 'am' && h === 12) h = 0;
    if (h <= 23) clock = [h, c[2] ? +c[2] : 0];
  }
  const withTime = (day: { y: number; m: number; d: number }, phrase: string, def?: [number, number], uncertain = false): Due => {
    const [h, mi] = clock ?? def ?? [endH, endM];
    return { at: at(day, h, mi), phrase, uncertain };
  };

  let m: RegExpExecArray | null;
  if ((m = /\sin\s+(an?|\d{1,2})\s+(hour|hours|day|days|week|weeks)(?=\s)/.exec(t))) {
    const n = /^an?$/.test(m[1]) ? 1 : +m[1];
    if (m[2].startsWith('hour')) return { at: new Date(now.getTime() + n * 3_600_000), phrase: m[0].trim(), uncertain: false };
    const days = m[2].startsWith('week') ? n * 7 : n;
    return withTime(shift(p.y, p.m, p.d, days), m[0].trim());
  }
  if ((m = /\s(?:by\s+|before\s+|until\s+)?(tomorrow)(?:\s+(morning|afternoon|evening|night))?(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?(?=\s)/.exec(t))) {
    const part = m[2];
    const def: [number, number] | undefined = part === 'morning' ? [10, 0] : part === 'afternoon' ? [15, 0] : part === 'evening' || part === 'night' ? [19, 0] : undefined;
    return withTime(shift(p.y, p.m, p.d, 1), m[0].trim(), def);
  }
  if ((m = /\s(?:by\s+|before\s+|until\s+)?(today|tonight|eod|end of (?:the )?day|this (?:morning|afternoon|evening))(?:\s+(?:at\s+)?\d{1,2}(?::\d{2})?\s*(?:am|pm)?)?(?=\s)/.exec(t))) {
    const def: [number, number] | undefined = /morning/.test(m[1]) ? [12, 0] : /afternoon/.test(m[1]) ? [17, 0] : /tonight|evening/.test(m[1]) ? [20, 0] : undefined;
    return withTime(today, m[0].trim(), def);
  }
  if ((m = /\s(?:by\s+|before\s+)?(?:the\s+)?(end of (?:the )?week|eow)(?=\s)/.exec(t))) {
    const add = (5 - today.wd + 7) % 7;
    return withTime(shift(p.y, p.m, p.d, add), m[0].trim());
  }
  if ((m = /\s(next week)(?=\s)/.exec(t))) {
    const add = ((5 - today.wd + 7) % 7) + 7;
    return withTime(shift(p.y, p.m, p.d, add), m[0].trim(), undefined, true);
  }
  if ((m = /\s(?:by|on|this|until|before)?\s*(next\s+)?(monday|tuesday|wednesday|thursday|friday|saturday|sunday)(?=\s)/.exec(t))) {
    let add = (WD[m[2]] - today.wd + 7) % 7;
    if (add === 0 && nowMin >= endH * 60 + endM) add = 7;
    if (m[1]) add += add === 0 ? 7 : 7;
    return withTime(shift(p.y, p.m, p.d, add), m[0].trim());
  }
  if (clock) {
    const day = clock[0] * 60 + clock[1] > nowMin ? today : shift(p.y, p.m, p.d, 1);
    return withTime(day, c![0].trim());
  }
  return null;
}

const PAST = /\b(?:i (?:did|sent|fixed|finished|shipped|updated|checked|wrote|made)|already (?:done|sent|fixed)|done|sent it|it's done)\b/;
const UNSURE = /\b(?:maybe|might|perhaps|probably|if i (?:have|get) time|i'll try|try to|not sure|hopefully|someday|at some point)\b/;
const JOKE = /^(?:lol|haha+|ok|okay|sure|thanks|thank you|thx|yes|no|yep|nope|got it|cool|nice)$/;
const QUESTION_ONLY = /^(?:who|what|why|when|where|how|which|is|are|does|did|was|were)\b/;
// обещание: «I'll send…», «I will prepare…», «I'm going to fix…», «will do it tomorrow»
const SELF = /^(?:ok(?:ay)?|sure|yes|alright)?\s*(?:i'll|i will|i'm going to|i am going to|i can|let me|will)\s+(?!be\b|have\b|try\b)([a-z]+)\b\s*(.*)$/;
// просьба: «can you send…?», «could you…», «please check…», «John, update…»
const ASK = /^(?:(?:hey|hi)\s+)?(?:[a-z@][\w.-]*,?\s+)?(?:can|could|would|will) you(?: please)?\s+([a-z]+)\b\s*(.*)$/;
const PLEASE = /^(?:(?:hey|hi)\s+)?(?:[a-z@][\w.-]*,?\s+)?please\s+([a-z]+)\b\s*(.*)$/;
const IMPERATIVE_VERBS = new Set(['send', 'prepare', 'check', 'update', 'fix', 'write', 'call', 'review', 'finish', 'share', 'draft', 'upload', 'book', 'schedule', 'deploy', 'test', 'publish', 'add', 'make', 'create', 'set', 'email', 'ping', 'follow']);

/** Название задачи: глагол и объект без срока и вежливости, с большой буквы, до 60 знаков. */
function titleEn(verb: string, rest: string, due: Due | null): string {
  let obj = ` ${rest} `;
  if (due) obj = obj.replace(` ${due.phrase} `, ' ');
  obj = obj.replace(/\s(?:by|before|until|on|at)\s*$/g, ' ')
    .replace(/\s(?:please|for me|asap|thanks|thank you|ok|okay|pls)(?=\s)/g, ' ')
    .replace(/[?!.]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (verb === 'do' && /^(?:it|this|that)$/.test(obj)) obj = '';
  const s = `${verb} ${obj}`.trim();
  return (s.charAt(0).toUpperCase() + s.slice(1)).slice(0, 60);
}

/** Английские договорённости в сообщении — те же правила отбора, что у русских. */
export function detectAgreementsEn(text: string, ctx: DetectContext): Agreement[] {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 350) return [];
  const out: Agreement[] = [];
  for (const sentRaw of raw.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean).slice(0, 8)) {
    if (sentRaw.length > 220) continue;
    const plain = sentRaw.toLowerCase().replace(/https?:\/\/\S+/g, ' ').replace(/[’]/g, "'").replace(/\s+/g, ' ').trim();
    const bare = plain.replace(/[^a-z' ]/g, '').trim();
    if (!bare || JOKE.test(bare) || bare.split(' ').length < 2) continue;
    if (PAST.test(plain) || UNSURE.test(plain)) continue;
    const words = plain.replace(/[?!.,]/g, ' ');
    let verb = ''; let rest = ''; let self = false;
    let m: RegExpExecArray | null;
    if ((m = SELF.exec(words))) { verb = m[1]; rest = m[2]; self = true; }
    else if ((m = ASK.exec(words)) || (m = PLEASE.exec(words))) { verb = m[1]; rest = m[2]; }
    else {
      // «John, update the pricing page tomorrow» — повелительное после имени
      const im = /^(?:@?[a-z][\w.-]*,?\s+)?([a-z]+)\b\s*(.*)$/.exec(words);
      if (im && IMPERATIVE_VERBS.has(im[1]) && peopleNamed(sentRaw, ctx.members.filter((p) => p.id !== String(ctx.authorId))).length) { verb = im[1]; rest = im[2]; }
    }
    if (!verb) continue;
    if (!self && QUESTION_ONLY.test(bare) && !/\b(?:can|could|would|will) you\b/.test(bare)) continue;
    const due = parseDueEn(plain, ctx.now, ctx.tz, ctx.cal);
    const others = ctx.members.filter((p) => p.id !== String(ctx.authorId));
    let assigneeId: string | null = null;
    let candidates: string[] = [];
    let uncertain = !!due?.uncertain;
    if (self) assigneeId = String(ctx.authorId);
    else {
      const named = peopleNamed(sentRaw, others);
      if (named.length === 1) assigneeId = named[0].id;
      else if (named.length > 1) { candidates = named.slice(0, 4).map((p) => p.id); uncertain = true; }
      else if (ctx.dm && others.length === 1) assigneeId = others[0].id;
    }
    if (!assigneeId && !due && !candidates.length) continue;
    // «I'll do it» без срока — ответ, а не новая договорённость
    if (self && !due && rest.split(' ').filter(Boolean).length <= 1) continue;
    if (ctx.strict && (!(assigneeId || candidates.length) || !due || uncertain)) continue;
    out.push({ title: titleEn(verb, rest, due), assigneeId, candidates, self, due, uncertain, quote: sentRaw.slice(0, 500) });
    if (out.length >= 3) break;
  }
  return out;
}

/** «Ok, will do», «on it», «got it», «sure» — ответ исполнителя. */
export function isAckEn(text: string): boolean {
  const t = text.toLowerCase().replace(/[^a-z+' ]/g, ' ').replace(/\s+/g, ' ').trim();
  const W = "(?:ok|okay|sure|yes|yep|got it|will do|on it|on it now|i'm on it|consider it done|deal|sounds good|thanks|\\+)";
  return t.length <= 40 && new RegExp(`^${W}(?:\\s+${W})*$`).test(t);
}
