/**
 * #5176: итоги созвона разобраны — фоновый помощник проверяет каждый пункт (решение
 * без задачи, обещание, срок). Реестр, а не зависимость: ему нужны встречи, а встречам он не нужен.
 */
export interface MeetingRecap {
  tenantId: string;
  meetingId: string;
  projectId: string | null;
  chatId: string | null;
  title: string;
  /** пункты итогов: решения и черновики задач, по одному событию на каждый */
  items: { kind: 'decision' | 'draft' | 'question'; text: string; assignee: string | null; quote: string | null; draftId?: string | null }[];
  participantIds: string[];
}
type Listener = (r: MeetingRecap) => Promise<void>;
const listeners: Listener[] = [];
export function onMeetingRecap(fn: Listener): void { listeners.push(fn); }
export function emitMeetingRecap(r: MeetingRecap): void {
  for (const fn of listeners) void fn(r).catch(() => undefined);
}
