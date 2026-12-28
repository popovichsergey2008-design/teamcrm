import { isNativeShell, platform } from '../platform';
import { quietFor } from './quiet';

/**
 * Уведомления о новых сообщениях.
 *
 * Два уровня намеренно: счётчик в шапке и в заголовке вкладки работает ВСЕГДА
 * и ничего не спрашивает, а системные уведомления браузера — только если человек
 * сам их разрешил. Полагаться на второе нельзя: разрешение часто не дают, а в
 * некоторых браузерах и окружениях его вообще нет.
 */

/*
  Системные уведомления ходят через мост платформы (ТЗ-9): в браузере — Notification
  API, в оболочке — центр уведомлений ОС. Имена функций прежние, чтобы места вызова
  не переписывать.
*/
export function notificationsSupported(): boolean {
  return platform.notifications.permission() !== 'unsupported';
}

export function notificationPermission(): NotificationPermission | 'unsupported' {
  return platform.notifications.permission();
}

/** Разрешение запрашиваем только по явному действию: непрошеный запрос браузеры глушат. */
export function requestNotificationPermission(): Promise<NotificationPermission | 'unsupported'> {
  return platform.notifications.requestPermission();
}

/**
 * Показ уведомления. Молча ничего не делает, если разрешения нет — и во время
 * глубокой работы, кроме критичного (стук «срочно», безопасность).
 */
export function showNotification(title: string, body: string, onClick?: () => void, opts?: {
  critical?: boolean; key?: string; personal?: boolean;
  /** #5023: в браузере системное уведомление — только с этим флагом (личка, звонок, стук, консоль). */
  web?: boolean; tag?: string; path?: string;
}): void {
  if (quietFor(opts)) return;
  // #5023 (Константин): в браузере — только личные сообщения, остальное (задачи, встречи,
  // ящик) было спамом; оно и так приходит всплывашкой внутри и во «Входящие». Телефон — как было.
  if (!isNativeShell() && !opts?.web && !opts?.critical) return;
  platform.notifications.show(title, body, onClick, opts?.key, { tag: opts?.tag, path: opts?.path });
}

/**
 * Всплывающее уведомление внутри приложения.
 *
 * Системные уведомления браузера работают только с разрешения, а его обычно
 * не дают — и человек не узнавал о сообщении вовсе. Это работает всегда,
 * пока вкладка открыта. Слушатель живёт в App.
 */
export const TOAST_EVENT = 'teamcrm:toast';
/**
 * #4832: человек увидел чат, ветку или задачу — их всплывашки и «Пропущенные» больше
 * не нужны: открыл уведомления и видит то, на что уже ответил.
 */
export const SEEN_EVENT = 'qevo:seen';
export interface SeenDetail {
  chatId?: string; threadId?: string; taskId?: string;
  /** Прочитанные записи «Входящих» (#4832, 14.12): их всплывашки и «Пропущенные» тоже прочь. */
  inboxIds?: string[]; inboxPath?: string; inboxAll?: boolean;
}
export function notifySeen(d: SeenDetail): void {
  window.dispatchEvent(new CustomEvent(SEEN_EVENT, { detail: d }));
}
export interface ToastPayload {
  title: string;
  body: string;
  chatId?: string;
  /** Сообщение пришло в ветку — щелчок открывает ветку, а не только чат. */
  threadId?: string;
  /** Куда ведёт щелчок. По умолчанию — в чаты: с них уведомления и начинались. */
  section?: 'chat' | 'feed' | 'focus' | 'meetings' | 'support' | 'inbox';
  /** Обращение службы заботы, которое откроет щелчок (для `section: 'support'`). */
  conversationId?: string;
  /** Запись ящика уведомлений (оболочка): куда вести и что отметить прочитанным. */
  inboxPath?: string;
  inboxId?: string;
  /**
   * `saved` — короткий ответ на действие человека: «сохранено», «отправлено».
   * Такая всплывашка никуда не ведёт и живёт вдвое меньше: она отвечает на вопрос
   * «получилось?», а не зовёт куда-то идти.
   */
  kind?: 'info' | 'saved';
  /** Пробивается сквозь глубокую работу (ТЗ-16): стук «срочно», безопасность. */
  critical?: boolean;
  /** Личное — упоминание или личное сообщение: пробивается в статусах «Занят» и «Быстрые ответы» (#4782). */
  personal?: boolean;
  /** Не гаснет сама — висит, пока не закроют или не откроют (#4742: «Задача поставлена от вас»). */
  sticky?: boolean;
  /** Висит до этого момента (мс), потом уходит в «Пропущенные» — #4749: напоминание до начала встречи. */
  expireAt?: number;
  /** Новая всплывашка с тем же ключом заменяет прежнюю: «за 5 минут» встаёт на место «за 10». */
  replaceKey?: string;
  /** Текст, который меняется, пока всплывашка висит: «через 10 мин» → «через 9 мин» (#5516 п. 1). */
  live?: () => string;
}
const taskOf = (p?: string) => p?.match(/\/task\/(\d+)/)?.[1];
/** Задачи, которые человек видит прямо сейчас в окне «Поставлено» (#5271 п. 5). */
const muted = new Set<string>();
export function muteTaskToasts(ids: string[]): () => void {
  for (const id of ids) muted.add(id);
  return () => { for (const id of ids) muted.delete(id); };
}
/** Всплывашка «Входящих» о задаче. */
export const isTaskToast = (p: ToastPayload): boolean => p.section === 'inbox' && !!taskOf(p.inboxPath);

export function showToast(payload: ToastPayload): void {
  if (muted.size && isTaskToast(payload) && muted.has(taskOf(payload.inboxPath)!)) return;
  // В глубоком фокусе — тишина. Ответ на действие самого человека («сохранено») не
  // отвлекает: он его и ждёт.
  if (payload.kind !== 'saved' && quietFor(payload)) return;
  window.dispatchEvent(new CustomEvent<ToastPayload>(TOAST_EVENT, { detail: payload }));
}

/**
 * «Сохранено» — один и тот же ответ на любое сохранение в системе.
 *
 * Заказчик: «везде где нажимаем сохранить должно быть какое-то оповещение».
 * Половина форм молчала: человек жал кнопку, ничего не менялось на экране, и он
 * жал ещё раз. Одна функция на всё приложение — чтобы ответ был одинаковый и не
 * пришлось в каждой форме придумывать свой.
 */
export function toastSaved(title = 'Сохранено', body = ''): void {
  showToast({ title, body, kind: 'saved' });
}

// Подсказки сервера из запросов (ТЗ 10.11: «осталось 2 задачи голосом») — api.ts шлёт событием,
// чтобы не тянуть этот модуль в кусок запросов
if (typeof window !== 'undefined') {
  window.addEventListener('qevo:notice', (e) => toastSaved('Пробный период', String((e as CustomEvent).detail ?? '')));
}

/*
  Счётчик в заголовке вкладки живёт в `tab-alert`: там же мигание о новом, и два
  хозяина у `document.title` неизбежно перетирали бы друг друга. Здесь — только
  повторный вывоз, чтобы места вызова не переписывать.
*/
export { setTitleUnread } from './tab-alert';

/** Изменения чатов, о которых стоит пересчитать непрочитанное (прочли, открыли, вышли). */
export const CHATS_CHANGED = 'teamcrm:chats-changed';
export function notifyChatsChanged(): void {
  window.dispatchEvent(new CustomEvent(CHATS_CHANGED));
}

/**
 * Просьба поднять созвон — из любого места, где открыта карточка задачи.
 *
 * Событием, а не свойством: карточку открывают доска, реестр задач, фокус дня и
 * поиск — тянуть обработчик звонка через все эти экраны значит протащить его через
 * половину приложения ради одной кнопки. Слушает его App, где созвон и живёт.
 */
export const START_CALL_EVENT = 'teamcrm:start-call';

export interface StartCallRequest {
  /** Кого зовём. */
  memberIds: string[];
  projectId?: string | null;
  /** Задача, из которой звонят: туда вернётся итог разговора. */
  taskId?: string | null;
  /** Видеозвонок — камера включается сразу; иначе только голос. */
  video?: boolean;
  title?: string;
  /**
   * Уже поднятая комната — войти в неё, а не создавать новую.
   *
   * Служба заботы поднимает комнату сама (на неё же выписана гостевая ссылка
   * клиенту); без этого поля оболочка создавала вторую, и стороны оказывались в
   * разных комнатах: клиент по ссылке в одной, специалист — в другой.
   */
  roomId?: string;
}

export function requestCall(req: StartCallRequest): void {
  window.dispatchEvent(new CustomEvent<StartCallRequest>(START_CALL_EVENT, { detail: req }));
}
