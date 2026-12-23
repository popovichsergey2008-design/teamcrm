import { request, type ClientContact } from './api';

/**
 * Инфоцентр проекта (#4659): типы и запросы — отдельным модулем.
 *
 * Его импортируют только ленивые куски components/hub/*: в lib/api.ts они легли бы
 * на первый экран, а бюджет веса там исчерпан (scripts/bundle-budget.mjs).
 */
/** Контракт — private/specs/tz39-01. */
export type HubSection = 'passport' | 'team' | 'knowledge';
export type HubKind = 'link' | 'file' | 'contact' | 'note';
export interface HubContact { name?: string | null; role?: string | null; phone?: string | null; email?: string | null; telegram?: string | null }
export interface HubOrigin { type: 'chat_message' | 'meeting' | 'task' | 'comment' | string; id: string; chatId?: string | null; projectId?: string | null }
export interface HubItem {
  id: string; section: HubSection; kind: HubKind; category: string | null; title: string;
  url: string | null; fileId: string | null; fileName: string | null; body: string | null; contact: HubContact | null;
  pinned: boolean; source: 'manual' | 'ai'; origin: HubOrigin | null; createdAt: string;
  createdBy: { id: string; name: string } | null;
  /** #5110: выучил ли бот этот файл — статус в списке Инфоцентра */
  learned?: { status: 'learned' | 'pending' | 'unreadable' | 'off'; at: string | null; reason: string | null; canRecognize?: boolean } | null;
  /** #5110: «эталон» — при противоречии бот верит этому; off — «не использовать» */
  trust?: 'standard' | 'off' | null;
  /** сколько правил бот выписал из документа */
  rulesCount?: number;
}
export interface HubRule { id: string; text: string; original: string | null; section: string | null; status: 'new' | 'ok' | 'fixed' | 'off' }
export interface HubDigest {
  id: string; day: string;
  files: { itemId: string; projectId: string; project: string; title: string; trust: string | null; summary: string | null; rules: HubRule[] }[];
  conflicts: { id: string; topic: string; a: { text: string; title: string }; b: { text: string; title: string } }[];
  skills: { id: string; name: string; when: string; steps: string[]; status: string; title: string }[];
  unread: { itemId: string; fileId: string | null; title: string; reason: string; canRecognize?: boolean }[];
}
/** #5110 «Что я выучил»: сводка вечера, проверка правил, пометки файла. */
export const learnApi = {
  digest: (id: string) => request<HubDigest>('GET', `/hub-learning/digests/${id}`),
  rules: (itemId: string) => request<{ title: string; summary: string | null; rules: HubRule[] }>('GET', `/hub-learning/items/${itemId}/rules`),
  review: (id: string, action: 'ok' | 'fix' | 'off', text?: string) => request<HubRule>('POST', `/hub-learning/rules/${id}`, { action, ...(text ? { text } : {}) }),
  resolve: (id: string, verdict: 'a' | 'b' | 'none') => request<unknown>('POST', `/hub-learning/conflicts/${id}`, { verdict }),
  skill: (id: string, action: 'create' | 'dismiss') => request<{ status: string }>('POST', `/hub-learning/skills/${id}`, { action }),
  trust: (itemId: string, trust: 'standard' | 'off' | null) => request<unknown>('PATCH', `/hub-learning/items/${itemId}/trust`, { trust }),
};
export interface HubItemInput {
  section: HubSection; kind: HubKind; category?: string | null; title: string;
  url?: string | null; fileId?: string | null; body?: string | null; contact?: HubContact | null;
}
export interface HubMember { userId: string; name: string; avatarUrl: string | null; roleTitle: string | null; responsibility: string | null; isOwner: boolean }
export interface HubPerson { id: string; name: string; avatarUrl?: string | null }
export interface HubDecision {
  id: string; text: string; decidedAt: string; source: 'meeting' | 'chat' | 'task'; meetingId: string | null; chatId: string | null;
  sourceSec: number | null; speaker: string | null; link: string | null;
}
export interface HubAdded { links: number; files: number; contacts: number; notes: number; decisions: number }
export interface HubRun { id: string; runDate: string; finishedAt: string | null; added: HubAdded; usedModel: boolean; status?: string; error?: string | null }
export interface HubView {
  project: {
    id: string; name: string; mission: string | null; audience: string | null; description: string | null; aliases: string[];
    targetDate: string | null; clientId: string | null; clientName: string | null; hubLibrarian: boolean;
  };
  passport: HubItem[]; knowledge: HubItem[];
  team: { owner: HubPerson | null; members: HubMember[]; contacts: HubItem[]; clientContacts: ClientContact[] };
  decisions: { items: HubDecision[]; total: number };
  librarian: { lastRun: HubRun | null; unseen: HubRun | null };
  canEdit: boolean;
}


export const hubApi = {
  view: (id: string) => request<HubView>('GET', `/projects/${id}/hub`),
  passport: (id: string, b: { mission?: string; audience?: string; description?: string; hubLibrarian?: boolean }) =>
    request<unknown>('PATCH', `/projects/${id}/hub/passport`, b),
  addItem: (id: string, b: HubItemInput) => request<HubItem>('POST', `/projects/${id}/hub/items`, b),
  updateItem: (id: string, itemId: string, b: Partial<HubItemInput> & { pinned?: boolean }) =>
    request<HubItem>('PATCH', `/projects/${id}/hub/items/${itemId}`, b),
  removeItem: (id: string, itemId: string) => request<unknown>('DELETE', `/projects/${id}/hub/items/${itemId}`),
  /** #5110 «Изучить сейчас»: файл — в память бота без ожидания */
  learnItem: (id: string, itemId: string) => request<{ queued: boolean }>('POST', `/projects/${id}/hub/items/${itemId}/learn`, {}),
  member: (id: string, userId: string, b: { roleTitle?: string; responsibility?: string }) =>
    request<unknown>('PATCH', `/projects/${id}/hub/members/${userId}`, b),
  decisions: (id: string, before?: string, limit = 20) =>
    request<{ items: HubDecision[]; total: number }>('GET', `/projects/${id}/hub/decisions?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`),
  run: (id: string, runId: string) =>
    request<{ run: HubRun; items: (HubItem & { removed?: boolean })[]; decisions: HubDecision[] }>('GET', `/projects/${id}/hub/runs/${runId}`),
  seen: (id: string, runId: string) => request<unknown>('POST', `/projects/${id}/hub/runs/${runId}/seen`),
  collect: (id: string) => request<{ run: HubRun; status: string }>('POST', `/projects/${id}/hub/librarian/run`),
  ask: (id: string, q: string) =>
    request<{ answer: string; citations: { title: string | null; link?: string | null; sourceType: string }[]; cached: boolean }>('POST', `/projects/${id}/hub/ask`, { q }),
};
