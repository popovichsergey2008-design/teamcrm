import { useEffect, useState } from 'react';
import { api } from './api';
import type { Sphere } from '../components/welcome/phrase';

/**
 * #5594: знакомство новичка на три шага — задача, проект, коллега. Где остановился и что
 * ответил, лежит в ui_prefs.welcome.start: обновил страницу или вошёл с телефона — дальше с
 * того же места. `start` нет — знакомство не начато или уже пройдено.
 */
export interface NewbieState {
  step: 2 | 3;
  taskId: string;
  title: string;
  projectId: string;
  projectName: string;
  /** Проект собрали мы — после приглашения коллег добавим в него «На проверке». */
  ours?: boolean;
  sphere?: Sphere;
  sphereText?: string;
}

let start: NewbieState | null = null;
let seeded: string | null = null;
const subs = new Set<(s: NewbieState | null) => void>();

const ok = (raw: unknown): raw is NewbieState => {
  const s = raw as NewbieState | null;
  return !!s && typeof s === 'object' && (s.step === 2 || s.step === 3) && !!s.taskId && !!s.projectId;
};

/** `welcome` undefined — настройки человека ещё не пришли. */
export function seedNewbieStart(userId: string | null, welcome: { start?: unknown } | undefined): void {
  if (!userId || !welcome || seeded === userId) return;
  seeded = userId;
  start = ok(welcome.start) ? welcome.start : null;
}

/** Часть ui_prefs.welcome про знакомство: сервер сливает настройки только верхним уровнем. */
export const startPart = (): { start?: NewbieState } => (start ? { start } : {});

export function saveNewbieStart(next: NewbieState | null): void {
  start = next;
  subs.forEach((f) => f(next));
  void api.saveUiPrefs({ welcome: { done: true, ...startPart() } }).catch(() => undefined);
}

export function useNewbieStart(): NewbieState | null {
  const [s, set] = useState(start);
  useEffect(() => { subs.add(set); set(start); return () => { subs.delete(set); }; }, []);
  return s;
}
