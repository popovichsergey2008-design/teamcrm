import { api, request } from '../../lib/api';
import { wall } from '../../lib/app-tz';
import { IS_EN, UI_LOCALE } from '../../lib/locale';

/** Спринты (#5079) и режим Scrum (#5078): клиент к /api/sprints. */
export interface Space {
  id: string; kind: 'project' | 'team'; projectId: string | null; title: string; projectIds: string[];
  durationWeeks: 1 | 2; startDow: number; startTime: string; nameTemplate: string; autoCreate: boolean;
  carryOver: 'next' | 'backlog' | 'ask'; plannerUserId: string | null; names?: Record<string, string>; scrum: boolean; estimateMode: 'points' | 'hours' | 'none';
  scale: number[]; productOwnerId: string | null; scrumMasterId: string | null; standupEnabled: boolean; standupTime: string;
  standupDays: number[]; standupChannel: 'chat' | 'telegram'; reviewEnabled: boolean; reviewTime: string; retroEnabled: boolean; retroTime: string;
}
export interface SprintTask {
  id: string; title: string; projectId: string; projectName: string; assigneeId: string | null; assigneeName: string | null;
  deadlineAt: string | null; priority: string | null; done: boolean; columnId: string | null; columnName: string | null; stage: string | null;
  points: number | null; rank: number | null; sprintId: string | null; readiness: 'ready' | 'need_estimate' | 'need_description' | null;
  waitingSince: string | null;
  /** задача из вывода прошлого спринта: оценку у неё не просим (#5660) */
  retro?: boolean;
}
export interface SprintDetail {
  space: Space;
  sprint: { id: string; name: string; number: number; startsOn: string; endsOn: string; goal: string | null; status: 'planned' | 'active' | 'closed';
    reviewNotes: string | null; retro: Retro | null; summary: Record<string, number> | null; daysLeft: number; started: boolean };
  keyResults: { id: string; title: string; ownerId: string | null; ownerName: string | null; done: boolean }[];
  tasks: SprintTask[]; backlog: SprintTask[];
  load: { userId: string; name: string; planned: number; capacity: number | null; tone: 'ok' | 'full' | 'over'; over: number }[];
  progress: { done: number; total: number; unit: 'tasks' | 'points' };
  plan: number | null; teamTempo: number; velocity: number | null;
  /** 01.12 (п. 4): сколько спринтов уже завершено — от этого зависят подписи про velocity */
  closedSprints?: number;
  columns: { id: string; name: string; stage: string | null }[];
  canManage: boolean; isProductOwner: boolean;
}
export interface Retro { helped?: string; hindered?: string; change?: string }
/** 01.12 (п. 10): подпись спринта везде одна — current «текущий», next «следующий», иначе только даты */
export type SprintTag = 'current' | 'next' | null;
export const sprintTag = (label: SprintTag | undefined, sep = ' · '): string => (label === 'current' ? `${sep}текущий` : label === 'next' ? `${sep}следующий` : '');
export interface SprintShort { id: string; name: string; number: number; startsOn: string; endsOn: string; status: string; goal: string | null; label?: SprintTag }
export interface Chart { planned: number; done: number; added: number; waitingOverDay: number; series: { day: string; ideal: number; fact: number | null }[]; hint: string; unit: string }
export interface Results {
  unit: 'tasks' | 'points';
  last: { name: string; number: number; done: number; total: number; retro: Retro | null; reviewNotes: string | null; impediments: number; impedimentsResolved: number } | null;
  avg: number | null; onTime: { ok: number; all: number } | null; avgWaitDays: number | null; goals: { reached: number; total: number };
  bars: { id: string; number: number; name: string; done: number; planned: number; goalReached: boolean }[]; advice: string | null;
  byProject?: { name: string; done: number; total: number }[];
  /** по скольким завершённым спринтам среднее */
  sprints?: number;
}
export interface Proposal { goal: string; items: { id: string; title: string; assigneeId: string | null; assigneeName: string | null; due: string | null; why?: string }[]; text: string; plan: number; used: number }
export interface Standup {
  sprint: { id: string; name: string } | null; day?: string; scrumMaster?: string | null;
  /** стендап включён в ⚙ (иначе напоминаний не будет) */
  enabled?: boolean;
  rows: { userId: string; name: string; sent: boolean; today: string | null; blockers: string | null; remindAt: string | null }[];
  impediments: { id: string; text: string; status: string; name: string | null; taskId: string | null; userId: string | null }[];
}
export interface ForTask {
  enabled: boolean; spaceId?: string; sprintId?: string | null; options?: { id: string; name: string; startsOn: string; endsOn: string; current: boolean; started?: boolean; label?: SprintTag }[];
  scrum?: boolean; estimateMode?: string; scale?: number[]; points?: number | null;
}

/** Стендап — в идущем спринте и только если он включён в настройках (#5732 п. 3). */
export const hasStandup = (d: Pick<SprintDetail, 'space' | 'sprint'>): boolean => d.space.scrum && d.space.standupEnabled && d.sprint.started && d.sprint.status !== 'closed';

/** «осталось N дней» / «начнётся через N дней» / «завершён» — одна подпись на все экраны (баг 13). */
export function sprintWhen(d: { sprint: { status: string; started: boolean; daysLeft: number; startsOn: string } }): string {
  if (d.sprint.status === 'closed') return 'завершён';
  if (!d.sprint.started) {
    const n = Math.max(1, Math.round((new Date(`${d.sprint.startsOn}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000));
    return `начнётся через ${n} ${plural(n, 'день', 'дня', 'дней')}`;
  }
  return `осталось ${d.sprint.daysLeft} ${plural(d.sprint.daysLeft, 'день', 'дня', 'дней')}`;
}

export const sprintsApi = {
  nav: () => request<{ visible: boolean; scrum: boolean }>('GET', '/sprints/nav'),
  spaces: (mode: 'simple' | 'full') => request<{ spaces: Space[]; enableable: { id: string; name: string }[]; projects: { id: string; name: string }[]; canManage: boolean }>('GET', `/sprints/spaces?mode=${mode}`),
  enable: (b: Record<string, unknown>) => request<{ space: Space; sprintId: string }>('POST', '/sprints/spaces', b),
  updateSpace: (id: string, b: Partial<Space>) => request<Space>('PATCH', `/sprints/spaces/${id}`, b),
  list: (spaceId: string) => request<{ space: Space; currentId: string | null; nextId: string | null; sprints: SprintShort[] }>('GET', `/sprints/spaces/${spaceId}/sprints`),
  create: (spaceId: string, b: { name?: string; startsOn?: string; endsOn?: string; goal?: string; keyResults?: { title: string; ownerId?: string | null }[] }) =>
    request<{ id: string }>('POST', `/sprints/spaces/${spaceId}/sprints`, b),
  detail: (id: string) => request<SprintDetail>('GET', `/sprints/${id}`),
  update: (id: string, b: Record<string, unknown>) => request<SprintDetail>('PATCH', `/sprints/${id}`, b),
  kr: (id: string, krId: string, done: boolean) => request('POST', `/sprints/${id}/key-results/${krId}`, { done }),
  addTasks: (id: string, taskIds: string[], force = false) => request<{ moved: number }>('POST', `/sprints/${id}/tasks`, { taskIds, force }),
  toBacklog: (spaceId: string, taskIds: string[]) => request<{ moved: number }>('POST', `/sprints/spaces/${spaceId}/backlog`, { taskIds }),
  bulk: (id: string, b: { taskIds: string[]; assigneeId?: string | null; deadline?: string }) => request<{ updated: number }>('POST', `/sprints/${id}/bulk`, b),
  reorder: (spaceId: string, taskIds: string[]) => request('POST', `/sprints/spaces/${spaceId}/backlog-order`, { taskIds }),
  chart: (id: string, unit: 'tasks' | 'points') => request<Chart>('GET', `/sprints/${id}/chart?unit=${unit}`),
  closePreview: (id: string) => request<{ sprint: SprintDetail['sprint']; done: number; total: number; notDone: number; keyResults: { done: number; total: number }; unfinished: SprintTask[]; nextName: string; carryOver: string; autoCreate: boolean; retro: Retro | null }>('GET', `/sprints/${id}/close`),
  close: (id: string, b: { moves: { taskId: string; to: 'next' | 'backlog' }[]; retro: Retro; startNext: boolean }) => request<{ nextId: string | null }>('POST', `/sprints/${id}/close`, b),
  retroDraft: (id: string) => request<Retro & { ai: boolean }>('POST', `/sprints/${id}/retro-draft`, {}),
  propose: (id: string, goal?: string) => request<Proposal>('POST', `/sprints/${id}/propose`, { goal }),
  results: (spaceId: string, unit: 'tasks' | 'points') => request<Results>('GET', `/sprints/spaces/${spaceId}/results?unit=${unit}`),
  pdf: (id: string) => api.authedBlob(`/api/sprints/${id}/pdf`),
  sendChat: (id: string) => request<{ chatId: string }>('POST', `/sprints/${id}/send-chat`, {}),
  meetings: (spaceId: string) => request<{ created: string[] }>('POST', `/sprints/spaces/${spaceId}/meetings`, {}),
  forProject: (projectId: string) => request<{ enabled: boolean; sprints: { id: string; name: string; startsOn: string; endsOn: string; status: string; current: boolean; label?: SprintTag }[] }>('GET', `/sprints/project/${projectId}`),
  forTask: (taskId: string) => request<ForTask>('GET', `/sprints/for-task/${taskId}`),
  setTaskSprint: (taskId: string, sprintId: string | null) => request<ForTask>('PUT', `/sprints/tasks/${taskId}`, { sprintId }),
  setPoints: (taskId: string, points: number | null) => request<{ points: number | null }>('PUT', `/sprints/tasks/${taskId}/points`, { points }),
  standup: (spaceId: string) => request<Standup>('GET', `/sprints/spaces/${spaceId}/standup`),
  myStandup: (id: string) => request<{ id: string; yesterday: string | null; today: string | null; blockers: string | null; status: string }>('GET', `/sprints/${id}/standup/me`),
  sendStandup: (id: string, b: { yesterday?: string; today?: string; blockers?: string }) => request('POST', `/sprints/${id}/standup/me`, b),
  impTask: (id: string, impId: string) => request<{ taskId: string; projectId?: string }>('POST', `/sprints/${id}/impediments/${impId}/task`, {}),
  impResolve: (id: string, impId: string) => request('POST', `/sprints/${id}/impediments/${impId}/resolve`, {}),
};

const MONTHS = ['янв', 'фев', 'мар', 'апр', 'мая', 'июн', 'июл', 'авг', 'сен', 'окт', 'нояб', 'дек'];
const d = (s: string) => new Date(`${s}T12:00:00Z`);
/** «Спринт 48 · 23-27 нояб» / «23 нояб - 4 дек». */
export function sprintLabel(s: { name: string; startsOn: string; endsOn: string }): string {
  const a = d(s.startsOn); const b = d(s.endsOn);
  // #5343 п. 4: даты уже в названии («Sprint 1 — Dec 17–24») — второй раз не дописываем
  if (/\d{1,2}\s*[–-]\s*\d{1,2}/.test(s.name)) return s.name;
  if (IS_EN) {
    const md = (x: Date) => x.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    return `${s.name} · ${a.getUTCMonth() === b.getUTCMonth() ? `${md(a)}–${b.getUTCDate()}` : `${md(a)} – ${md(b)}`}`;
  }
  const range = a.getUTCMonth() === b.getUTCMonth()
    ? `${a.getUTCDate()}-${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`
    : `${a.getUTCDate()} ${MONTHS[a.getUTCMonth()]} - ${b.getUTCDate()} ${MONTHS[b.getUTCMonth()]}`;
  return `${s.name} · ${range}`;
}
/** «пн, 23 ноября · пт, 27 ноября» */
export function longRange(startsOn: string, endsOn: string): string {
  const f = (s: string) => d(s).toLocaleDateString('ru-RU', { weekday: 'short', day: 'numeric', month: 'long', timeZone: 'UTC' });
  return `${f(startsOn)} · ${f(endsOn)}`;
}
/** «28 декабря – 1 января», «7–11 декабря» — даты спринта словами (#5660 п. 5). */
export function rangeWords(startsOn: string, endsOn: string): string {
  const f = (s: string, o: Intl.DateTimeFormatOptions) => d(s).toLocaleDateString(UI_LOCALE, { timeZone: 'UTC', ...o });
  const full: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
  if (startsOn.slice(0, 7) !== endsOn.slice(0, 7)) return `${f(startsOn, full)} – ${f(endsOn, full)}`;
  return IS_EN ? `${f(startsOn, full)}–${f(endsOn, { day: 'numeric' })}` : `${f(startsOn, { day: 'numeric' })}–${f(endsOn, full)}`;
}
/** Даты и номер недели первого спринта — как посчитает сервер (firstSprint в sprint-rules.ts). */
export function firstSprint(startDow: number, weeks: 1 | 2): { start: string; end: string; week: number } {
  const w = wall(new Date());
  const today = Date.UTC(w.getFullYear(), w.getMonth(), w.getDate(), 12);
  const DAY = 86_400_000; const iso = (t: number) => new Date(t).toISOString().slice(0, 10);
  const len = weeks * 7 - (startDow === 1 ? 3 : 1);
  let start = today - ((((new Date(today).getUTCDay() + 6) % 7) + 1 - startDow + 7) % 7) * DAY;
  if (start + len * DAY < today) start += weeks * 7 * DAY;
  const thu = start + (3 - ((new Date(start).getUTCDay() + 6) % 7)) * DAY;
  return { start: iso(start), end: iso(start + len * DAY), week: 1 + Math.floor((thu - Date.UTC(new Date(thu).getUTCFullYear(), 0, 1)) / DAY / 7) };
}
const DOW = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];
export const dowShort = (iso: string | null) => (iso ? DOW[wall(iso).getDay()] : '');
/** #5197 п. 8: срок прошёл — «просрочена», а не день недели (на доске проекта у этих задач «Просрочено»). */
export const dueShort = (iso: string | null, done = false) => (!iso ? '' : !done && new Date(iso).getTime() < Date.now() ? 'просрочена' : DOW[wall(iso).getDay()]);
/** #5197 п. 9, 11: тег по статусу — «текущий» у идущего, «завершён» у закрытого (как в шапке). */
export const statusTag = (status: string | undefined, label?: SprintTag | null, sep = ' · '): string => (status === 'closed' ? `${sep}завершён` : label ? sprintTag(label, sep) : status === 'active' ? `${sep}текущий` : '');
export const dowOf = (day: string) => DOW[d(day).getUTCDay()];
export function plural(n: number, one: string, few: string, many: string): string {
  const a = Math.abs(n) % 100; const b = a % 10;
  if (a > 10 && a < 20) return many;
  return b === 1 ? one : b >= 2 && b <= 4 ? few : many;
}

/**
 * #5398 п. 5: имя спринта по шаблону — так же, как на сервере (sprint-rules.ts): {номер недели} —
 * неделя года, {n} — порядковый номер в пространстве, {dates} — даты. Шаблон без подстановок
 * получает порядковый номер, чтобы следующие спринты не повторяли имя.
 */
export function sprintNameFrom(tpl: string, o: { week: number; seq: number; start?: string; end?: string }): string {
  const any = /\{(?:номер недели|week number|week|неделя|номер|n|number|порядковый номер|№|dates|даты)\}/i;
  let t = (tpl || 'Спринт {номер недели}').trim();
  if (!any.test(t)) t = `${t.replace(/\s*#\d+$/, '')} #{n}`;
  const dates = o.start && o.end ? rangeShort(o.start, o.end) : '';
  return t.replace(/\{(?:номер недели|week number|week|неделя|номер)\}/gi, String(o.week))
    .replace(/\{(?:n|number|порядковый номер|№)\}/gi, String(o.seq))
    .replace(/\{(?:dates|даты)\}/gi, dates).trim();
}
function rangeShort(a: string, b: string): string {
  const f = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString(UI_LOCALE, { timeZone: 'UTC', ...o });
  const same = a.slice(5, 7) === b.slice(5, 7);
  if (IS_EN) return same ? `${f(a, { month: 'short', day: 'numeric' })}–${f(b, { day: 'numeric' })}` : `${f(a, { month: 'short', day: 'numeric' })} – ${f(b, { month: 'short', day: 'numeric' })}`;
  return same ? `${f(a, { day: 'numeric' })}–${f(b, { day: 'numeric', month: 'short' })}` : `${f(a, { day: 'numeric', month: 'short' })} – ${f(b, { day: 'numeric', month: 'short' })}`;
}
