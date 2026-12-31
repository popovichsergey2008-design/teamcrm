/**
 * #5740: письмо «Подключите Telegram» тем, кто назвал пространство и не подключил бота.
 * Текст — дословно из задачи. «Кому и когда» — чистая функция: факты и время приходят снаружи.
 */
import type { AuthLetter } from './auth-letters';
import { letterUrl, plainLetter } from './letter-kit';
import { firstName } from './welcome-letters';

export const TG_INVITE_KEY = 'tg_invite';
/** Выключатель в консоли владельца («Путь регистраций»); at — когда включили впервые. */
export interface TgInviteSetting { on: boolean; at: string | null }
export const TG_INVITE_OFF: TgInviteSetting = { on: false, at: null };

export function tgInviteLetter(name: string | null | undefined, email?: string | null): AuthLetter {
  const n = firstName(name, email);
  return plainLetter('Подключите Telegram, чтобы узнавать о новых задачах в Qevo', [
    `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Это Евгения из команды Qevo.`,
    'Подключите Telegram-бота Qevo. Новые сообщения и задачи из Qevo будут приходить вам в Telegram, чтобы вы узнавали о них, даже когда вы не за компьютером.',
    'Вы тоже можете писать боту. Отправьте ему текст или голосовое сообщение, например «завтра в 15:00 позвонить подрядчику», и он предложит создать задачу.',
    { label: 'Подключить Telegram', url: letterUrl('telegram') },
    'После подключения мы увидим ваше имя и ник в Telegram. Там же пришлём несколько советов по работе в Qevo и спросим, что нам доработать для вас. Бота можно отключить в любой момент.',
    'Если появятся вопросы, спросите QEVO-бота в приложении. Он ответит практически на все. Если этого не хватит, просто ответьте на это письмо. Я помогу.',
    'Евгения, команда Qevo',
  ]);
}

const DAY = 86_400_000;

export interface InviteFacts {
  /** Когда человек назвал пространство. */
  namedAt: Date;
  /** Когда приглашение включили: назвавшие раньше получают одно письмо, без повтора. */
  startedAt: Date;
  firstAt: Date | null;
  secondAt: Date | null;
  /** Последнее другое письмо Qevo и конец пробного: в один день два письма не шлём. */
  otherToday: boolean;
  trialEndsAt: Date | null;
  /** Час по часам человека. */
  hour: number;
}

/** Какое письмо отправить сейчас: 1, 2 или ничего. */
export function inviteStep(f: InviteFacts, now: Date): 1 | 2 | null {
  // рабочее время: приглашение не срочное, ночью ему делать нечего
  if (f.hour < 9 || f.hour >= 20 || f.otherToday) return null;
  // письма о конце пробного привязаны ко дню — уступаем им место
  const left = f.trialEndsAt ? f.trialEndsAt.getTime() - now.getTime() : null;
  if (left !== null && left > -3 * DAY && left < 3 * DAY) return null;
  if (!f.firstAt) return now.getTime() - f.namedAt.getTime() >= 2 * DAY ? 1 : null;
  if (f.secondAt || f.namedAt < f.startedAt) return null;
  return now.getTime() - f.firstAt.getTime() >= 7 * DAY ? 2 : null;
}
