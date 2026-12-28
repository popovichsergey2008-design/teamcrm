/**
 * Подписка на создание задачи — для модулей, которые дополняют новую задачу (#5079:
 * задача из чата или голосом в проекте со спринтами попадает в текущий спринт). Через
 * реестр, а не зависимостью: спринтам нужны задачи, и обратная зависимость замкнула бы модули.
 */
export interface TaskCreated {
  tenantId: string;
  taskId: string;
  projectId: string;
  actorId: string | null;
  /** откуда: форма, сообщение чата, голос/ИИ, прочее (импорт, повтор) */
  origin: 'form' | 'chat' | 'voice' | 'other';
  /** исходный текст (название и описание) — для «в этот спринт», «оценка 5» */
  text: string;
}
type Listener = (t: TaskCreated) => Promise<void>;
const listeners: Listener[] = [];

export function onTaskCreated(fn: Listener): void { listeners.push(fn); }

/** Ошибки слушателей создание задачи не роняют. Ждём всех — чтобы ответ уже был со спринтом. */
export async function emitTaskCreated(t: TaskCreated): Promise<void> {
  await Promise.all(listeners.map((fn) => fn(t).catch(() => undefined)));
}

/**
 * #5176: фоновый помощник слушает комментарии и изменения задач (статус, срок,
 * исполнитель, описание). Через тот же реестр, по той же причине: ему нужны задачи,
 * а задачам о нём знать незачем.
 */
export interface TaskComment {
  tenantId: string;
  taskId: string;
  projectId: string;
  commentId: string;
  authorId: string;
  text: string;
  clientVisible: boolean;
  /** #5171 п. 20: пояс компьютера автора, если известен */
  authorTz?: string | null;
}
type CommentListener = (c: TaskComment) => Promise<void>;
const commentListeners: CommentListener[] = [];
export function onTaskComment(fn: CommentListener): void { commentListeners.push(fn); }
export function emitTaskComment(c: TaskComment): void {
  for (const fn of commentListeners) void fn(c).catch(() => undefined);
}

/** #5682: отметили пункт чек-листа — «Доступы» обновляют карточку (новая дата смены пароля). */
export interface ChecklistDone { tenantId: string; taskId: string; itemId: string; userId: string }
type ChecklistListener = (c: ChecklistDone) => Promise<void>;
const checklistListeners: ChecklistListener[] = [];
export function onChecklistDone(fn: ChecklistListener): void { checklistListeners.push(fn); }
export async function emitChecklistDone(c: ChecklistDone): Promise<void> {
  await Promise.all(checklistListeners.map((fn) => fn(c).catch(() => undefined)));
}

export interface TaskChanged {
  tenantId: string;
  taskId: string;
  projectId: string;
  actorId: string | null;
  /** что изменилось */
  fields: ('status' | 'deadline' | 'assignee' | 'description' | 'title')[];
  /** человекочитаемо: «статус → Готово», «срок → 10.12» */
  summary: string;
}
type ChangedListener = (c: TaskChanged) => Promise<void>;
const changedListeners: ChangedListener[] = [];
export function onTaskChanged(fn: ChangedListener): void { changedListeners.push(fn); }
export function emitTaskChanged(c: TaskChanged): void {
  if (!c.fields.length) return;
  for (const fn of changedListeners) void fn(c).catch(() => undefined);
}
