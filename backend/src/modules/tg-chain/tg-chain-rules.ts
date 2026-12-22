/**
 * #5461: цепочка сообщений бота от Евгении — тексты дословно из задачи и правила «что и когда».
 * Чистые функции: время и факты о человеке приходят снаружи.
 */
import { firstName } from '../auth/welcome-letters';

export type Step = 't1' | 't2' | 't3' | 't4' | 't5' | 't6';
export interface ChainMessage { step: Step; variant: string | null; text: string }

export interface ChainFacts {
  name: string | null;
  linkedAt: Date;
  /** уже поставленные шаги (отправлены, в очереди или с ошибкой) */
  steps: string[];
  lastSentAt: Date | null;
  verified: boolean;
  loggedIn: boolean;
  /** пространство создано (названо) */
  named: boolean;
  /** коллега есть или приглашён */
  colleague: boolean;
  firstTask: boolean;
  owner: boolean;
  trialEndsAt: Date | null;
  /** оплачено или бесплатный доступ от нас — про конец пробного не пишем */
  paid: boolean;
  firstPaidAt: Date | null;
}

const H = 3_600_000;
const DAY = 24 * H;

/** Без имени — без обращения: «Это Евгения…». */
const hey = (n: string, rest: string) => (n ? `${n}, это ${rest}` : `Это ${rest}`);

export function chainText(step: Step, variant: string | null, name: string | null): string {
  const n = firstName(name);
  switch (step) {
    case 't1': return `${n ? `Здравствуйте, ${n}!` : 'Здравствуйте!'} Это Евгения из команды Qevo. Теперь сюда будут приходить задачи, напоминания и подготовка к встречам. Подскажите, для какой команды вы смотрите Qevo? Тогда я посоветую, с чего удобнее начать.`;
    case 't2':
      if (variant === 'a') return hey(n, 'Евгения из Qevo. Чтобы начать, войдите в приложение и создайте пространство для своей команды, это займёт пару минут. Если что-то не получается, напишите сюда, поможем.');
      if (variant === 'b') return hey(n, 'Евгения из Qevo. Qevo лучше всего раскрывается, когда в пространстве есть коллеги. Пригласите хотя бы одного: «Ещё» → «Личный кабинет» → «Команда и пространство» → «Добавить людей».');
      return hey(n, 'Евгения из Qevo. Поставьте команде первую задачу прямо из сообщения в чате: нажмите волшебную палочку рядом с сообщением или выберите «Создать задачу» в его меню. Так поручение не потеряется в переписке.');
    case 't3': return hey(n, 'Евгения из Qevo. Всё ли получается? Если чего-то не хватает или что-то неудобно, напишите одной фразой. Мы прочитаем и постараемся доработать сервис под вашу работу.');
    case 't4': return hey(n, 'Евгения из Qevo. Прошла неделя: что уже пригодилось, а что мешает? Ответ я передам команде разработки.');
    case 't5': return hey(n, 'Евгения из Qevo. Через 2 дня закончится пробный период. Чтобы команда продолжила работать без перерыва, оплатите подписку: «Ещё» → «Личный кабинет» → «Тариф и оплата». Если есть вопросы по оплате, напишите сюда, поможем.');
    case 't6': return hey(n, 'Евгения из Qevo. Спасибо, что выбрали Qevo! Что мешает работать ещё удобнее? Напишите одной фразой, мы постараемся доработать.');
  }
}

/** Т2 — по шагу человека; null — всё уже сделал (или почта не подтверждена), писать нечего. */
export function secondVariant(f: Pick<ChainFacts, 'named' | 'loggedIn' | 'colleague' | 'verified' | 'firstTask'>): 'a' | 'b' | 'c' | null {
  if (!f.named || !f.loggedIn) return 'a';
  if (!f.colleague) return f.verified ? 'b' : null;
  return f.firstTask ? null : 'c';
}

/**
 * Что отправить сейчас. Не больше одного сообщения за 24 часа. У каждого шага своё окно: после
 * простоя «прошла неделя» не должно прийти через месяц, а «через 2 дня закончится» — за день.
 */
export function nextMessage(f: ChainFacts, now: Date): ChainMessage | null {
  const t = now.getTime();
  const has = (s: Step) => f.steps.includes(s);
  const make = (step: Step, variant: string | null = null): ChainMessage => ({ step, variant, text: chainText(step, variant, f.name) });
  if (!has('t1')) return t - f.linkedAt.getTime() < H ? make('t1') : null;
  if (f.lastSentAt && t - f.lastSentAt.getTime() < DAY) return null;

  const left = f.owner && !f.paid && !has('t5') && f.trialEndsAt ? f.trialEndsAt.getTime() - t : null;
  if (left !== null) {
    if (left <= 2 * DAY && left > 2 * DAY - 8 * H) return make('t5');
    // до Т5 меньше суток — место на сегодня держим для него, иначе он опоздает
    if (left > 2 * DAY && left < 3 * DAY) return null;
  }
  const paidAge = f.firstPaidAt ? t - f.firstPaidAt.getTime() : null;
  if (!has('t6') && paidAge !== null && paidAge >= 7 * DAY && paidAge < 14 * DAY) return make('t6');

  const age = t - f.linkedAt.getTime();
  if (!has('t2') && age >= DAY && age < 3 * DAY) {
    const v = secondVariant(f);
    if (v) return make('t2', v);
  }
  if (!has('t3') && age >= 3 * DAY && age < 7 * DAY) return make('t3');
  if (!has('t4') && age >= 7 * DAY && age < 14 * DAY) return make('t4');
  return null;
}

/** Попросил больше не писать: «стоп», «не пишите мне», «отпишите», /stop. */
export function asksToStop(text: string): boolean {
  const s = text.trim().toLowerCase().replace(/ё/g, 'е');
  if (/^\/stop(?:@[a-z0-9_]+)?$/.test(s) || /^(?:стоп|stop|отписаться|отпишите(?:сь)?|отписка)[.!\s]*$/.test(s)) return true;
  return s.length <= 120 && /(?:не\s+(?:надо|нужно)\s+(?:мне\s+)?(?:больше\s+)?писать|не\s+пиши(?:те)?(?![а-я])|(?:хватит|перестаньте|прекратите)\s+(?:мне\s+)?писать|отпишите\s+меня)/.test(s);
}

/**
 * Поручение боту, а не ответ Евгении: «поставь задачу…», «Дима, подготовь…». Такое идёт обычным
 * путём — рабочий текст человека в отдел продаж попадать не должен.
 */
export function looksLikeOrder(text: string): boolean {
  const s = text.trim().toLowerCase().replace(/ё/g, 'е');
  if (s.startsWith('/')) return true;
  return /^(?:[а-яa-z-]{2,20},\s*)?(?:пожалуйста,?\s+)?(?:создай|поставь|поручи|напомни|сделай|добавь|запланируй|назначь|перенеси|отмени|подготовь|проверь|отправь|позвони|согласуй|задача)(?:те)?(?![а-я])/.test(s);
}

/** Повторы отправки, секунд; null — ошибка окончательная, видна в консоли. */
export function chainRetrySec(attempts: number): number | null {
  return [60, 300, 1800][attempts - 1] ?? null;
}
