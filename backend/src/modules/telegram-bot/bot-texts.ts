/**
 * Тексты и кнопки Telegram-бота (#4619). Тексты шагов — близко к ТЗ заказчика
 * (private/specs/tz40-00-source-telegram-bot.txt); сообщения ≤ 4–5 строк, всё
 * действие — инлайн-кнопками.
 */

export type Button =
  | { text: string; callback_data: string }
  | { text: string; url: string }
  | { text: string; web_app: { url: string } };
export interface Keyboard { inline_keyboard: Button[][] }

const rows = (...b: Button[]): Keyboard => ({ inline_keyboard: b.map((x) => [x]) });
const cb = (text: string, data: string): Button => ({ text, callback_data: data });

/**
 * Кнопка Mini App. Telegram принимает web_app только с https — на стенде с http
 * (разработка, тесты) отдаём обычную ссылку, иначе Telegram отклонит всё сообщение.
 */
export function appButton(text: string, url: string): Button {
  return /^https:\/\//i.test(url) ? { text, web_app: { url } } : { text, url };
}

export const BOT_NAME = 'QEVO';
// #4778: без «+7 дней» — на сайте и в приложении везде 14 дней (ставит setupProfile через Bot API)
export const BOT_DESCRIPTION = 'Голосовые и переписка → задачи с ТЗ за 2 секунды.';
export const BOT_SHORT_DESCRIPTION = 'Голосовые и переписка → задачи с ТЗ за 2 секунды.';

export const BOT_COMMANDS = [
  { command: 'start', description: 'Начать' },
  { command: 'example', description: 'Проверить на готовом примере' },
  { command: 'login', description: 'Открыть QEVO без пароля' },
  { command: 'task', description: 'Поставить задачу (сотрудникам)' },
  { command: 'daily', description: 'Отчёт за день: что сделали (сотрудникам)' },
];

/** Шаг 1 ТЗ: приветствие и три кнопки. */
export function welcome(base: string): { text: string; markup: Keyboard } {
  return {
    text: [
      'Привет! Я ИИ-помощник QEVO. Давайте проверим меня в деле прямо сейчас.',
      '',
      'Запишите мне любое голосовое поручение (например: «Дима, подготовь отчет по рекламе к пятнице 15:00 и добавь сравнение с прошлым месяцем») или нажмите готовый пример ниже.',
      '',
      'Пробный период QEVO — 14 дней бесплатно, без условий.',
      '',
      // уже клиент: без этой строки люди с кодом из профиля не понимали, куда его слать (04.12)
      'Уже работаете в QEVO? Пришлите сюда код привязки из Личного кабинета (Профиль → «Получить код привязки»).',
    ].join('\n'),
    markup: rows(
      // #4779, п. 15.4: первой строкой
      cb('Зарегистрироваться', 'b:tk:0'),
      cb('Проверить на готовом примере', 'b:ex'),
      appButton('Открыть демо-доску QEVO (Mini App)', `${base}/tg/board?demo=1`),
      cb('Перенести доски из Битрикс24 / YouGile', 'b:mv'),
      cb('У меня уже есть QEVO — привязать аккаунт', 'b:ln'),
    ),
  };
}

/** Ответ на «привязать аккаунт»: откуда взять код и что с ним делать. */
export function linkHowTo(base: string): { text: string; markup: Keyboard } {
  return {
    text: [
      'Привязка занимает минуту:',
      '1. Откройте QEVO → меню под вашим именем внизу слева → Профиль.',
      '2. Нажмите «Получить код привязки» и затем «Открыть бота и привязать» — аккаунт привяжется сам.',
      '3. Или пришлите мне код из профиля сообщением — 10 символов.',
    ].join('\n'),
    markup: rows({ text: 'Открыть профиль QEVO', url: `${base.replace(/\/+$/, '')}/profile` }),
  };
}

export const LINK_CODE_BAD = 'Код не подошёл или устарел. Получите новый в QEVO: меню под вашим именем внизу слева → Профиль → «Получить код привязки» — и пришлите его сюда.';

/** Привязанному сотруднику /start — приветствие, а не дейлик. */
export function welcomeBack(name: string | null, daysLeft: number | null, base: string): { text: string; markup: Keyboard } {
  return {
    text: [
      `С возвращением${name ? `, ${name}` : ''}! Ваш QEVO на связи.`,
      'Перешлите сообщение клиента или надиктуйте поручение — поставлю задачу на доску. Дейлик — командой /daily.',
      // #4779, п. 15.5: сколько реально осталось у этого пространства
      ...(daysLeft !== null ? [`Пробный период: ${daysLeftText(daysLeft)}.`] : []),
    ].join('\n'),
    markup: rows(
      cb('Открыть мой QEVO', 'b:op'), appButton('Доска в Telegram (Mini App)', `${base}/tg/board`),
    ),
  };
}

export function daysLeftText(n: number): string {
  if (n <= 0) return 'закончился';
  const m10 = n % 10; const m100 = n % 100;
  const word = m10 === 1 && m100 !== 11 ? 'день' : m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? 'дня' : 'дней';
  return `${m10 === 1 && m100 !== 11 ? 'остался' : 'осталось'} ${n} ${word}`;
}

/** Шаг 2 ТЗ: кнопки под карточкой. */
export function cardButtons(demoId: string, base: string): Keyboard {
  return rows(
    cb('Забрать задачу в свое пространство', `b:tk:${demoId}`),
    // до регистрации — демо-карточка Mini App без сервера (как в ТЗ)
    appButton('Покликать эту задачу в Mini App', `${base}/tg/task/demo`),
    cb('Надиктовать еще одно поручение', 'b:ag'),
  );
}

export const AGAIN = 'Жду новое поручение: запишите голосовое, перешлите сообщение клиента или напишите текстом.';
export const CANT_PARSE = 'Не нашёл здесь поручения. Напишите, что и кому сделать — например: «Аня, пришли счёт клиенту до завтра».';
export const VOICE_UNAVAILABLE = 'Голосовые сейчас не распознаю — напишите поручение текстом, разберу так же быстро.';
export const VOICE_TOO_LONG = 'Голосовое длиннее 2 минут. Запишите покороче — одно поручение.';
export const VOICE_FAILED = 'Не расслышал голосовое. Запишите ещё раз или напишите текстом.';
export const UNSUPPORTED = 'Пришлите поручение голосовым, текстом или перешлите сообщение клиента — сделаю из него задачу.';

export function userLimit(demoId: string | null): { text: string; markup: Keyboard } {
  return {
    text: 'На сегодня демо-попытки закончились.\nЗаберите задачу в своё пространство — там ИИ разбирает поручения каждый день, а первые 14 дней бесплатно.',
    markup: rows(cb('Создать пространство (14 дней бесплатно)', `b:tk:${demoId ?? '0'}`)),
  };
}

/** Согласие перед созданием пространства (#4675): ссылка и две кнопки. */
export function consent(base: string, demoId: string): { text: string; markup: Keyboard } {
  return {
    text: [
      'Создам рабочее пространство QEVO на ваш Telegram — без почты и пароля.',
      // #4680: тот же пакет документов, что в форме регистрации и на сайте
      'Нажимая «Принимаю», вы принимаете условия Публичной оферты (https://qevo.one/legal/offer/), '
        + 'Пользовательского соглашения (https://qevo.one/legal/terms/), Лицензионного соглашения '
        + `(https://qevo.one/legal/license/) и Политики конфиденциальности (${base}/legal/privacy) `
        + 'и даёте согласие на обработку персональных данных (https://qevo.one/legal/consent/).',
    ].join('\n'),
    markup: { inline_keyboard: [[cb('Принимаю', `b:ok:${demoId}`), cb('Отмена', 'b:no')]] },
  };
}
/** #4779, п. 13.3: первое сообщение после «Начать бесплатно» в демо-доске. */
export const ASK_SPACE_NAME = 'Как назовём рабочую зону команды? Обычно это название компании.';
export const SPACE_NAME_SHORT = 'Название слишком короткое — напишите хотя бы два символа, например название компании.';

export const CONSENT_CANCELLED = 'Хорошо, ничего не создаю. Можно продолжить демо — пришлите ещё одно поручение.';

export function alreadyHas(): { text: string; markup: Keyboard } {
  return {
    text: 'У вас уже есть пространство QEVO — второе не создаю.\nОткрыть его можно в один клик, без пароля.',
    markup: rows(cb('Открыть мой QEVO', 'b:op')),
  };
}

/** Шаг 3 ТЗ: пространство создано, вопрос о размере команды. */
export function created(taskTitle: string | null, project: string | null, taskUrl: string | null = null): { text: string; markup: Keyboard } {
  return {
    text: [
      'Ваше рабочее пространство создано!',
      ...(taskTitle && project ? [`Задача «${taskTitle}» уже на доске «${project}».`] : []),
      'Чтобы я настроил шаблоны под вас, укажите размер вашей команды:',
    ].join('\n'),
    markup: rows(
      cb('До 5 человек', 'b:tm:s'), cb('6 - 15 человек', 'b:tm:m'), cb('16 - 50 человек', 'b:tm:l'), cb('Более 50 человек', 'b:tm:xl'),
      ...(taskUrl ? [appButton('Открыть задачу в Mini App', taskUrl)] : []),
    ),
  };
}

/** Шаг 4 ТЗ: доступ активирован, вход в один клик. */
export function activated(loginLink: string, daysLeft: number | null): { text: string; markup: Keyboard } {
  return {
    text: [
      'Доступ для вашей команды активирован!',
      'Вы можете продолжить работу прямо здесь в Telegram или открыть полную версию на компьютере в 1 клик (пароль не нужен).',
      ...(daysLeft !== null ? [`Пробный период: ${daysLeftText(daysLeft)}.`] : []),
    ].join('\n'),
    markup: rows(
      { text: 'Открыть QEVO на компьютере / телефоне', url: loginLink },
      cb('Пригласить коллег по ссылке', 'b:in'),
      cb('Заказать бесплатный переезд за 24 часа', 'b:mv'),
    ),
  };
}

export function loginLinkMessage(loginLink: string): { text: string; markup: Keyboard } {
  return {
    text: 'Ссылка для входа без пароля: срабатывает один раз и действует 10 минут.',
    markup: rows({ text: 'Открыть QEVO', url: loginLink }),
  };
}
export const NO_SPACE = 'Пространства QEVO у вас пока нет. Пришлите поручение — сделаю задачу, а кнопка «Забрать задачу» создаст пространство.';

export function invite(link: string): { text: string; markup: Keyboard } {
  return {
    text: `Ссылка для коллег — по ней они войдут в вашу команду (действует 30 дней):\n${link}`,
    markup: rows({
      text: 'Отправить коллегам',
      url: `https://t.me/share/url?url=${encodeURIComponent(link)}&text=${encodeURIComponent('Присоединяйся к нашей команде в QEVO')}`,
    }),
  };
}
export const INVITE_DENIED = 'Приглашать коллег может владелец или руководитель пространства.';

export function moveFrom(): { text: string; markup: Keyboard } {
  return {
    text: 'Откуда переносим доски? Инженер QEVO бесплатно перенесёт проекты, задачи и комментарии за 24 часа.',
    markup: {
      inline_keyboard: [
        [cb('Битрикс24', 'b:fr:b24'), cb('YouGile', 'b:fr:yg')],
        [cb('Jira', 'b:fr:jira'), cb('Другое', 'b:fr:oth')],
      ],
    },
  };
}
// #4779, п. 15.8
export const MOVE_ACCEPTED = 'Заявка принята! Инженер QEVO напишет вам здесь, в Telegram, за 30 секунд и пришлёт план переезда.';
export const MOVE_REPEAT = 'Заявка на переезд уже у инженера — он напишет вам здесь, в Telegram.';
export const SOMETHING_WRONG = 'Что-то пошло не так — попробуйте ещё раз через минуту.';
/** #5727 п. 4: нажатие не сработало — говорим и просим нажать ещё раз. */
export const BUTTON_FAILED = 'Не получилось. Нажмите кнопку ещё раз, пожалуйста.';
/** #5723 п. 4: ответ занимает больше пары секунд. */
export const WAIT = 'Секунду…';
export const WAIT_VOICE = 'Слушаю, секунду…';
export const TOO_LONG = 'Не получилось ответить вовремя. Повторите, пожалуйста, ещё раз.';

// ───────────── рабочий бот для команды (этап 4) ─────────────

/**
 * Что создать, непонятно — спрашиваем (#5600). `report` — человек пишет, что сделал: первым
 * предлагаем «Отчёт за день» и объясняем, что это. `heard` — что бот расслышал в голосовом.
 */
export function askWhat(o: { report?: boolean; heard?: string; /** номер окна: кнопки работают двое суток (#5724) */ id?: string } = {}): { text: string; markup: Keyboard } {
  const at = o.id ? `:${o.id}` : '';
  return {
    text: [
      heardLine(o.heard),
      'Что сделать из этого сообщения?',
      o.report ? '«Отчёт за день» — расскажите, что сделали: я отмечу это в ваших задачах, руководитель увидит итог.' : null,
    ].filter(Boolean).join('\n'),
    markup: { inline_keyboard: [
      ...(o.report ? [[cb('Отчёт за день', `b:dq${at}`)]] : []),
      [cb('Задача', `b:tq${at}`), cb('Стикер', `b:qs${at}`)], [cb('Событие в календаре', `b:qe${at}`), cb('Сообщение', `b:qm${at}`)],
    ] },
  };
}
const HEARD_MAX = 1000;
export function heardLine(heard: string | null | undefined): string | null {
  const said = (heard ?? '').replace(/\s+/g, ' ').trim();
  return said ? `Расслышал: «${said.length > HEARD_MAX ? `${said.slice(0, HEARD_MAX - 1)}…` : said}»` : null;
}
/** Текст из самого окна «Расслышал: «…»» — последний запас, если окно уже не помним (#5724 п. 3). Обрезанный не берём. */
export function heardFrom(windowText: string | null | undefined): string | null {
  const m = /^Расслышал: «([\s\S]*?)»\n/.exec(`${windowText ?? ''}\n`);
  return m && m[1].trim() && !m[1].endsWith('…') ? m[1].trim() : null;
}
/** #5723 п. 1: человек прислал новое — прежнее окно закрыто, кнопок в нём нет. */
export const REPLACED = 'Отменено, отвечаю на новое сообщение.';
export const EXPIRED = 'Окно закрыто: прошло больше двух суток.';
export const TASK_WAIT = 'Секунду, собираю задачу…';
export const DAILY_TAKEN = 'Принял как отчёт за день.';
export const SEARCH_FAILED = 'Сейчас найти не получилось. Повторите чуть позже или откройте поиск в QEVO.';
export const ASK_EXPIRED = 'Текста этого сообщения у меня уже нет — пришлите его ещё раз.';
export const DAILY_MODE = 'Расскажите, что сделали за день, — текстом или голосом в ближайшие 10 минут. Отмечу это в ваших задачах.';
export const TASK_MODE = 'Жду поручения: перешлите сообщение или надиктуйте — поставлю задачей. Режим — на 10 минут.';
export const TASK_VOICE_TOO_LONG = 'Голосовое длиннее 5 минут — для поручения это много. Запишите короче или пришлите как отчёт за день (/daily).';
export const TASK_VOICE_FAILED = 'Не расслышал голосовое. Запишите ещё раз или напишите поручение текстом.';
export const TASK_NOT_PARSED = 'Не нашёл здесь поручения. Напишите, что и кому сделать — например: «Аня, пришли счёт клиенту до завтра».';
export const TASK_NO_PROJECT = 'Не понял, в какой проект поставить задачу. Назовите проект в сообщении или поставьте задачу в QEVO.';

export const DRAFT_GONE = 'Этот черновик уже закрыт. Пришлите поручение ещё раз — соберу задачу заново.';

export const TASK_CANCELLED = 'Задача отменена — она в корзине QEVO.';
export const TASK_CANCEL_LATE = 'Отменить можно только свою задачу в первые 10 минут. Удалить её можно в QEVO.';

/** Сдача работы на проверку: две кнопки и карточка в Mini App. */
export function approvalAsk(c: { taskId: string; title: string; who: string | null; project: string; base: string }): { text: string; markup: Keyboard } {
  return {
    text: [
      `📥 Работа сдана на проверку: «${c.title}»`,
      `Исполнитель: ${c.who ?? 'не назначен'} · Проект: ${c.project}`,
    ].join('\n'),
    markup: {
      inline_keyboard: [
        [cb('Принять работу', `b:ap:${c.taskId}`), cb('Вернуть на доработку', `b:rw:${c.taskId}`)],
        [appButton('Открыть задачу', `${c.base}/tg/task/${c.taskId}`)],
      ],
    },
  };
}
export const approved = (title: string) => `✅ Работа принята: «${title}». Задача закрыта.`;
export const returned = (title: string) => `↩️ Вернул на доработку: «${title}». Исполнитель увидит причину.`;
export const RETURN_ASK = 'Напишите ответом, что доработать, — передам исполнителю вместе с возвратом.';
export const NOT_PENDING = 'Эта задача уже не ждёт проверки.';
export const NOT_YOURS = 'Принять или вернуть работу может постановщик задачи или владелец.';
export const TASK_GONE = 'Задача не найдена.';

/** Утренний фокус: три строки и куда пойти. */
export function focusMessage(text: string, base: string): { text: string; markup: Keyboard } {
  return {
    text,
    markup: rows({ text: 'Открыть Фокус дня', url: `${base}/focus` }, appButton('Доска в Telegram', `${base}/tg/board`)),
  };
}

/** 4-й день пробного периода: досок не переносили — предложить инженера. */
export function moveOffer(): { text: string; markup: Keyboard } {
  return {
    text: [
      'Старые проекты всё ещё в другой системе?',
      'Инженер QEVO бесплатно перенесёт доски, задачи и комментарии из Битрикс24, YouGile или Jira за сутки.',
    ].join('\n'),
    markup: rows(cb('Подключить инженера для переноса', 'b:mv')),
  };
}
