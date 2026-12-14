import { tokens } from './api';

/*
  #4832 (14.12): «Пропущенные» жили в памяти вкладки — в одной вкладке колокольчик
  с 15, в другой пусто, а прочитанное в третьей оставалось в первых двух. Теперь
  список один на браузер и человека: лежит в localStorage, вкладки узнают о
  переменах через событие `storage`.
*/
const PREFIX = 'qevo.toasts.missed.';
/** Старше трёх дней — уже не «пропущенное», а история: она во «Входящих». */
const KEEP_MS = 3 * 24 * 3600_000;

interface Stored { id: number; at?: number; title: string; body: string; section?: string; chatId?: string; threadId?: string; inboxId?: string; conversationId?: string }

/** Чей список: человек и пространство из токена — у другого входа в этом браузере свой. */
function owner(): string {
  try {
    const t = tokens.access;
    if (!t) return 'anon';
    const p = JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))) as { sub?: string; tenantId?: string };
    return `${p.tenantId ?? ''}.${p.sub ?? ''}`;
  } catch {
    return 'anon';
  }
}

export function missedKey(): string {
  return PREFIX + owner();
}

/** Одно и то же уведомление, пойманное двумя вкладками, — одна строка. */
export function toastKey(t: Stored): string {
  return [t.section ?? 'chat', t.chatId ?? '', t.threadId ?? '', t.inboxId ?? '', t.conversationId ?? '', t.title, t.body].join('|');
}

export function loadMissed<T extends Stored>(): T[] {
  try {
    const raw = localStorage.getItem(missedKey());
    if (!raw) return [];
    const list = JSON.parse(raw) as T[];
    const since = Date.now() - KEEP_MS;
    return Array.isArray(list) ? list.filter((t) => t && typeof t.id === 'number' && (t.at ?? 0) >= since) : [];
  } catch {
    return [];
  }
}

export function saveMissed(list: Stored[]): void {
  try {
    const key = missedKey();
    const next = JSON.stringify(list);
    if ((localStorage.getItem(key) ?? '[]') === next) return; // без пустых событий соседям
    if (list.length) localStorage.setItem(key, next);
    else localStorage.removeItem(key);
  } catch { /* хранилище недоступно — список останется в этой вкладке */ }
}
