/**
 * #5505: «что писали в чате X вчера», «на что жаловался Константин во вторник», «кто предложил …»,
 * «#5118 п. 7: какое сочетание клавиш …» — разбор слов, дней и текста документов. Чистые функции.
 */
import { zonedParts, zonedToUtc } from '../../calendar/find-time';
import { norm, stem } from './nav-rules';
import { parsePeriod, Period } from './work-report';

const STOP = new Set(('и в во на о об по про за из с со у к от до не ни а но что кто как где когда какой какая какое какие чем это этот эта эти тот был была были быть есть '
  + 'ли бы же мне меня мы вы он она они его ее их чат чате чата сообщение сообщения сообщении написал написала писал писала писали сказал сказала говорил говорила '
  + 'предложил предложила предложили предлагал предлагала попросил попросила просил просила спросил спросила спрашивал спрашивала жаловался жаловалась пожаловался пожаловалась '
  + 'сообщил сообщила упомянул упоминал сегодня вчера позавчера неделю неделе пожалуйста найди покажи ссылку').split(' '));

/** Значимые слова вопроса — основами: «вынести «Копировать ссылку» в основное меню» → копирова, ссылк, основн, меню… */
export function queryStems(q: string): string[] {
  // фраза в кавычках — точные слова человека, служебными их не считаем
  const quoted = [...String(q ?? '').matchAll(/[«"“]([^»"”]{2,80})[»"”]/g)].flatMap((m) => norm(m[1]).split(' '));
  const words = norm(q).replace(/[^a-zа-я0-9+ -]/g, ' ').split(' ').filter((w) => w.length >= 3 && !STOP.has(w));
  return [...new Set([...quoted.filter((w) => w.length >= 3), ...words].map((w) => stem(w).slice(0, 8)))];
}

/** Сколько разных слов вопроса есть в тексте. */
export function stemHits(text: string, stems: string[]): number {
  const t = ` ${norm(text)}`;
  return stems.filter((s) => t.includes(` ${s}`)).length;
}

/** Чат по названию в любой форме: «чат «Разработка QEVO»» находит «Разработке QEVO Team». Несколько одинаково похожих — все. */
export function pickChats<T extends { title: string | null }>(chats: T[], name: string): T[] {
  const want = norm(name).split(' ').filter((w) => w && !/^(чат\S*|групп\S*|команд[аы])$/.test(w)).map((w) => stem(w).slice(0, 8));
  if (!want.length) return [];
  const exact = chats.filter((c) => norm(c.title ?? '') === norm(name));
  if (exact.length) return exact;
  const scored = chats.map((c) => {
    const words = norm(c.title ?? '').split(' ').filter(Boolean);
    const hit = want.filter((w) => words.some((x) => x.startsWith(w) || (w.length >= 5 && stem(x).length >= 5 && w.startsWith(stem(x).slice(0, 8))))).length;
    return { c, share: hit / want.length, extra: words.length - hit };
  }).filter((x) => x.share >= (want.length > 2 ? 0.66 : 1));
  const best = Math.max(0, ...scored.map((x) => x.share));
  const top = scored.filter((x) => x.share === best).sort((a, b) => a.extra - b.extra);
  return top.filter((x) => x.extra === top[0].extra).map((x) => x.c);
}

const WEEKDAYS = ['воскресень', 'понедельник', 'вторник', 'сред', 'четверг', 'пятниц', 'суббот'];
const MONTHS = ['январ', 'феврал', 'март', 'апрел', 'мая', 'июн', 'июл', 'август', 'сентябр', 'октябр', 'ноябр', 'декабр'];
const pad = (n: number) => String(n).padStart(2, '0');

/**
 * Дни разговора: «сегодня», «вчера», «позавчера», «во вторник» (последний прошедший или сегодня),
 * «22 декабря», «22.12», остальное — как в отчётах. Ничего не сказано — null.
 */
export function chatPeriod(text: string, now: Date, tz: string): Period | null {
  const t = ` ${String(text ?? '').toLowerCase().replace(/ё/g, 'е').replace(/[?!,]/g, ' ')} `;
  if (!t.trim()) return null;
  const p = zonedParts(now.getTime(), tz);
  const day = (back: number, word?: string): Period => {
    const at = (n: number) => { const d = new Date(Date.UTC(p.y, p.m - 1, p.d) + n * 86_400_000); return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() }; };
    const a = at(-back); const b = at(-back + 1);
    return { from: new Date(zonedToUtc(a.y, a.m, a.d, 0, 0, tz)), to: new Date(zonedToUtc(b.y, b.m, b.d, 0, 0, tz)), label: `${word ? `${word}, ` : ''}${pad(a.d)}.${pad(a.m)}` };
  };
  if (/\sпозавчера\s/.test(t)) return day(2, 'позавчера');
  if (/\s(со )?вчера\S*\s/.test(t)) return day(1, 'вчера');
  if (/\sсегодня\S*\s/.test(t)) return day(0, 'сегодня');
  const wd = WEEKDAYS.findIndex((w) => new RegExp(`\\s(?:в|во|за)?\\s*(?:прошл\\S+ |эт\\S+ )?${w}[а-я]{0,3}\\s`).test(t));
  if (wd >= 0 && !/\s(?:с|по|до|от)\s+(?:понед|вторн|сред|четв|пятн|субб|воскр)/.test(t)) {
    const today = new Date(Date.UTC(p.y, p.m - 1, p.d)).getUTCDay();
    return day((today - wd + 7) % 7, ['воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'][wd]);
  }
  const one = /\s(\d{1,2})(?:\.|\s+)(\d{1,2}|[а-я]{3,})(?:\s|\.|$)/.exec(t);
  if (one && !/\d\s*[-–—]\s*\d/.test(t) && !/\sпо\s+\d/.test(t)) {
    const mm = /^\d/.test(one[2]) ? +one[2] : MONTHS.findIndex((x) => one[2].startsWith(x)) + 1;
    const dd = +one[1];
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      const y = mm > p.m || (mm === p.m && dd > p.d) ? p.y - 1 : p.y;
      return day(Math.round((Date.UTC(p.y, p.m - 1, p.d) - Date.UTC(y, mm - 1, dd)) / 86_400_000));
    }
  }
  if (/недел|месяц|дн(?:ей|я)|январ|феврал|март|апрел|июн|июл|август|сентябр|октябр|ноябр|декабр|\d\s*[-–—]\s*\d|\sпо\s+\d/.test(t)) return parsePeriod(t, now, tz);
  return null;
}

export interface SpecDoc { name: string; text: string }

/**
 * Куски документов по вопросу о пункте ТЗ. Файлов у задачи бывает десяток, и «п. 7» есть в каждом:
 * берём части, где больше слов вопроса, а раздел с нужным номером поднимаем выше.
 */
export function specParts(docs: SpecDoc[], question: string, item: string | null, max = 14_000): { name: string; text: string; score: number }[] {
  const stems = queryStems(question.replace(/#?\d{2,}|п(?:ункт\S*)?\.?\s*\d+(?:\.\d+)*/gi, ' '));
  const out: { name: string; text: string; score: number; i: number }[] = [];
  let i = 0;
  // номер пункта в начале строки: «7. …», «п. 7», «Пункт 7», «## 7) …»
  const HEAD = /^\s*(?:#{1,6}\s*)?\**(?:п(?:ункт|\.)?\s*)?(\d{1,2}(?:\.\d{1,2})*)[.)\s:—–-]+\S/i;
  for (const d of docs) {
    let inItem = false; let buf: string[] = []; let len = 0; let mark = false;
    const flush = () => {
      const text = buf.join('\n').trim();
      if (text) out.push({ name: d.name, text, score: stemHits(text, stems) * 2 + (mark ? 3 : 0), i: i++ });
      buf = []; len = 0; mark = inItem;
    };
    for (const line of d.text.split(/\r?\n/)) {
      const h = item ? HEAD.exec(line) : null;
      if (h) {
        const same = h[1] === item || h[1].startsWith(`${item}.`);
        if (same !== inItem) { flush(); inItem = same; mark = same; }
      }
      for (const piece of line.match(/[\s\S]{1,1200}/g) ?? ['']) {
        if (len + piece.length > 1400) flush();
        buf.push(piece); len += piece.length + 1;
      }
    }
    flush();
  }
  const best = [...out].sort((a, b) => b.score - a.score || a.i - b.i);
  const keep: typeof out = []; let used = 0;
  for (const x of best) {
    if (!x.score || used + x.text.length > max) continue;
    keep.push(x); used += x.text.length;
  }
  return keep.sort((a, b) => b.score - a.score || a.i - b.i).map(({ name, text, score }) => ({ name, text, score }));
}
