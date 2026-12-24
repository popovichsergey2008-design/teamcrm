import { useEffect, useState } from 'react';
import { api } from './api';

/**
 * #5325 / #5326: новичок — в пространстве ещё нет ни одной задачи (шаг «task» пути настройки
 * не пройден). Пока так, первый экран — один блок QEVO-бота «Создать первую задачу», а слайды
 * приветствия и обучение ждут: они показываются после первой задачи, а не поверх неё.
 *
 * Состояние одно на вкладку: «Фокус дня» и приветствие спрашивают сервер одним запросом.
 */
let cached: Promise<boolean> | null = null;
let value: boolean | null = null;
const subs = new Set<(v: boolean) => void>();

function load(): Promise<boolean> {
  cached ??= api.onboarding()
    .then((v) => !v.completed && v.steps.some((s) => s.key === 'task' && !s.done))
    .catch(() => false)
    .then((v) => { value = v; subs.forEach((f) => f(v)); return v; });
  return cached;
}

/** null — ещё не знаем (обучение ждёт), true — новичок, false — обычный экран. */
export function useNewbie(enabled = true): boolean | null {
  const [v, setV] = useState<boolean | null>(enabled ? value : false);
  useEffect(() => {
    if (!enabled) { setV(false); return undefined; }
    subs.add(setV);
    void load().then(setV);
    return () => { subs.delete(setV); };
  }, [enabled]);
  return v;
}

// задачу создали любым путём (форма, бот, доска) — новичок больше не новичок
if (typeof window !== 'undefined') window.addEventListener('qevo:task-created', () => { if (value) newbieDone(); });

/**
 * #5591: первую задачу поставили в этом сеансе. Обучение поверх неё сегодня не начинается —
 * человек смотрит на свою задачу; подсказки придут при следующем входе.
 */
let fresh = false;
export const firstTaskFresh = (): boolean => fresh;

/** Первая задача создана — экран становится обычным, приветствие и обучение могут идти. */
export function newbieDone(): void {
  if (value !== false) fresh = true;
  value = false;
  cached = Promise.resolve(false);
  subs.forEach((f) => f(false));
}
