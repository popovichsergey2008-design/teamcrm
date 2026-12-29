import type { AuthLetter } from '../auth/auth-letters';
import { letterUrl, plainLetter } from '../auth/letter-kit';
import { firstName } from '../auth/welcome-letters';

/** #5705: израсходовано 90 % лимита ИИ. Текст — дословно из задачи; кнопка открывает вкладку с ключом Kimi. */
export function limit90Letter(p: { name: string | null; email: string; space: string; used: string; limit: string }): AuthLetter {
  const n = firstName(p.name, p.email);
  return plainLetter('Лимит ИИ в Qevo почти закончился', [
    n ? `Здравствуйте, ${n}!` : 'Здравствуйте!',
    `В пространстве «${p.space}» израсходовано ${p.used} из ${p.limit} токенов ИИ за этот месяц. Когда лимит закончится, ИИ и расшифровка созвонов остановятся до 1-го числа. Задачи, чаты и созвоны будут работать как обычно.`,
    'Чтобы ИИ не остановился, подключите свой ключ Kimi и пополните счёт в Kimi, например на 10 $. Оплата идёт напрямую Kimi.',
    { label: 'Подключить ключ', url: letterUrl('aiKeys') },
    'Если появятся вопросы, напишите QEVO-боту в приложении: он отвечает почти на всё. Если его ответа не хватит, ответьте на это письмо.',
    'Команда Qevo',
  ]);
}
