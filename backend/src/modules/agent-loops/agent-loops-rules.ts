/**
 * #5176: правила фонового помощника без базы и модели.
 *
 * Детектор (промпт agent.loops) решает, есть ли незакрытое дело и кому написать. Но
 * то, что нельзя доверить модели, живёт здесь и проверяется тестом: дешёвый фильтр до
 * вызова модели, схема её ответа, принудительное «Да» для кнопок, задевающих других,
 * частота (одно сообщение + одно напоминание, не больше N в день), тихие часы и
 * выходные, время в двух поясах.
 */

import { maskPII } from '../ai/pii';

export const LOOP_ACTIONS = ['send', 'remind', 'close', 'ask_owner', 'none'] as const;
export type LoopAction = typeof LOOP_ACTIONS[number];

export const LOOP_TYPES = [
  'обещание', 'решение_без_задачи', 'срок_событие', 'вопрос_без_ответа', 'блокер',
  'сдано_ждёт_приёмки', 'повтор', 'противоречие', 'поиск', 'непонятно_в_QEVO',
] as const;
export type LoopType = typeof LOOP_TYPES[number];

export const BUTTON_TOOLS = [
  'create_task', 'create_event', 'create_reminder', 'send_message', 'open_link',
  'accept_task', 'return_task', 'call_engineer', 'none',
] as const;
export type ButtonTool = typeof BUTTON_TOOLS[number];

export const EVENT_TYPES = ['сообщение', 'комментарий', 'итог встречи', 'изменение задачи'] as const;
export type EventType = typeof EVENT_TYPES[number];

/** Режим запуска (ТЗ п. 23): тень → одному человеку → команде пространства → всем. */
export const LOOP_MODES = ['off', 'shadow', 'single', 'team', 'all'] as const;
export type LoopMode = typeof LOOP_MODES[number];

export const DEFAULT_DAILY_LIMIT = 5;
export const MAX_BUTTONS = 3;
export const REMIND_MIN_DEFAULT = 20;

export interface DetectorButton {
  label: string;
  tool: ButtonTool;
  params: Record<string, unknown>;
  needs_confirm: boolean;
}
export interface DetectorSource {
  type: string; id: string; author: string; date: string; quote: string;
}
export interface DetectorOutput {
  action: LoopAction;
  loop: LoopType | null;
  loop_id: string;
  confidence: number;
  why_silent: string | null;
  recipients: { name: string; why: string }[];
  where: string;
  text: string;
  source: DetectorSource | null;
  buttons: DetectorButton[];
  remind_after_min: number | null;
  delay_until: string | null;
}

const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
//  в JS не видит кириллицу — границы слов через просмотр назад/вперёд
const L = '[a-zA-Zа-яёА-ЯЁ]';
const word = (body: string, flags = 'i') => new RegExp(`(?<!${L})(?:${body})(?!${L})`, flags);

// ───────────── дешёвый фильтр до модели (ТЗ п. 8) ─────────────

const TIME_RE = word('\d{1,2}[:.]\d{2}|\d{1,2}\.\d{1,2}(?:\.\d{2,4})?|завтра|сегодня|послезавтра|вечером|утром|понедельник|вторник|сред[ау]|четверг|пятниц[ау]|суббот[ау]|воскресень[ея]|пн|вт|ср|чт|пт|сб|вс|[вкд]о?\s+\d{1,2}');
const EMOJI_ONLY_RE = /^[\s\p{Extended_Pictographic}\p{Emoji_Presentation}\u200d\ufe0f\u20e3\d+!.…]+$/u;
const STICKER_RE = /^\s*\[(стикер|sticker|реакция|reaction|gif)\b/i;

/**
 * Что не стоит вызова модели: стикеры, реакции, короткие реплики без вопроса и без
 * времени. Фильтр отсекает только очевидный мусор; сомневается — зовёт модель.
 */
export function prefilter(text: string, type: EventType): { skip: boolean; reason?: string } {
  // #5618: правка одного описания ни разу не дала человеку сообщения — модель не зовём
  if (type === 'изменение задачи' && String(text ?? '').trim() === 'описание изменено') return { skip: true, reason: 'изменилось только описание' };
  // #5697: правка названия — тоже
  if (type === 'изменение задачи' && /^(?:описание изменено; )?название → «.*»$/su.test(String(text ?? '').trim())) return { skip: true, reason: 'изменилось только название' };
  if (type === 'итог встречи' || type === 'изменение задачи') return { skip: false };
  const t = String(text ?? '').trim();
  if (!t) return { skip: true, reason: 'пусто' };
  if (STICKER_RE.test(t)) return { skip: true, reason: 'стикер или реакция' };
  if (EMOJI_ONLY_RE.test(t)) return { skip: true, reason: 'только эмодзи' };
  const words = t.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
  if (words.length < 3 && !t.includes('?') && !TIME_RE.test(t)) return { skip: true, reason: 'короткое без вопроса и времени' };
  return { skip: false };
}

/**
 * #5618: таймер каждое утро поднимает те же просроченные и ждущие приёмки задачи, и модель
 * отвечает то же самое — пятая часть расхода. Если об этой задаче по этому поводу уже сказано
 * (или человек закрыл тему) и в событии ничего не изменилось (срок, исполнитель, время сдачи —
 * всё это в его тексте), модель не зовём.
 *
 * #5703: «три дня, потом спросим снова» поднимало все старые задачи разом (29.12 — 45 повторов
 * из 68 обращений). Теперь об одной просрочке или одной сдаче говорим один раз; новая — это
 * новый срок, исполнитель или новая сдача, правка названия новостью не считается.
 */
export const SAID_DAYS = 60;
/** Промолчал или ответ не прошёл проверку: спросим ещё раз на другой день, дальше — только если в задаче что-то случилось. */
export const SILENT_TRIES = 2;
export interface SaidRun { text: string | null; delivered: string; reason: string | null; at?: Date }
/** Событие без названия задачи: в названии бывают свои «ёлочки», поэтому от первой до последней. */
const stateOf = (text: string | null): string => String(text ?? '').replace(/«.*»/su, '«»');
/** Последний прогон о том же состоянии, если модель молчала уже SILENT_TRIES раз; иначе null. */
export function silentSince(runs: SaidRun[], text: string): Date | null {
  const same = runs.filter((r) => stateOf(r.text) === stateOf(text) && r.reason !== 'no_ai' && r.at);
  return same.length < SILENT_TRIES ? null : new Date(Math.max(...same.map((r) => new Date(r.at!).getTime())));
}
/** «overdue:5174:2026-12-25» → «overdue:5174:»; у других событий повторов по дням не бывает. */
export function dailyRef(ref: string): string | null {
  return /^(?:overdue|review):\d+:/.exec(ref)?.[0] ?? null;
}
export function alreadySaid(runs: SaidRun[], text: string, mode: string): boolean {
  return runs.some((r) => stateOf(r.text) === stateOf(text) && (
    ['sent', 'queued', 'digest'].includes(r.delivered) || r.reason === 'duplicate_loop' || r.reason === 'loop_closed'
    // «тень» человек не видел: засчитываем, только пока помощник и сейчас в тени
    || (r.delivered === 'shadow' && mode === 'shadow')));
}

/** Склейка (ТЗ п. 9): реплики одного автора в одном месте с паузой меньше 60 с — одно событие. */
export const COALESCE_MS = 60_000;

/**
 * #5697: события одной задачи разбираем вместе — через 10 минут после последнего, но не позже
 * 30 минут после первого. Очередь проверяется раз в минуту, поэтому порог первого — 28 минут.
 */
export const TASK_QUIET_MIN = 10;
export const TASK_MAX_MIN = 28;

/** Человек пишет, что не может работать дальше, — такое событие не ждёт. */
const BLOCKER_RE = word('препятств[а-яё]*|блокер[а-яё]*|заблокирован[а-яё]*|застрял[аи]?|застопорил[а-яё]*|нечем продолжать|не могу (?:продолж|сделать|войти|зайти|попасть|начать|закончить|открыть|приступить)[а-яё]*|(?:нет|не дали|жду|нужен) доступ[а-яё]*|не пускает|не получается (?:войти|зайти|продолжить|сделать)|(?:работа|задача|вс[её]) (?:стоит|встал[аои]?)');
export const isBlockerText = (text: string): boolean => BLOCKER_RE.test(String(text ?? ''));

export interface QueuedPart { type: EventType; text: string; author: string | null; time: string; waiting: boolean }
/** Несколько событий — одним текстом для модели: каждое со своим видом, автором и временем. */
export function mergedText(parts: QueuedPart[]): string {
  if (parts.length === 1) return parts[0].text;
  return `Несколько событий подряд по одной задаче:\n${parts.map((p, i) =>
    `${i + 1}) [${[p.type, p.author, p.time, p.waiting ? 'свежий вопрос, ответа ждём час, о нём пока не писать' : null].filter(Boolean).join(' · ')}] ${p.text.slice(0, 2000)}`).join('\n')}`;
}

/**
 * #5697: просить ли поставщика хранить инструкцию час. Час продлевается каждым обращением, поэтому
 * просим только в первый раз: запись на час вдвое дороже и касается всего запроса, а не одной инструкции.
 */
export function needsHourCache(last: { at: Date; cached: number | null; hour: number | null } | null, now = Date.now()): boolean {
  if (!last || now - new Date(last.at).getTime() > 55 * 60_000) return true;
  return !last.cached && !last.hour;
}

const cut = (s: unknown, n: number) => { const t = String(s ?? ''); return t.length > n ? `${t.slice(0, n)}…` : t; };
interface SlimTask { id?: string; assignee?: string | null; creator?: string | null; reviewer?: string | null }
interface SlimMsg { to: string; text: string; reaction: string | null; loop: string | null }
interface SlimLoop { loop_id: string; loop: string | null; messages: number; status: string }
/**
 * #5697: из запроса убрана чужая история — сообщения не об этой задаче и не её людям.
 * Событие стоит первым, задача и комментарии — целиком: на настоящих событиях 29.12.2026
 * с другим порядком и урезанными текстами модель чаще решала иначе.
 */
export function slimInput(input: Record<string, unknown>, onTask: boolean): Record<string, unknown> {
  const { tasks } = (input.context ?? {}) as { tasks?: SlimTask[] };
  const history = (input.history ?? {}) as { bot_messages?: SlimMsg[]; open_loops?: SlimLoop[] };
  let msgs = history.bot_messages ?? [];
  const t = onTask ? tasks?.[0] : undefined;
  if (t) {
    const own = new RegExp(`(?<!\\d)${t.id}(?!\\d)`);
    const about = (m: SlimMsg) => own.test(m.loop ?? '') || own.test(m.text);
    const who = new Set([t.assignee, t.creator, t.reviewer, (input.event as { author?: string } | undefined)?.author].filter(Boolean));
    msgs = [...msgs.filter(about), ...msgs.filter((m) => !about(m) && who.has(m.to)).slice(0, 2)];
  }
  msgs = msgs.slice(0, 5);
  const keys = new Set(msgs.map((m) => m.loop));
  return {
    ...input,
    history: {
      bot_messages: msgs.map((m) => ({ to: m.to, text: cut(m.text, 160), reaction: m.reaction ?? undefined, loop: m.loop })),
      open_loops: (history.open_loops ?? []).filter((l) => keys.has(l.loop_id)).map((l) => ({ loop_id: l.loop_id, loop: l.loop, messages: l.messages, status: l.status })),
    },
  };
}

// ───────────── схема ответа модели (ТЗ п. 11) ─────────────

export function parseDetectorOutput(raw: string): { ok: boolean; value: DetectorOutput | null; errors: string[]; multiple?: boolean } {
  const errors: string[] = [];
  let text = String(raw ?? '').trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
  // модель иногда добавляет слова вокруг — берём самый внешний объект или массив (#5191 п. 5)
  if (!text.startsWith('{') && !text.startsWith('[')) {
    const a = text.indexOf('{'); const b = text.lastIndexOf('}');
    const la = text.indexOf('['); const lb = text.lastIndexOf(']');
    if (la >= 0 && lb > la && (a < 0 || la < a)) text = text.slice(la, lb + 1);
    else if (a >= 0 && b > a) text = text.slice(a, b + 1);
  }
  let parsedJson: unknown;
  try { parsedJson = JSON.parse(text); } catch { return { ok: false, value: null, errors: ['невалидный JSON'] }; }
  // #5191 п. 5: массив из одного объекта — тот же ответ; из нескольких — первый, в журнал «multiple»
  let multiple = false;
  if (Array.isArray(parsedJson)) {
    const objs = parsedJson.filter((x) => x && typeof x === 'object' && !Array.isArray(x));
    if (!objs.length) return { ok: false, value: null, errors: ['ответ — пустой массив'] };
    multiple = objs.length > 1;
    parsedJson = objs[0];
  }
  const j = parsedJson as Record<string, unknown>;
  if (!j || typeof j !== 'object') return { ok: false, value: null, errors: ['ответ не объект'] };

  const action = String(j.action ?? '') as LoopAction;
  if (!(LOOP_ACTIONS as readonly string[]).includes(action)) errors.push(`action «${j.action}» не из списка`);
  const loop = j.loop === null || j.loop === undefined || j.loop === '' ? null : String(j.loop) as LoopType;
  if (loop && !(LOOP_TYPES as readonly string[]).includes(loop)) errors.push(`loop «${loop}» не из списка`);
  const confidence = Number(j.confidence);
  const conf = Number.isFinite(confidence) ? Math.max(0, Math.min(1, confidence)) : 0;
  const recipients = Array.isArray(j.recipients)
    ? (j.recipients as unknown[]).filter((r) => r && typeof r === 'object').map((r) => ({ name: String((r as any).name ?? '').trim(), why: String((r as any).why ?? '').trim() })).filter((r) => r.name)
    : [];
  const src = j.source && typeof j.source === 'object' ? (j.source as Record<string, unknown>) : null;
  const source: DetectorSource | null = src
    ? { type: String(src.type ?? ''), id: String(src.id ?? ''), author: String(src.author ?? ''), date: String(src.date ?? ''), quote: String(src.quote ?? '').trim() }
    : null;
  const buttonsRaw = Array.isArray(j.buttons) ? (j.buttons as unknown[]) : [];
  const buttons: DetectorButton[] = [];
  for (const b of buttonsRaw) {
    if (!b || typeof b !== 'object') continue;
    const tool = String((b as any).tool ?? 'none') as ButtonTool;
    if (!(BUTTON_TOOLS as readonly string[]).includes(tool)) { errors.push(`кнопка: инструмент «${tool}» не из списка`); continue; }
    const label = String((b as any).label ?? '').trim().slice(0, 60);
    if (!label) continue;
    const params = (b as any).params && typeof (b as any).params === 'object' ? (b as any).params as Record<string, unknown> : {};
    buttons.push({ label, tool, params, needs_confirm: (b as any).needs_confirm === true });
  }
  if (buttonsRaw.length > MAX_BUTTONS) errors.push(`кнопок ${buttonsRaw.length}, можно ${MAX_BUTTONS}`);
  const text_ = String(j.text ?? '').trim();
  const sends = action === 'send' || action === 'remind' || action === 'ask_owner';
  if (sends && !text_) errors.push('send без текста');
  if (sends && !source?.quote) errors.push('send без цитаты-источника');
  if (sends && !recipients.length) errors.push('send без получателя');
  const rem = j.remind_after_min === null || j.remind_after_min === undefined ? null : Number(j.remind_after_min);
  const remind = rem === null || !Number.isFinite(rem) ? null : Math.max(10, Math.min(30, Math.round(rem)));
  const du = j.delay_until ? String(j.delay_until) : null;
  const delay = du && !Number.isNaN(Date.parse(du)) ? new Date(Date.parse(du)).toISOString() : null;

  const value: DetectorOutput = {
    action: (LOOP_ACTIONS as readonly string[]).includes(action) ? action : 'none',
    loop, loop_id: String(j.loop_id ?? '').trim().slice(0, 200), confidence: conf,
    why_silent: j.why_silent ? String(j.why_silent).slice(0, 300) : null,
    recipients, where: String(j.where ?? 'личка').trim(), text: text_.slice(0, 1200), source,
    buttons: buttons.slice(0, MAX_BUTTONS), remind_after_min: remind, delay_until: delay,
  };
  return { ok: errors.length === 0, value, errors, ...(multiple ? { multiple } : {}) };
}

/** Ключ петли: «тема/владелец» без регистра, пунктуации и места — одно дело в двух чатах не плодит две. */
export function normalizeLoopKey(loopId: string, fallback: string): string {
  const base = norm(loopId).replace(/\s*\/\s*/g, '/').replace(/[^\p{L}\p{N}/]+/gu, '-').replace(/-+/g, '-').replace(/^-|-$/g, '');
  return (base || norm(fallback).replace(/[^\p{L}\p{N}]+/gu, '-').slice(0, 80) || 'без-темы').slice(0, 160);
}

// ───────────── «Да» принудительно (ТЗ п. 15) ─────────────

const SELF_RE = word('себе|мне|сам[аои]?|напомни(?:ть)?\s+мне');
const CLIENT_RE = /клиент|заказчик|внешн|email|почт|e-mail|telegram-канал|whatsapp/i;
const CHANGE_RE = /deadline|due|срок|перенес|assignee|исполнител|reassign|назнач/i;

/**
 * Код сам ставит needs_confirm = true, даже если модель вернула false: задача или
 * встреча на другого человека, смена срока или исполнителя, сообщение клиенту или во
 * внешний канал. Это защита от ошибки модели, а не настройка.
 */
export function enforceButtons(buttons: DetectorButton[]): DetectorButton[] {
  return buttons.slice(0, MAX_BUTTONS).map((b) => {
    const p = b.params ?? {};
    const blob = norm(`${b.label} ${JSON.stringify(p)}`);
    const selfOnly = SELF_RE.test(b.label) || /"(self|me|себе|мне)"/.test(JSON.stringify(p).toLowerCase()) || p.self === true;
    let confirm = b.needs_confirm;
    if (b.tool === 'create_task' && !selfOnly) confirm = true;
    if (b.tool === 'create_event') {
      const people = (p.people ?? p.participants ?? p.participantIds) as unknown;
      const withOthers = Array.isArray(people) ? people.length > 0 : typeof people === 'string' ? people.trim().length > 0 : false;
      if (withOthers || !/только\s+себе|себе/i.test(b.label)) confirm = true;
    }
    if (b.tool === 'send_message') {
      // #5191 п. 7: кнопка не отвечает за человека — всегда «Да» и пустой черновик;
      // готовый ответ, который модель вписала в params, в черновик не идёт
      const { text: _t, message: _m, body: _b, ...rest } = p as Record<string, unknown>;
      void _t; void _m; void _b;
      return { ...b, params: rest, needs_confirm: true };
    }
    if (b.tool !== 'none' && b.tool !== 'open_link' && b.tool !== 'call_engineer' && CHANGE_RE.test(Object.keys(p).join(' '))) confirm = true;
    if (CLIENT_RE.test(blob) && b.tool !== 'none' && b.tool !== 'open_link' && b.tool !== 'call_engineer') confirm = true;
    return { ...b, needs_confirm: confirm };
  });
}

// ───────────── цитата и приватность (ТЗ п. 10, 11) ─────────────

/**
 * Цитата должна быть из данных: ищем её начало (без регистра и пунктуации) в event и context.
 * #5191 п. 3: модели текст уходит через maskPII — она честно копирует [PHONE] в цитату,
 * поэтому сверяем и с тем же замаскированным текстом, который видела модель.
 */
export function quoteFound(quote: string, haystacks: string[]): boolean {
  const q = norm(quote).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  if (q.length < 4) return false;
  const probe = q.length > 40 ? q.slice(0, 40) : q;
  const all = [...haystacks, ...haystacks.map((h) => maskPII(String(h ?? '')).masked)];
  const hay = all.map((h) => norm(h).replace(/[^\p{L}\p{N}]+/gu, ' ')).join(' \n ');
  if (hay.includes(probe)) return true;
  // модель могла сократить цитату многоточием — хватит первых четырёх слов
  const words = q.split(' ').filter(Boolean).slice(0, 4).join(' ');
  return words.split(' ').length >= 3 && hay.includes(words);
}

/** Куда доставлять по полю where. */
export function parseWhere(where: string): { kind: 'dm' | 'task' | 'chat'; id: string | null; title: string | null } {
  const w = String(where ?? '').trim();
  const t = w.match(/задач[аеи]?\s*#?\s*(\d+)/i);
  if (t) return { kind: 'task', id: t[1], title: null };
  const c = w.match(/^чат(?![а-яё])\s*[«"]?([^»"]*)[»"]?/iu);
  if (c) return { kind: 'chat', id: null, title: c[1].trim() || null };
  return { kind: 'dm', id: null, title: null };
}

// ───────────── частота и тишина (ТЗ п. 17–19) ─────────────

export interface LocalNow { date: string; hour: number; minute: number; dow: number }
export interface WorkHours { start: string; end: string; weekendDays: number[] }

const hm = (h: number, m: number) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

export function inQuiet(nowHm: string, from: string | null, to: string | null): boolean {
  if (!from || !to || from === to) return false;
  return from < to ? nowHm >= from && nowHm < to : nowHm >= from || nowHm < to;
}

export function isWorkTime(local: LocalNow, work: WorkHours): boolean {
  if (work.weekendDays.includes(local.dow)) return false;
  const now = hm(local.hour, local.minute);
  return now >= work.start && now < work.end;
}

/** Ближайшее начало рабочего дня (дата и время в поясе человека), не раньше чем сейчас. */
export function nextWorkStart(local: LocalNow, work: WorkHours): { date: string; time: string } {
  const [y, m, d] = local.date.split('-').map(Number);
  const now = hm(local.hour, local.minute);
  for (let i = 0; i < 8; i++) {
    const dt = new Date(Date.UTC(y, m - 1, d + i));
    const dow = dt.getUTCDay();
    const date = dt.toISOString().slice(0, 10);
    if (work.weekendDays.includes(dow)) continue;
    if (i === 0 && now >= work.start) continue;
    return { date, time: work.start };
  }
  return { date: local.date, time: work.start };
}

/** Срочное идёт в тихие часы и выходные сразу: блокер и срок сегодня. */
export function isUrgent(loop: LoopType | null, text: string): boolean {
  if (loop === 'блокер') return true;
  const t = norm(text);
  return (loop === 'срок_событие' || loop === 'сдано_ждёт_приёмки') && /сегодня|просроч|срок прош|горит/.test(t);
}

export type Plan = { when: 'now' } | { when: 'delay'; reason: string } | { when: 'digest'; reason: string };

/**
 * Когда отправлять: сейчас, отложить к началу рабочего дня или в утреннюю сводку.
 * Дневной лимит считается раньше тишины: шестое сообщение не отправляется и ночью.
 */
export function deliveryPlan(p: {
  loop: LoopType | null; text: string; local: LocalNow; quiet: { from: string | null; to: string | null };
  work: WorkHours; sentToday: number; dailyLimit: number; modelDelayUntil: string | null; nowMs: number;
}): Plan {
  if (p.sentToday >= Math.max(1, p.dailyLimit)) return { when: 'digest', reason: `лимит ${p.dailyLimit} в день` };
  if (isUrgent(p.loop, p.text)) return { when: 'now' };
  const nowHm = hm(p.local.hour, p.local.minute);
  if (inQuiet(nowHm, p.quiet.from, p.quiet.to)) return { when: 'delay', reason: 'тихие часы' };
  if (!isWorkTime(p.local, p.work)) return { when: 'delay', reason: p.work.weekendDays.includes(p.local.dow) ? 'выходной' : 'вне рабочих часов' };
  if (p.modelDelayUntil) {
    const at = Date.parse(p.modelDelayUntil);
    if (Number.isFinite(at) && at > p.nowMs + 60_000 && at < p.nowMs + 3 * 86_400_000) return { when: 'delay', reason: 'delay_until от модели' };
  }
  return { when: 'now' };
}

/** Эффективный режим: своя строка пространства важнее глобальной; глобальная включает всех только как «all». */
export function effectiveMode(tenantMode: LoopMode | null, globalMode: LoopMode | null): LoopMode {
  if (tenantMode && tenantMode !== 'off') return tenantMode;
  if (tenantMode === 'off') return 'off';
  return globalMode === 'all' ? 'all' : 'off';
}

/** Доставлять ли этому человеку в этом режиме. */
export function deliversTo(mode: LoopMode, userId: string, singleUserId: string | null): boolean {
  if (mode === 'team' || mode === 'all') return true;
  if (mode === 'single') return !!singleUserId && String(singleUserId) === String(userId);
  return false;
}

// ───────────── время в двух поясах (ТЗ п. 16) ─────────────

export function timeIn(ms: number, tz: string): string {
  return new Date(ms).toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone: tz });
}

/** «12:30 (9:30 Москва)»: сначала пояс получателя, в скобках — названный. Один пояс — одно время. */
export function bothTimes(ms: number, recipientTz: string, namedTz: string | null, namedLabel: string | null): string {
  const mine = timeIn(ms, recipientTz);
  if (!namedTz || namedTz === recipientTz) return mine;
  const other = timeIn(ms, namedTz);
  if (other === mine) return mine;
  return `${mine} (${other}${namedLabel ? ` ${namedLabel}` : ''})`;
}

/** Текст напоминания: коротко, без повторения кнопок в словах. */
export function remindText(text: string): string {
  const first = String(text ?? '').split(/\n+/)[0].trim().replace(/[.!?]+$/, '');
  return `Напоминаю: ${first.charAt(0).toLowerCase()}${first.slice(1)}.`;
}

export function roleRu(code: string | null | undefined): string {
  switch (code) {
    case 'owner': return 'Руководитель';
    case 'manager': return 'Менеджер';
    case 'client': return 'Клиент';
    default: return 'Сотрудник';
  }
}

/** Оценка токенов, когда провайдер не вернул счётчик: ~3,5 знака на токен для русского. */
export const estimateTokens = (s: string) => Math.ceil(String(s ?? '').length / 3.5);

/**
 * #5191 п. 1: предел промпта agent.loops. Модель бота (YandexGPT) берёт 32 тыс. токенов
 * на запрос; кроме промпта в него идут событие с контекстом (живые — до ~10 тыс.) и ответ
 * (1,2 тыс.). 16 тыс. на промпт оставляют этот запас. Описано в /docs консоли.
 */
export const LOOPS_PROMPT_TOKEN_LIMIT = 16_000;

/** Ошибка для человека, если промпт длиннее предела; null — помещается. */
export function loopsPromptTooLong(body: string): string | null {
  const tokens = estimateTokens(body);
  if (tokens <= LOOPS_PROMPT_TOKEN_LIMIT) return null;
  const fmt = (n: number) => n.toLocaleString('ru-RU');
  return `Промпт длиннее предела: ≈${fmt(tokens)} токенов (${fmt(String(body).length)} знаков) при пределе ${fmt(LOOPS_PROMPT_TOKEN_LIMIT)}. `
    + `Сократите примерно на ${fmt(tokens - LOOPS_PROMPT_TOKEN_LIMIT)} токенов. Версия не создана.`;
}

/**
 * #5191 п. 6: «получатели»-заглушки, которых нет среди людей: модель пишет их, когда не
 * знает, кому. Такое сообщение не отправляется — автору события уходит «Кому поручить?».
 */
const STUB_RE = /^(команд[аеуы]|вся команда|все|всем|участник[иам]*|участники встречи|неизвестн[оыйая]*|кто-?то|ответственн[ыйого]*|исполнител[ьи] не назначен|не назначен|никто|unknown|team|everyone|n\/a|-)$/;
export function isStubRecipient(name: string): boolean {
  const n = norm(name).trim().replace(/[«»"'.]/g, '');
  return !n || STUB_RE.test(n) || /^участники\s/.test(n) || /^команда\s/.test(n);
}

/**
 * #5191 п. 4: почему сообщение не доставлено — один код в журнале консоли.
 * rejected_by_check пишется с уточнением: rejected_by_check:quote, :schema и т. п.
 */
export const SKIP_REASONS = {
  limit_day: 'лимит сообщений в день',
  quiet_hours: 'тихие часы или нерабочее время',
  duplicate_loop: 'по этой петле уже писали',
  no_yes_button: 'кнопка без «Да»',
  not_participant: 'получатель не участник чата',
  bad_recipient: 'получатель не найден в пространстве',
  rejected_by_check: 'отклонено проверкой кода',
  loop_closed: 'петля закрыта или тема отключена',
  user_off: 'помощник выключен у человека',
  wait_hour: 'свежий вопрос или упоминание — ждём час',
  dm_private: 'личный чат детектору не отдаётся',
  multiple: 'модель вернула несколько ответов — взят первый',
  already_said: 'об этом уже сказано, ничего не изменилось', nothing_new: 'в задаче ничего нового',
} as const;
export type SkipReason = keyof typeof SKIP_REASONS;

/** Подпись причины для журнала: «rejected_by_check:quote» → «отклонено проверкой кода: quote». */
export function reasonLabel(code: string | null | undefined): string | null {
  if (!code) return null;
  const [k, sub] = String(code).split(':');
  const base = (SKIP_REASONS as Record<string, string>)[k] ?? k;
  return sub ? `${base}: ${sub}` : base;
}

/**
 * #5191 п. 8: свежий вопрос или @-упоминание адресат и так видит — детектор не зовём
 * сразу. Через час без ответа событие придёт таймером (q:<сообщение>, qc:<комментарий>).
 */
export function waitsForAnswer(text: string): boolean {
  // знак вопроса в ссылке (?usp=sharing) — не вопрос
  const t = String(text ?? '').replace(/https?:\/\/\S+/g, '');
  return t.includes('?') || /(^|[\s(])@[\p{L}\d_]/u.test(t);
}

/** #5191 п. 9: шаблон напоминания о вопросе в личном чате — без пересказа и цитат. */
export function dmReminderText(fromName: string): string {
  return `Вам вопрос в личном чате от ${fromName || 'коллеги'}, без ответа 1 час.`;
}

/**
 * Получатели из ответа модели → люди. Имя сравнивается без регистра с полным именем,
 * первым словом имени и ролевыми словами («Руководитель» — владелец пространства,
 * «автор» — автор события, «постановщик»/«исполнитель» — по задаче).
 */
export function resolveRecipient(
  name: string,
  people: { id: string; name: string; role: string }[],
  special: { authorId: string | null; ownerId: string | null; creatorId: string | null; assigneeId: string | null },
): string | null {
  const n = norm(name).trim();
  if (!n || isStubRecipient(n)) return null;
  if (/^(автор|author)(?![а-яё])/.test(n)) return special.authorId;
  // #5191 п. 6: «Постановщик» без задачи — заглушка, а не руководитель
  if (/^(постановщик|заказчик задачи)(?![а-яё])/.test(n)) return special.creatorId;
  if (/^исполнител/.test(n)) return special.assigneeId;
  if (/^(руководител|владелец|owner)/.test(n)) return special.ownerId;
  const exact = people.find((p) => norm(p.name) === n);
  if (exact) return exact.id;
  const first = n.split(/\s+/)[0];
  const byFirst = people.filter((p) => norm(p.name).split(/\s+/).some((w) => w === first || (w.length > 3 && first.length > 3 && (w.startsWith(first) || first.startsWith(w)))));
  if (byFirst.length === 1) return byFirst[0].id;
  const contains = people.filter((p) => norm(p.name).includes(n) || n.includes(norm(p.name)));
  return contains.length === 1 ? contains[0].id : null;
}
