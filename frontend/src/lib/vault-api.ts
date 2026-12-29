import { useEffect, useState } from 'react';
import { request } from './api';

/** #5682: раздел «Доступы». Запросы идут напрямую: ни в офлайн-очередь, ни в кэш пароли не попадают. */
export type Mark = 'corporate' | 'personal' | 'unknown';
export interface VPerson { id: string; name: string }
export interface VPerm { list: boolean; reveal: boolean; edit: boolean }
export interface VContact { id?: string; kind: 'email' | 'phone'; value: string; mark?: Mark; person?: VPerson | null; isPersonal?: boolean; personalUserId?: string | null }
export interface VItem {
  id: string; sectionId: string; service: string; url: string | null; login: string | null; contacts: VContact[]; hasPassword: boolean;
  passwordChangedAt: string | null; stale: boolean; risk: boolean; missing: boolean; owner: VPerson & { active: boolean }; users: VPerson[]; can: VPerm; note?: string | null;
  /** #5698: кто ушёл, зная пароль, — и его ещё не сменили */
  changeAfter?: string | null;
}
export interface VSection { id: string; name: string; code: string | null; can: VPerm; responsible: VPerson | null; canManage: boolean }
export interface VBoard { enabled: boolean; owner: boolean; canAddSection: boolean; strict: boolean; afterLeave: boolean; sections: VSection[]; items: VItem[] }
export interface VLog { id: string; itemId: string | null; itemName: string | null; userName: string; action: string; details: Record<string, unknown> | null; at: string }
export interface VGrant extends VPerm { userId: string | null; role: 'manager' | 'member' | null }
export interface VCompany { id: string; kind: 'domain' | 'email' | 'phone'; value: string; label: string | null }
export interface VInput {
  sectionId?: string; service?: string; url?: string | null; login?: string | null; password?: string | null; note?: string | null; ownerUserId?: string; userIds?: string[];
  contacts?: { kind: 'email' | 'phone'; value: string; isPersonal?: boolean; personalUserId?: string | null }[];
}
export interface VLeaveRow {
  id: string; service: string; owner: VPerson; isOwner: boolean; isUser: boolean; mail: boolean; phone: boolean; seenAt: string | null; actions: ('password' | 'email' | 'phone' | 'owner')[];
}

export const vaultApi = {
  nav: () => request<{ visible: boolean }>('GET', '/vault/nav'),
  board: () => request<VBoard>('GET', '/vault'),
  one: (id: string) => request<VItem>('GET', `/vault/items/${id}`),
  create: (b: VInput) => request<VItem>('POST', '/vault/items', b),
  update: (id: string, b: VInput) => request<VItem>('PATCH', `/vault/items/${id}`, b),
  remove: (id: string) => request('DELETE', `/vault/items/${id}`),
  reveal: (id: string, how: 'show' | 'copy') => request<{ password: string }>('POST', `/vault/items/${id}/reveal`, { how }),
  confirm: (b: { password?: string; code?: string }) => request('POST', '/vault/confirm', b),
  changed: (id: string) => request<VItem>('POST', `/vault/items/${id}/changed`),
  log: (id?: string, before?: string) => request<VLog[]>('GET', `/vault/${id ? `items/${id}/` : ''}log${before ? `?before=${before}` : ''}`),
  check: (contacts: VInput['contacts']) => request<({ mark: Mark; person: VPerson | null } | null)[]>('POST', '/vault/check', { contacts }),
  company: () => request<VCompany[]>('GET', '/vault/company'),
  addCompany: (b: { kind: VCompany['kind']; value: string; label?: string }) => request<VCompany[]>('POST', '/vault/company', b),
  delCompany: (id: string) => request<VCompany[]>('DELETE', `/vault/company/${id}`),
  addSection: (name: string) => request<{ id: string }>('POST', '/vault/sections', { name }),
  renameSection: (id: string, name: string) => request('PATCH', `/vault/sections/${id}`, { name }),
  delSection: (id: string) => request('DELETE', `/vault/sections/${id}`),
  grants: (id: string) => request<VGrant[]>('GET', `/vault/sections/${id}/grants`),
  setGrant: (id: string, b: { userId?: string; role?: string } & VPerm) => request<VGrant[]>('PUT', `/vault/sections/${id}/grants`, b),
  setResponsible: (id: string, userId: string | null) => request('PUT', `/vault/sections/${id}/responsible`, { userId }),
  leavePlan: (userId: string) => request<{ items: VLeaveRow[]; hidden: number }>('GET', `/vault/leave/${userId}`),
  leave: (userId: string, b: { owners: Record<string, string>; createTask: boolean }) =>
    request<{ tasks: { id: string; projectId: string }[]; taskError: string | null }>('POST', `/vault/leave/${userId}`, b),
};

/** Виден ли раздел: решает сервер. Не ответил — пункта в меню нет. */
export function useVaultVisible(key: string): boolean {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let live = true;
    setOn(false);
    vaultApi.nav().then((r) => { if (live) setOn(r.visible); }).catch(() => undefined);
    return () => { live = false; };
  }, [key]);
  return on;
}
