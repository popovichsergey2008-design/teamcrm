/**
 * #5497: письма новым клиентам «Что доработать» (А), «Один вопрос» (Б) и «Что помешало» (В).
 * Тексты — дословно из задачи. Правила «что и когда» — чистая функция: время и факты приходят снаружи.
 */
import type { AuthLetter } from './auth-letters';
import { letterUrl, plainLetter } from './letter-kit';
import { firstName } from './welcome-letters';

export type CareStep = 'a' | 'b' | 'c';

export const CARE_FROM_NAME = 'Евгения, Qevo';
/** Ответы — сюда, пока нет корпоративного ящика (#5436); задан WELCOME_REPLY_TO — в него. */
export const CARE_REPLY_TO = 'qevo.app@gmail.com';

/** Куда приходит ответ человека на письма Евгении. */
export function careReplyTo(): string {
  const v = String(process.env.WELCOME_REPLY_TO ?? '').trim();
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v) ? v : CARE_REPLY_TO;
}

const SIGN = 'Евгения, команда Qevo';

export function careLetter(step: CareStep, name: string | null | undefined): AuthLetter {
  const n = firstName(name);
  const hi = n ? `Здравствуйте, ${n}!` : 'Здравствуйте!';
  if (step === 'a') return plainLetter('Что доработать в Qevo для вас?', [
    `${hi} Это Евгения из команды Qevo. Вы с нами уже несколько дней, спасибо, что выбрали нас.`,
    'Напишите, пожалуйста, что бы вы изменили, добавили или исправили в Qevo. Пригодится любая мелочь. Каждое пожелание разберём и, что сможем, сделаем, чтобы вам было удобнее работать.',
    'Если удобнее переписываться в Telegram или WhatsApp, ответьте ником или номером.',
    { label: 'Спросить QEVO-бота', url: letterUrl('bot') }, SIGN,
  ]);
  if (step === 'b') return plainLetter('Один короткий вопрос от Qevo', [
    `${hi} Это снова Евгения из Qevo. Один короткий вопрос: что в Qevo вам пригодилось больше всего, а чем вы не пользуетесь и почему?`,
    'Даже ответ в одну строку очень поможет: по таким ответам мы решаем, что доработать в первую очередь.',
    { label: 'Открыть мои задачи', url: letterUrl('tasks') }, SIGN,
  ]);
  return plainLetter('Что помешало начать работу в Qevo?', [
    `${hi} Это Евгения из команды Qevo. Вы регистрировались у нас, но, похоже, так и не зашли в приложение.`,
    'Подскажите, пожалуйста, что помешало? Не пришло письмо или что-то было непонятно? Ответ в одну строку поможет нам сделать вход проще, а если нужна помощь, покажем всё сами. Вход здесь: app.qevo.one',
    'Если проще обсудить в Telegram или WhatsApp, пришлите ник или номер.',
    { label: 'Войти в Qevo', url: letterUrl('login') }, SIGN,
  ]);
}

export interface CareFacts {
  signupAt: Date;
  firstLoginAt: Date | null;
  /** поставленные письма (в очереди, отправленные, с ошибкой): повторно не ставим */
  steps: CareStep[];
  /** когда письмо А действительно ушло */
  aSentAt: Date | null;
  /** последнее наше письмо, кроме писем первых суток и смены пароля */
  lastLetterAt: Date | null;
  /** бот уже спросил, чего не хватает (Т3 или Т6) / что пригодилось и что мешает (Т4) */
  botAskedImprove: boolean;
  botAskedUseful: boolean;
}

const DAY = 86_400_000;
/** После долгого простоя письмо «вы с нами несколько дней» через месяц уже неуместно. */
const LATE = 14 * DAY;

export function nextCareLetter(f: CareFacts, now: Date): CareStep | null {
  const since = (d: Date) => now.getTime() - d.getTime();
  if (f.lastLetterAt && since(f.lastLetterAt) < 3 * DAY) return null;
  const due = (from: Date, days: number) => since(from) >= days * DAY && since(from) < days * DAY + LATE;
  if (!f.firstLoginAt) return !f.steps.includes('c') && due(f.signupAt, 3) ? 'c' : null;
  if (!f.steps.includes('a')) return !f.botAskedImprove && due(f.firstLoginAt, 4) ? 'a' : null;
  if (!f.steps.includes('b')) return f.aSentAt && !f.botAskedUseful && due(f.aSentAt, 4) ? 'b' : null;
  return null;
}
