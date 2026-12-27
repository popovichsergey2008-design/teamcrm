// i18n: keep
/**
 * #5545: письма владельцу пространства о конце пробного периода — за 2 дня (Письмо 1) и на
 * следующий день после конца, если оплаты нет (Письмо 2). Тексты — дословно из задачи.
 * Когда отправлять — чистая функция: время и факты приходят снаружи.
 */
import type { AuthLetter } from './auth-letters';
import { letterUrl, plainLetter } from './letter-kit';
import { firstName } from './welcome-letters';

export type TrialStep = 1 | 2;
const DAY = 86_400_000;
const SIGN = 'Евгения, команда Qevo';
const BOT = 'Если появятся вопросы, напишите QEVO-боту в приложении: он отвечает почти на всё. Если его ответа не хватит, пишите мне сюда.';

/** Русские письма включены, пока не выключат; английские — только по явному «on» (нет оплаты картой). */
export const trialLettersOn = (env: NodeJS.ProcessEnv = process.env): boolean =>
  (env.APP_LOCALE === 'en' ? env.TRIAL_LETTERS === 'on' : env.TRIAL_LETTERS !== 'off');

/** Письмо 1 — от 2 суток до 1,5: позже «через 2 дня» было бы неправдой. Письмо 2 — на 2-е и 3-и сутки после конца. */
export function trialStep(endsAt: Date, now: Date): TrialStep | null {
  const left = endsAt.getTime() - now.getTime();
  if (left <= 2 * DAY && left > 1.5 * DAY) return 1;
  if (left <= -DAY && left > -3 * DAY) return 2;
  return null;
}

/** Ключ письма: с датой конца — продлили пробный, и оба письма считаются заново. */
export const trialKey = (step: TrialStep, accountId: string, tenantId: string, endsAt: Date): string =>
  `trial-${step}:${accountId}:${tenantId}:${endsAt.toISOString().slice(0, 10)}`;

function dayOf(d: Date, tz: string | null): string {
  const f = (timeZone: string) => d.toLocaleDateString('ru-RU', { day: 'numeric', month: 'long', timeZone });
  try { return f(tz || 'Europe/Moscow'); } catch { return f('Europe/Moscow'); }
}

export function trialLetter(step: TrialStep, name: string | null | undefined, endsAt: Date, tz: string | null): AuthLetter {
  const n = firstName(name);
  const hi = n ? `Здравствуйте, ${n}!` : 'Здравствуйте!';
  if (step === 1) return plainLetter('Через 2 дня закончится пробный период Qevo', [
    `${hi} Это Евгения из команды Qevo. ${dayOf(endsAt, tz)} закончится ваш бесплатный пробный период.`,
    'Всё, что вы сделали в Qevo, сохранится. Без оплаты пространство через некоторое время перейдёт в режим «только чтение»: смотреть можно, менять нельзя. После оплаты всё снова заработает.',
    'Тариф один, в нём все функции: 449 ₽ за человека в месяц, а при оплате сразу за год 399 ₽ за человека в месяц. Оплатить может владелец пространства: «Ещё», «Личный кабинет», «Тариф и оплата».',
    'Если что-то не подошло или вы не успели попробовать, просто ответьте на это письмо, и я помогу.',
    BOT, { label: 'Выбрать тариф', url: letterUrl('billing') }, SIGN,
  ]);
  return plainLetter('Пробный период Qevo закончился', [
    `${hi} Это Евгения из команды Qevo. Ваш пробный период закончился, все данные на месте.`,
    'Напишите, пожалуйста, в одну строку: чего вам не хватило в Qevo или что было неудобно? По таким ответам мы решаем, что доработать.',
    'Если хотите продолжить, оплата в приложении: «Ещё», «Личный кабинет», «Тариф и оплата». Если не получится оплатить, ответьте на это письмо, и я помогу.',
    BOT, { label: 'Выбрать тариф', url: letterUrl('billing') }, SIGN,
  ]);
}
