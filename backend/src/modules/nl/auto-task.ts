/**
 * Автоматическая постановка задачи (#4615) — чистые правила, без базы и модели.
 *
 * Человек пишет или говорит суть и выбирает только срок; проект, исполнителя, теги и
 * приоритет система ставит сама, а через 30 секунд просит постановщика проверить.
 * Здесь — как выбрать проект без вопросов, кому отдать задачу по направлению и что
 * написать в сообщении-подтверждении.
 */
/** Через сколько после создания приходит «Задача поставлена, проверьте». */
// #4728, 02.11: 3 секунды (было 30, затем 10) — человек ещё у экрана и помнит, что ставил
export const AUTO_CONFIRM_DELAY_MS = 3_000;

// ───────────────────────── проект ─────────────────────────

export interface AutoProjectInput {
  /** Итог определителя (ТЗ-31): уровень и лучший кандидат. */
  level: 'HIGH' | 'MEDIUM' | 'LOW' | null;
  resolvedId: string | null;
  resolvedHint?: string | null;
  /** Доска, на которой человек стоит. */
  boardId: string | null;
  /** Последний проект, где человек ставил задачи. */
  lastTaskProjectId: string | null;
  /** Последняя открытая доска (человек не на ней). */
  lastBoardId: string | null;
  /** Прочие варианты определителя по убыванию. */
  alternatives: string[];
  /** Только проекты, которые человек видит. */
  visible: ReadonlySet<string>;
}

export interface AutoProjectPick { projectId: string | null; why: string }

/**
 * Проект без вопросов: HIGH → он; MEDIUM → лучший кандидат; LOW или ничего →
 * открытая доска, иначе последний проект, где человек ставил задачи, иначе последняя
 * открытая доска и прочие варианты определителя. Невидимый человеку проект не берём никогда.
 */
export function pickAutoProject(i: AutoProjectInput): AutoProjectPick {
  const ok = (id: string | null | undefined): id is string => !!id && i.visible.has(String(id));
  const hint = (i.resolvedHint ?? '').trim();
  if ((i.level === 'HIGH' || i.level === 'MEDIUM') && ok(i.resolvedId)) {
    return {
      projectId: String(i.resolvedId),
      why: i.level === 'HIGH' ? (hint || 'по тексту задачи') : `скорее всего${hint ? `: ${hint}` : ' — по тексту задачи'}`,
    };
  }
  if (ok(i.boardId)) return { projectId: String(i.boardId), why: 'открытая доска' };
  if (ok(i.lastTaskProjectId)) return { projectId: String(i.lastTaskProjectId), why: 'здесь вы ставили задачи последним' };
  if (ok(i.lastBoardId)) return { projectId: String(i.lastBoardId), why: 'последняя открытая доска' };
  if (ok(i.resolvedId)) return { projectId: String(i.resolvedId), why: 'ближе всего по тексту' };
  const alt = i.alternatives.find(ok);
  if (alt) return { projectId: String(alt), why: 'ближе всего по тексту' };
  return { projectId: null, why: '' };
}

// Исполнитель — одним правилом для всех путей: org/org-rules.ts (chooseAssignee).

// ───────────────────────── сообщение ─────────────────────────

export const PRIORITY_RU: Record<string, string> = { low: 'низкий', normal: 'обычный', high: 'высокий', urgent: 'срочный' };

export interface ConfirmFacts {
  taskId: string;
  title: string;
  assigneeName: string | null;
  projectName: string | null;
  deadlineAt: Date | string | null;
  priority: string;
  tags: string[];
  /** Почему такой проект и исполнитель — словами. */
  projectWhy?: string | null;
  assigneeWhy?: string | null;
  /** Задачу уже поправили после создания. */
  edited: boolean;
  timeZone?: string | null;
  /** Откуда задача (#4665): «из голосового», «из сообщения в чате», «через бота». */
  source?: ConfirmSource | null;
  /** Постановщик — не получатель (поручение со встречи или из переписки): его имя. */
  managerName?: string | null;
}

/** Пути постановки через ИИ и как их назвать в сообщении (#4665). */
export const CONFIRM_SOURCES = {
  quick_text: 'из быстрой команды',
  quick_voice: 'из голосового',
  form_voice: 'из голосового в форме «Новая задача»',
  chat_message: 'из сообщения в чате',
  bot: 'через QEVO-бота',
  inbox: 'из входящих',
  meeting: 'из итогов встречи',
  commitment: 'из обещания в переписке',
  chat_analysis: 'из разбора переписки',
  standup: 'из утренней сводки',
  telegram: 'из Telegram-бота',
} as const;
export type ConfirmSource = keyof typeof CONFIRM_SOURCES;
export const isConfirmSource = (v: unknown): v is ConfirmSource => typeof v === 'string' && Object.prototype.hasOwnProperty.call(CONFIRM_SOURCES, v);

function fmtDeadline(v: Date | string | null, tz?: string | null): string {
  if (!v) return 'без срока';
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return 'без срока';
  // #5271 п. 3: срок — вместе с часом, как в карточке: «25 декабря, 10:00»
  const say = (timeZone?: string) => `${d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone })}, ${d.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit', timeZone })}`;
  try { return say(tz || undefined); } catch { return say(); }
}

/** Сообщение-подтверждение в разных местах: карточка ящика, центр уведомлений, push, Telegram. */
export interface ConfirmMessage {
  /** Заголовок карточки и строки центра: «Задача поставлена от вас: #N «…»». */
  title: string;
  /** Пункты по порядку — то, что разобрала нейросеть: тег, проект, исполнитель, срок, приоритет. */
  fields: [string, string][];
  /** Текст под заголовком в карточке ящика и Telegram: по строке на пункт. */
  summary: string;
  /** Одной строкой — для push и всплывашки, где места на одну строку. */
  short: string;
  why: string;
}

/**
 * Подтверждение постановки (#4665): структурированный список, чтобы постановщик
 * с одного взгляда видел, не ошиблась ли нейросеть при разборе.
 *
 *   Задача поставлена от вас: #42 «Поправить форму входа»
 *   • Тег: Баг, Сайт
 *   • Проект: Сайт (открытая доска)
 *   • Исполнитель: Глеб (руководитель отдела «Разработка»)
 *   • Срок: 23 октября, 18:00
 *   • Приоритет: обычный
 *   Проверьте, всё ли верно: «Ок» — подтвердить, «Править» — открыть задачу.
 */
export function confirmMessage(f: ConfirmFacts): ConfirmMessage {
  const name = `#${f.taskId} «${f.title}»`;
  // постановщик — другой человек (поручение со встречи): «от вас» было бы неправдой
  const title = f.managerName ? `Задача поставлена по вашему подтверждению: ${name}` : `Задача поставлена от вас: ${name}`;
  const why = (x?: string | null) => (x && x.trim() ? ` (${x.trim()})` : '');
  const fields: [string, string][] = [
    [f.tags.length > 1 ? 'Теги' : 'Тег', f.tags.length ? f.tags.join(', ') : 'без тега'],
    ['Проект', f.projectName ? `${f.projectName}${why(f.projectWhy)}` : 'не выбран'],
    ['Исполнитель', f.assigneeName ? `${f.assigneeName}${why(f.assigneeWhy)}` : 'не назначен'],
    ['Срок', fmtDeadline(f.deadlineAt, f.timeZone)],
    ['Приоритет', PRIORITY_RU[f.priority] ?? PRIORITY_RU.normal],
  ];
  if (f.managerName) fields.push(['Постановщик', f.managerName]);
  if (f.source && CONFIRM_SOURCES[f.source]) fields.push(['Откуда', CONFIRM_SOURCES[f.source]]);
  const check = f.edited
    ? 'Вы уже поправили задачу — проверьте, всё ли верно: «Ок» — подтвердить, «Править» — открыть задачу.'
    : 'Проверьте, всё ли верно: «Ок» — подтвердить, «Править» — открыть задачу.';
  // «Задача поставлена от вас: …» — заголовок: карточка, центр и Telegram показывают его над списком
  const summary = [...fields.map(([k, v]) => `• ${k}: ${v}`), check].join('\n');
  // в одну строку — без «почему»: на экране блокировки и во всплывашке важны сами значения
  const bare = (v: string | null | undefined, empty: string) => (v && v.trim() ? v.trim() : empty);
  const short = [
    `${fields[0][0]}: ${fields[0][1]}`,
    `Проект: ${bare(f.projectName, 'не выбран')}`,
    `Исполнитель: ${bare(f.assigneeName, 'не назначен')}`,
  ].join(' · ');
  return {
    title: title.slice(0, 200), fields, summary, short,
    why: 'Задачу разобрала нейросеть — проверьте, что тег, проект и исполнитель выбраны верно.',
  };
}
