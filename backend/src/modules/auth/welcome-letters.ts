/**
 * #5443: письма новому пользователю от имени Евгении — живым текстом, как от человека, а не
 * сервисное уведомление. Тексты — дословно из задачи. Письмо 1 сразу после регистрации,
 * письмо 2 «Спасибо, что выбрали Qevo» (#5462) через сутки — тем, кто вошёл и что-то сделал.
 */
import type { AuthLetter } from './auth-letters';

/** Имя отправителя (адрес — общий ящик отправки, ответы — в ящик Евгении, если он задан). */
export const WELCOME_FROM_NAME = 'Евгения Попкова, Qevo';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Только имя: «Сергей Попович» → «Сергей»; служебные и пустые имена — без обращения. */
export function firstName(full: string | null | undefined, email?: string | null): string {
  // #5592 п. 8: имени человек ещё не указал — в профиле стоит начало адреса, это не имя
  if (email && String(full ?? '').trim().toLowerCase() === email.split('@')[0].trim().toLowerCase()) return '';
  const n = String(full ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[\p{L}-]{2,30}$/u.test(n) ? n : '';
}

const A = 'Если появятся вопросы, смело задавайте их QEVO-боту прямо в приложении, он ответит сразу. Если ответ не подойдёт, напишите нам в чат поддержки в приложении, при необходимости созвонимся и всё покажем.';
const B = 'И ещё: если чего-то не хватает или хочется, чтобы что-то работало иначе, напишите. Мы с удовольствием выслушаем и постараемся доработать сервис под ваши задачи.';
/** #5461 п. 2: строка про Telegram — текст из задачи, ссылка ведёт в профиль, к «Открыть бота». */
const TG = 'Подключите Telegram, и сюда будут приходить задачи, напоминания и подготовка к встречам: https://app.qevo.one/profile';
const SIGN = 'Евгения, команда Qevo';

export function plainLetter(subject: string, paragraphs: string[]): AuthLetter {
  const html = `<!doctype html><html lang="ru"><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2430">`
    + paragraphs.map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`).join('')
    + `</body></html>`;
  return { subject, text: paragraphs.join('\n\n'), html };
}

/** Письмо 1. Тема: «Добро пожаловать в Qevo». */
export function welcomeLetter(name: string | null | undefined, email?: string | null): AuthLetter {
  const n = firstName(name, email);
  return plainLetter('Добро пожаловать в Qevo', [
    `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Меня зовут Евгения, я из команды Qevo. Спасибо, что зарегистрировались, рады видеть вас.`,
    A, TG, B, SIGN,
  ]);
}

/** Что человек уже сделал в Qevo — по правде, для первой строки письма «Спасибо, что выбрали Qevo». */
export interface DoneFacts { workspace: string | null; firstTask: boolean; invited: boolean }

/** «создали пространство «Название» и поставили первую задачу» — только то, что было на самом деле. */
export function doneText(f: DoneFacts): string {
  const ws = String(f.workspace ?? '').trim();
  const space = ws ? `пространство «${ws}»` : 'пространство';
  if (f.invited && f.firstTask) return `создали ${space}, поставили первую задачу и пригласили коллег`;
  if (f.invited) return `пригласили коллег в ${space}`;
  if (f.firstTask) return `создали ${space} и поставили первую задачу`;
  return `создали ${space}`;
}

/**
 * Письмо 2. Тема: «Спасибо, что выбрали Qevo» (#5462: вместо «Как вам Qevo?» — эту фразу
 * Борис решил не писать никогда). Только тем, кто вошёл и уже что-то сделал.
 */
export function thanksLetter(name: string | null | undefined, facts: DoneFacts, email?: string | null): AuthLetter {
  const n = firstName(name, email);
  return plainLetter('Спасибо, что выбрали Qevo', [
    `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Меня зовут Евгения, я из команды Qevo. Вижу, вы уже ${doneText(facts)}. Спасибо, что выбрали нас!`,
    'Если появятся вопросы или пожелания, которые сделают вашу работу в Qevo лучше, просто ответьте на это письмо. Или давайте созвонимся: ответьте, и подберём удобное время, а вы расскажете, что нам исправить и улучшить, чтобы вам было удобно, комфортно и эффективно работать в нашем приложении.',
    SIGN,
  ]);
}
