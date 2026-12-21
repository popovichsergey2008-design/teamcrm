/**
 * #5443: письма новому пользователю от имени Евгении — живым текстом, как от человека, а не
 * сервисное уведомление. Тексты — дословно из задачи. Письмо 1 сразу после регистрации,
 * письмо 2 через сутки, если в пространстве так и остался один владелец.
 */
import type { AuthLetter } from './auth-letters';

/** Имя отправителя (адрес — общий ящик отправки, ответы — в ящик Евгении, если он задан). */
export const WELCOME_FROM_NAME = 'Евгения Попкова, Qevo';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Только имя: «Сергей Попович» → «Сергей»; служебные и пустые имена — без обращения. */
export function firstName(full: string | null | undefined): string {
  const n = String(full ?? '').trim().split(/\s+/)[0] ?? '';
  return /^[\p{L}-]{2,30}$/u.test(n) ? n : '';
}

const A = 'Если появятся вопросы, смело задавайте их QEVO-боту прямо в приложении, он ответит сразу. Если ответ не подойдёт, напишите нам в чат поддержки в приложении, при необходимости созвонимся и всё покажем.';
const B = 'И ещё: если чего-то не хватает или хочется, чтобы что-то работало иначе, напишите. Мы с удовольствием выслушаем и постараемся доработать сервис под ваши задачи.';
const SIGN = 'Евгения, команда Qevo';

function letter(subject: string, paragraphs: string[]): AuthLetter {
  const html = `<!doctype html><html lang="ru"><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2430">`
    + paragraphs.map((p) => `<p style="margin:0 0 14px">${esc(p)}</p>`).join('')
    + `</body></html>`;
  return { subject, text: paragraphs.join('\n\n'), html };
}

/** Письмо 1. Тема: «Добро пожаловать в Qevo». */
export function welcomeLetter(name: string | null | undefined): AuthLetter {
  const n = firstName(name);
  return letter('Добро пожаловать в Qevo', [
    `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Меня зовут Евгения, я из команды Qevo. Спасибо, что зарегистрировались, рады видеть вас.`,
    A, B, SIGN,
  ]);
}

/** Письмо 2. Тема: «Как вам Qevo?». */
export function howIsItLetter(name: string | null | undefined, workspace: string | null | undefined): AuthLetter {
  const n = firstName(name);
  const ws = String(workspace ?? '').trim();
  return letter('Как вам Qevo?', [
    `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Это Евгения из команды Qevo.${ws ? ` Вижу, вы уже создали пространство «${ws}».` : ''} Всё ли понятно? Qevo лучше всего раскрывается, когда в пространстве есть коллеги: пригласите хотя бы одного через Настройки → Участники, и ИИ начнёт собирать итоги переписки и созвонов.`,
    A, B, SIGN,
  ]);
}
