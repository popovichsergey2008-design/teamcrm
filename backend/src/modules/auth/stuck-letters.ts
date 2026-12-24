/**
 * #5530: письма застрявшим на регистрации — через 5 минут, пока человек ещё рядом.
 * Тексты — дословно из задачи. Письмо 1: не подтвердил почту. Письмо 2: вошёл, но не указал
 * имя и название пространства.
 */
import type { AuthLetter } from './auth-letters';

const SIGN = 'Евгения, команда Qevo';
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Простое письмо от человека, но с одной кнопкой посередине. */
function letterWithButton(subject: string, before: string[], button: { label: string; url: string }, after: string[]): AuthLetter {
  const p = (s: string) => `<p style="margin:0 0 14px">${esc(s)}</p>`;
  const html = '<!doctype html><html lang="ru"><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2430">'
    + before.map(p).join('')
    + `<p style="margin:0 0 18px"><a href="${esc(button.url)}" style="display:inline-block;padding:11px 22px;background:#0a6bb0;border-radius:8px;font-weight:600;color:#ffffff;text-decoration:none">${esc(button.label)}</a></p>`
    + after.map(p).join('')
    + '</body></html>';
  return { subject, text: [...before, `${button.label}: ${button.url}`, ...after].join('\n\n'), html };
}

/** Письмо 1: зарегистрировался и за 5 минут не подтвердил почту. */
export function stuckVerifyLetter(url: string): AuthLetter {
  return letterWithButton('Остался один шаг: подтвердите почту в Qevo', [
    'Здравствуйте! Это Евгения из команды Qevo. Вы зарегистрировались, осталось подтвердить почту: нажмите кнопку ниже. Без этого не получится пригласить коллег.',
  ], { label: 'Подтвердить и войти', url }, [
    'Подскажите, что-то было непонятно или помешало? Ответьте на это письмо, и я помогу.',
    'Когда будете в приложении, вопросы можно задавать QEVO-боту: он отвечает почти на всё. Если его ответа не хватит, пишите мне сюда.',
    SIGN,
  ]);
}

/** Письмо 2: подтвердил почту и вошёл, но за 5 минут не назвал себя и пространство. */
export function stuckSpaceLetter(url: string): AuthLetter {
  return letterWithButton('Помочь с пространством в Qevo?', [
    'Здравствуйте! Это Евгения из команды Qevo. Вы вошли в приложение, но пространство пока без названия. Подскажите, что было непонятно или помешало?',
    'Чтобы продолжить, войдите в Qevo, в окне «Давайте познакомимся» укажите своё имя и название пространства и нажмите «Продолжить». Название подойдёт любое, его потом можно поменять. Если окно не появилось, ответьте на это письмо, и я помогу.',
  ], { label: 'Открыть Qevo', url }, [
    'Если появятся вопросы, напишите QEVO-боту в приложении: он отвечает почти на всё. Если его ответа не хватит, пишите мне сюда.',
    SIGN,
  ]);
}
