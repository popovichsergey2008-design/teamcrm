import { navigate } from './router';

/**
 * Переход к сообщению в чате из другого раздела (карточка задачи, календарь, бот,
 * разбор переписки).
 *
 * #5177: раньше раздел открывали и через 300 мс слали событие «перейти к сообщению».
 * Первое нажатие терялось — страница чатов ещё грузилась и событие слушать было
 * некому; второе проигрывало гонку — открытие чата догружало хвост переписки позже
 * и затирало окно вокруг сообщения. Срабатывало только третье, когда чат уже был открыт.
 *
 * Теперь просьба лежит здесь, пока её не заберёт страница чатов: событие для уже
 * открытой страницы, а только что смонтированная заберёт её сама.
 */
export type ChatJump = { chatId: string; messageId: string; threadRootId?: string | null };

export const CHAT_JUMP_EVENT = 'teamcrm:chat-jump';
/** Сколько живёт непрочитанная просьба: дольше — человек уже ушёл и передумал. */
const TTL_MS = 15_000;

let pending: (ChatJump & { at: number }) | null = null;

/** Открыть чат и встать на сообщение. */
export function openChatMessage(chatId: string, messageId: string, threadRootId: string | null = null) {
  const jump: ChatJump = { chatId: String(chatId), messageId: String(messageId), threadRootId };
  pending = { ...jump, at: Date.now() };
  navigate({ section: 'chat', chatId: jump.chatId });
  window.dispatchEvent(new CustomEvent(CHAT_JUMP_EVENT, { detail: jump }));
}

/** Есть ли невыполненная просьба про этот чат — открытие чата не должно её затереть. */
export function peekChatJump(chatId: string): boolean {
  return !!pending && pending.chatId === String(chatId) && Date.now() - pending.at < TTL_MS;
}

/** Забрать просьбу (один раз). */
export function takeChatJump(): ChatJump | null {
  const p = pending;
  pending = null;
  if (!p || Date.now() - p.at >= TTL_MS) return null;
  return { chatId: p.chatId, messageId: p.messageId, threadRootId: p.threadRootId ?? null };
}
