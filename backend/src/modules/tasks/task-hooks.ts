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
