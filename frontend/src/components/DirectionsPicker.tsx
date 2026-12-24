import { useEffect, useState } from 'react';
import { request } from '../lib/api';

/**
 * Направления задачи — галочками (задача #1295): для кого работа. Несколько сразу. Коды те же,
 * что у людей в «Команде», поэтому по ним подбирается исполнитель.
 *
 * #5594: список — свой у компании: у стройки сметы и монтаж, а не «бэкенд»; своё можно
 * вписать в «Команда → Структура». До ответа сервера и без сети — общий список.
 */
export type Direction = { code: string; label: string };
const BASE: Direction[] = [
  { code: 'backend', label: 'Бэкенд' }, { code: 'frontend', label: 'Фронтенд' }, { code: 'content', label: 'Контент' },
  { code: 'design', label: 'Дизайн' }, { code: 'qa', label: 'Тестирование' }, { code: 'analytics', label: 'Аналитика' },
];
const EXTRA: Record<string, string> = { fullstack: 'Фулстек', other: 'Другое', estimates: 'Сметы', purchasing: 'Закупки', installation: 'Монтаж', acceptance: 'Приёмка', sales: 'Продажи', marketing: 'Маркетинг', finance: 'Финансы', clients: 'Работа с клиентами' };

let list: Direction[] | null = null;
let asked: Promise<void> | null = null;
const subs = new Set<() => void>();
/** Список поменяли («Своё направление») — перечитать везде. */
export function reloadDirections(): Promise<void> {
  asked = request<Direction[]>('GET', '/org/directions')
    .then((r) => { if (r.length) { list = r; subs.forEach((f) => f()); } })
    .catch(() => { asked = null; });
  return asked;
}

export const directionLabel = (code: string): string =>
  [...(list ?? []), ...BASE].find((d) => d.code === code)?.label ?? (code.startsWith('own:') ? code.slice(4) : EXTRA[code] ?? code);

/** Направления компании; уже отмеченные, но не из списка, остаются видны — иначе их не снять. */
export function useDirections(chosen: string[] = []): Direction[] {
  const [, tick] = useState(0);
  useEffect(() => {
    const f = () => tick((n) => n + 1);
    subs.add(f);
    if (!asked) void reloadDirections();
    return () => { subs.delete(f); };
  }, []);
  const now = list ?? BASE;
  return [...now, ...chosen.filter((c) => !now.some((d) => d.code === c)).map((code) => ({ code, label: directionLabel(code) }))];
}

export function DirectionsPicker({ value, onChange, disabled, auto }: {
  value: string[];
  onChange: (next: string[]) => void;
  disabled?: boolean;
  /** Отмечено автоматически по тексту — подписываем, чтобы человек видел и мог поправить. */
  auto?: boolean;
}) {
  return (
    <div className="field">
      <label>
        Направления{auto && value.length > 0 && <span className="dim directions-auto"> · отмечено по тексту</span>}
      </label>
      <DirectionChips value={value} onChange={onChange} disabled={disabled} label="Направления задачи" />
    </div>
  );
}

export function DirectionChips({ value, onChange, disabled, label }: { value: string[]; onChange: (next: string[]) => void; disabled?: boolean; label: string }) {
  const all = useDirections(value);
  return (
    <div className="directions-picker" role="group" aria-label={label}>
      {all.map((d) => {
        const on = value.includes(d.code);
        return (
          <label key={d.code} className={`directions-chip${on ? ' on' : ''}`}>
            <input type="checkbox" checked={on} disabled={disabled} onChange={() => onChange(on ? value.filter((x) => x !== d.code) : [...value, d.code])} />
            {d.label}
          </label>
        );
      })}
    </div>
  );
}
