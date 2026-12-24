import type { Sphere } from './phrase';

/**
 * Шаги Qevo-бота (#4632): «Назад», «Вперёд», «шаг N из M» — чистой логикой, чтобы
 * проверять её без браузера (scripts/logic-check.mjs).
 *
 * Главное правило: проект один. Вернулся и поменял название или «один / с командой» —
 * при уходе с третьего шага проект ПРАВИТСЯ (ручка та же, с projectId), а не
 * создаётся второй. Ответы при этом не теряются: «Вперёд» ведёт по уже данным.
 */
// #5594: вопросов ровно три, как и обещаем; «Данные о проекте» и «Кто руководит
// направлениями» — по желанию, кнопками в конце. Задача есть — шаг «задача» пропускаем.
export const STEPS = ['sphere', 'name', 'team', 'task', 'ask'] as const;
export type StepKey = (typeof STEPS)[number];
export const TOTAL = STEPS.length;
/** Сколько вопросов — для «Вопрос N из 3». */
export const QUESTIONS = 3;
/** Номер шага (1…TOTAL) по ключу. */
export const at = (k: StepKey): number => STEPS.indexOf(k) + 1;

export interface Starter { projectId: string; name: string; columns: { id: string; name: string }[]; taskIds: string[] }
export interface Answers { sphere: Sphere | null; sphereText?: string; name: string; team: boolean | null }

/** Что сохраняется в ui_prefs.welcome.bot — переживает переход по разделам и перезагрузку. */
export interface BotState extends Answers {
  v: 1;
  /** 1…TOTAL */
  step: number;
  project: Starter | null;
  /** С какими ответами собран проект: отличаются — проект надо поправить. */
  built: Answers | null;
  /** Первая задача поставлена. */
  task: string | null;
  /** Задача, которую человек поставил раньше: предлагаем забрать её в этот проект. */
  first?: { id: string; title: string; projectName: string } | null;
  /** «Не переносить» — человек снял отметку. */
  keepFirst?: boolean;
  /** Ушёл заполнять данные о проекте — бот свёрнут и ждёт «Готово». */
  filling: boolean;
  mini: boolean;
  /** Раскладка шагов: 3 — три вопроса, задача, готово (сохранённые раньше сдвигаем). */
  lv?: number;
}

export const initial = (): BotState => ({
  v: 1, step: 1, sphere: null, name: '', team: null, project: null, built: null, task: null, filling: false, mini: false, lv: 3,
});

export const keyOf = (s: BotState): StepKey => STEPS[Math.min(Math.max(s.step, 1), TOTAL) - 1];

/** Ответ на шаг уже есть — можно идти «Вперёд», не отвечая заново. */
export function answered(s: BotState, step = s.step): boolean {
  switch (STEPS[step - 1]) {
    case 'sphere': return s.sphere !== null;
    case 'name': return s.name.trim().length > 0;
    case 'team': return s.team !== null;
    case 'task': return s.task !== null;
    default: return false;
  }
}

export const canBack = (s: BotState): boolean => s.step > 1;
/** Вперёд — только по отвеченному. */
export const canForward = (s: BotState): boolean => s.step < TOTAL && answered(s);

export function back(s: BotState): BotState {
  if (!canBack(s)) return s;
  // задача была раньше — шага «задача» не было, возвращаемся сразу к вопросам
  const step = keyOf(s) === 'ask' && moved(s) ? QUESTIONS : s.step - 1;
  return { ...s, step, filling: false };
}

/** Первая задача уже есть и переезжает в этот проект. */
export const moved = (s: BotState): boolean => !!s.first && !s.keepFirst;

const same = (a: Answers, b: Answers) => a.sphere === b.sphere && (a.sphereText ?? '') === (b.sphereText ?? '')
  && a.name.trim() === b.name.trim() && a.team === b.team;

/**
 * Что сделать с проектом при уходе с шага «один / с командой»:
 * нет проекта — создать; ответы поменялись — поправить тот же; иначе — ничего.
 */
export function sync(s: BotState): 'create' | 'update' | null {
  if (!s.project) return 'create';
  return s.built && same(s.built, s) ? null : 'update';
}

/** Тело запроса POST /onboarding/starter: projectId есть — сервер правит, а не создаёт. */
export function starterBody(s: BotState) {
  return {
    sphere: s.sphere ?? 'custom', sphereText: s.sphereText, name: s.name.trim(), team: !!s.team,
    ...(s.project ? { projectId: s.project.projectId } : moved(s) ? { taskId: s.first!.id } : {}),
  };
}

/** Проект собран (или поправлен) — запоминаем, с какими ответами; задача есть — сразу «готово». */
export function built(s: BotState, p: Starter): BotState {
  const answers: Answers = { sphere: s.sphere, sphereText: s.sphereText, name: s.name, team: s.team };
  const task = s.task ?? (moved(s) ? s.first!.id : null);
  return { ...s, project: p, built: answers, task, step: at(task ? 'ask' : 'task') };
}

/** Сохранённое в ui_prefs: только узнаваемое, иначе — с начала. */
export function restore(raw: unknown): BotState | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Partial<BotState>;
  if (r.v !== 1 || typeof r.step !== 'number' || r.step < 1 || r.step > 7) return null;
  const s = { ...initial(), lv: undefined, ...r } as BotState;
  // прежние раскладки: четвёртым был шаг «Данные о проекте», за ним — направления
  if (s.lv !== 3) {
    if (s.step > 3) s.step = at(s.task ? 'ask' : 'task');
    s.lv = 3; s.filling = false;
  }
  if (s.step > TOTAL) return null;
  // без проекта дальше третьего шага не уйти — значит, сохранение недописано
  if (s.step > 3 && !s.project) s.step = 3;
  return s;
}
