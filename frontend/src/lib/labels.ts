import { wall } from './app-tz';
import type { RoleCode } from '../types';

/** Русские подписи уровней доступа (RBAC-роли). */
const ROLE_LABELS: Record<string, string> = {
  owner: 'Владелец',
  manager: 'Руководитель',
  member: 'Сотрудник',
  client: 'Клиент',
};

export function roleLabel(code?: string | null): string {
  if (!code) return '';
  return ROLE_LABELS[code] ?? code;
}

/** Роли, назначаемые в команде (client выдаётся отдельно, через портал). */
export const ASSIGNABLE_ROLES: { value: RoleCode; label: string }[] = [
  { value: 'owner', label: ROLE_LABELS.owner },
  { value: 'manager', label: ROLE_LABELS.manager },
  { value: 'member', label: ROLE_LABELS.member },
];

/**
 * Плашка приоритета для карточки. «Обычный» не показываем — иначе доска
 * зарастает одинаковыми плашками и выделять становится нечего.
 */
export function priorityBadge(priority?: string | null): { text: string; cls: string; label: string; tone: BadgeTone } | null {
  switch (priority) {
    case 'urgent': return { text: '🔥 срочно', cls: 'badge badge-danger', label: 'срочно', tone: 'danger' };
    case 'high': return { text: '↑ высокий', cls: 'badge badge-warn', label: 'высокий', tone: 'warn' };
    case 'low': return { text: '↓ низкий', cls: 'badge badge-muted', label: 'низкий', tone: 'neutral' };
    default: return null;
  }
}

const DAY_MS = 86_400_000;

/**
 * Плашка срока: дата + цвет по близости. Закрытую задачу не подсвечиваем —
 * просроченность у сделанной работы уже ничего не меняет.
 */
/** Тон плашки нового интерфейса (ТЗ-15): смысл, а не цвет — цвет даёт тема. */
export type BadgeTone = 'neutral' | 'warn' | 'danger';

export function deadlineBadge(deadlineAt?: string | null, closed = false, paused = false): { text: string; cls: string; title: string; label: string; tone: BadgeTone } | null {
  if (!deadlineAt) return null;
  const due = new Date(deadlineAt);
  if (Number.isNaN(due.getTime())) return null;

  const today = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((startOfDay(wall(due)) - startOfDay(wall(today))) / DAY_MS);

  const sameYear = wall(due).getFullYear() === wall(today).getFullYear();
  // #5432 п. 6, 9: один формат даты на всех карточках — «15 дек», как на доске; год — только если не этот
  const date = due.toLocaleDateString('ru-RU', sameYear ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: '2-digit' }).replace('.', '').replace(/ г\.?$/, '');
  const title = `Срок: ${due.toLocaleDateString('ru-RU')}`;

  if (closed) return { text: `⏰ ${date}`, cls: 'badge badge-muted', title, label: date, tone: 'neutral' };
  // ТЗ-30: работа сдана на проверку — срок задачи прошёл, но это не просрочка исполнителя
  if (paused && days < 0) return { text: `⏰ ${date} · на проверке`, cls: 'badge badge-warn', title: `${title} — срок задачи прошёл; исполнитель сдал работу, задержка на проверке`, label: `${date} · на проверке`, tone: 'warn' };
  if (days < 0) return { text: `⏰ ${date} · просрочено`, cls: 'badge badge-danger', title: `${title} — просрочено на ${-days} дн.`, label: `${date} · просрочено`, tone: 'danger' };
  // #4798 §2: красный — только просрочка; «сегодня» — предупреждение, со временем, если оно задано
  const hm = wall(due).getHours() || wall(due).getMinutes() ? due.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' }) : '';
  if (days === 0) return { text: `⏰ сегодня${hm ? `, ${hm}` : ''}`, cls: 'badge badge-warn', title, label: `сегодня${hm ? `, ${hm}` : ''}`, tone: 'warn' };
  // #5592 п. 6: время — и у завтрашних, как на доске
  if (days === 1) return { text: `⏰ завтра${hm ? `, ${hm}` : ''}`, cls: 'badge badge-warn', title, label: `завтра${hm ? `, ${hm}` : ''}`, tone: 'warn' };
  if (days <= 3) return { text: `⏰ ${date}`, cls: 'badge badge-warn', title: `${title} — через ${days} дн.`, label: date, tone: 'warn' };
  return { text: `⏰ ${date}`, cls: 'badge badge-muted', title, label: date, tone: 'neutral' };
}

/**
 * Читаемый текст на произвольном цвете метки.
 *
 * Цвета меток приезжают из YouGile, а там палитра пастельная: белым по
 * «#ffd43b» получалось 1.4:1 — надпись пропадала целиком. Считаем яркость
 * фона по WCAG и выбираем чёрный или белый — тот, что даёт больший контраст.
 */
export function labelTextColor(bg?: string | null): string {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((bg ?? '').trim());
  if (!m) return '#ffffff';
  const hex = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  const chan = (i: number) => {
    const c = parseInt(hex.slice(i * 2, i * 2 + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const lum = 0.2126 * chan(0) + 0.7152 * chan(1) + 0.0722 * chan(2);
  // порог там, где контраст с белым сравнивается с контрастом с чёрным
  return lum > 0.179 ? '#141a26' : '#ffffff';
}
