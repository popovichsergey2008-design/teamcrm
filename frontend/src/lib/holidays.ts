/**
 * Нерабочие праздничные дни России.
 *
 * Здесь только то, что закреплено в статье 112 ТК и не меняется от года к году.
 * ПЕРЕНОСОВ ЗДЕСЬ НЕТ И НЕ БУДЕТ: их правительство утверждает отдельным постановлением
 * на каждый год, и зашитая таблица переносов молча устарела бы — а «молча устарел»
 * для производственного календаря означает встречу, назначенную на выходной.
 *
 * Поэтому кнопка в настройках подставляет фиксированные даты, а перенесённые дни
 * владелец добавляет руками, сверившись с постановлением.
 */

import { IS_EN, weekOrder } from './locale';

export interface Holiday {
  /** YYYY-MM-DD */
  date: string;
  name: string;
}

/** Месяц (1–12), день и название — как в статье 112 ТК РФ. */
const FIXED: { month: number; day: number; name: string }[] = [
  { month: 1, day: 1, name: 'Новогодние каникулы' },
  { month: 1, day: 2, name: 'Новогодние каникулы' },
  { month: 1, day: 3, name: 'Новогодние каникулы' },
  { month: 1, day: 4, name: 'Новогодние каникулы' },
  { month: 1, day: 5, name: 'Новогодние каникулы' },
  { month: 1, day: 6, name: 'Новогодние каникулы' },
  { month: 1, day: 7, name: 'Рождество Христово' },
  { month: 1, day: 8, name: 'Новогодние каникулы' },
  { month: 2, day: 23, name: 'День защитника Отечества' },
  { month: 3, day: 8, name: 'Международный женский день' },
  { month: 5, day: 1, name: 'Праздник Весны и Труда' },
  { month: 5, day: 9, name: 'День Победы' },
  { month: 6, day: 12, name: 'День России' },
  { month: 11, day: 4, name: 'День народного единства' },
];

const pad = (n: number) => String(n).padStart(2, '0');

/** Нерабочие праздничные дни года. Даты собираем строкой, а не через Date: пояс тут ни при чём. */
export function ruHolidays(year: number): Holiday[] {
  return FIXED.map((h) => ({ date: `${year}-${pad(h.month)}-${pad(h.day)}`, name: h.name }));
}

/**
 * Федеральные праздники США (#5517 п. 9). Плавающие считаются правилом («четвёртый четверг ноября»),
 * фиксированные в выходной отмечаются в соседний будний день: суббота — в пятницу, воскресенье — в понедельник.
 */
export function usHolidays(year: number): Holiday[] {
  const iso = (d: Date) => d.toISOString().slice(0, 10);
  const fixed = (m: number, day: number) => {
    const d = new Date(Date.UTC(year, m - 1, day));
    const dow = d.getUTCDay();
    if (dow === 6) d.setUTCDate(day - 1);
    if (dow === 0) d.setUTCDate(day + 1);
    return iso(d);
  };
  const nth = (m: number, dow: number, n: number) => {
    const first = new Date(Date.UTC(year, m - 1, 1)).getUTCDay();
    return iso(new Date(Date.UTC(year, m - 1, 1 + ((dow - first + 7) % 7) + (n - 1) * 7)));
  };
  const lastMon = (m: number) => {
    const last = new Date(Date.UTC(year, m, 0));
    last.setUTCDate(last.getUTCDate() - ((last.getUTCDay() + 6) % 7));
    return iso(last);
  };
  return [
    { date: fixed(1, 1), name: "New Year's Day" },
    { date: nth(1, 1, 3), name: 'Martin Luther King Jr. Day' },
    { date: nth(2, 1, 3), name: "Presidents' Day" },
    { date: lastMon(5), name: 'Memorial Day' },
    { date: fixed(6, 19), name: 'Juneteenth' },
    { date: fixed(7, 4), name: 'Independence Day' },
    { date: nth(9, 1, 1), name: 'Labor Day' },
    { date: nth(10, 1, 2), name: 'Columbus Day' },
    { date: fixed(11, 11), name: 'Veterans Day' },
    { date: nth(11, 4, 4), name: 'Thanksgiving Day' },
    { date: fixed(12, 25), name: 'Christmas Day' },
  ];
}

/**
 * Добавить праздники к уже сохранённым.
 *
 * Существующие даты не трогаем: владелец мог внести перенесённые дни или свои
 * корпоративные выходные, и подстановка не должна их вытирать.
 */
export function mergeHolidays(current: string[], added: string[]): string[] {
  return [...new Set([...current, ...added])].sort();
}

/** «1 января 2026» — читаемо; ISO в списке настроек выглядит как отчёт машины. */
export function humanDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return iso;
  const months = ['января', 'февраля', 'марта', 'апреля', 'мая', 'июня',
    'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
  if (IS_EN) return new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
  return `${Number(m[3])} ${months[Number(m[2]) - 1]} ${m[1]}`;
}

/** Названия дней недели в порядке, принятом в стране: с понедельника. */
export const WEEK_DAYS: { value: number; short: string }[] = weekOrder([
  { value: 1, short: 'Пн' },
  { value: 2, short: 'Вт' },
  { value: 3, short: 'Ср' },
  { value: 4, short: 'Чт' },
  { value: 5, short: 'Пт' },
  { value: 6, short: 'Сб' },
  { value: 0, short: 'Вс' },
]);
