/**
 * #5669, #5670: письмо «как от человека» с одной кнопкой и адреса, куда она ведёт.
 * Кнопка — часть текста: где стоит в списке, там и окажется в письме.
 */
import type { AuthLetter } from './auth-letters';

export interface LetterButton { label: string; url: string }
export type LetterPart = string | LetterButton;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** Разделы, которые открывают кнопки. Не вошёл — приложение покажет вход и после него останется на этом адресе. */
export const LETTER_PATH = {
  /** окно «Давайте познакомимся» само встаёт поверх любого раздела, пока пространство не названо */
  names: '/focus',
  newTask: '/projects?new=task',
  projects: '/projects',
  bot: '/chat/qevobot',
  /** #5740: окно «Подключить Telegram» сразу после входа */
  telegram: '/focus?connect=telegram',
  tasks: '/tasks',
  login: '/login',
  billing: '/settings/billing',
  /** «Интеграции» сразу на вкладке «ИИ (ключи и модель)» */
  aiKeys: '/settings/integrations?tab=ai',
} as const;

/** Адрес приложения этой версии: app.qevo.one или web.qevo.app (APP_BASE_URL у каждой свой). */
export const letterUrl = (to: keyof typeof LETTER_PATH): string =>
  String(process.env.APP_BASE_URL || 'https://app.qevo.one').replace(/\/+$/, '') + LETTER_PATH[to];

export function plainLetter(subject: string, parts: LetterPart[], lang: 'ru' | 'en' = 'ru'): AuthLetter {
  const html = `<!doctype html><html lang="${lang}"><body style="margin:0;padding:24px;background:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.55;color:#1f2430">`
    + parts.map((p) => (typeof p === 'string'
      ? `<p style="margin:0 0 14px">${esc(p)}</p>`
      : `<p style="margin:0 0 18px"><a href="${esc(p.url)}" style="display:inline-block;padding:11px 22px;background:#0a6bb0;border-radius:8px;font-weight:600;color:#ffffff;text-decoration:none">${esc(p.label)}</a></p>`)).join('')
    + '</body></html>';
  return { subject, text: parts.map((p) => (typeof p === 'string' ? p : `${p.label}: ${p.url}`)).join('\n\n'), html };
}
