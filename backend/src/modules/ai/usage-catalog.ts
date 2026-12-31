/**
 * Где система обращается к ИИ — полный список, а не только то, что уже сработало.
 *
 * Вопрос, ради которого это написано, звучал так: «кажется, ИИ вызывается не везде».
 * Отчёт, показывающий одни израсходованные токены, на него не отвечает: в нём не видно
 * разницы между «здесь ИИ не нужен» и «здесь он должен был сработать, но не сработал».
 * Поэтому показываем ВСЕ места, где вызов заложен, и рядом — сколько раз он случился.
 * Ноль напротив строки — такой же ответ, как тысяча.
 */

export interface FeatureInfo {
  /** Ключ из `ai_usage.feature`. */
  key: string;
  title: string;
  /** Откуда в интерфейсе это запускается — чтобы цифру можно было проверить руками. */
  where: string;
  /** Группа для чтения отчёта: работа с задачами, встречи, знания, служебное. */
  group: 'tasks' | 'meetings' | 'knowledge' | 'service';
}

export const AI_FEATURES: FeatureInfo[] = [
  { key: 'nl_command', title: 'Постановка задачи текстом и голосом', where: 'Быстрая команда, микрофон в панели', group: 'tasks' },
  { key: 'nl_event', title: 'Встреча из надиктовки', where: 'Календарь → создать голосом', group: 'tasks' },
  { key: 'agent_task_draft', title: 'ИИ-агент: черновик решения', where: 'Карточка задачи → ИИ-агент', group: 'tasks' },
  { key: 'agent_task_execute', title: 'ИИ-агент: выполнение задачи', where: 'Карточка задачи → ИИ-агент', group: 'tasks' },
  { key: 'agent_task_rework', title: 'ИИ-агент: доработка по замечаниям', where: 'Карточка задачи → ИИ-агент', group: 'tasks' },
  { key: 'inbox_draft', title: 'Черновик задачи из входящего письма', where: 'Входящие', group: 'tasks' },
  { key: 'task_assistant', title: 'Помощник в обсуждении задачи', where: 'Карточка задачи → «Обсуждение»', group: 'tasks' },
  { key: 'task_before_after', title: 'Проверка «было/стало» по задаче', where: 'Карточка задачи → «Было/стало», и сама после сдачи', group: 'tasks' },
  { key: 'task_link_check', title: 'Проверка сдачи по ссылке из задачи', where: 'Чат задачи → «Проверка от ИИ», сама после сдачи', group: 'tasks' },
  { key: 'task_template', title: 'Шаблон из похожих задач', where: 'Новая задача → «Из шаблона», собирается сам', group: 'tasks' },
  { key: 'contract_review', title: 'Проверка договора', where: 'Карточка задачи → Файлы → «Проверить договор»', group: 'knowledge' },
  { key: 'receipt_ocr', title: 'Распознавание чека', where: 'ИИ-агент → Документы → Чеки', group: 'knowledge' },
  { key: 'client_greeting', title: 'Черновик поздравления клиенту', where: 'ИИ-агент → Ждут решения (накануне даты из карточки клиента)', group: 'service' },
  { key: 'task_ai_reply', title: 'Предложить ответ / обновление статуса в задаче', where: 'Карточка задачи → кнопки у поля ввода', group: 'tasks' },
  { key: 'chat_assistant', title: 'Помощник в чате (@AI)', where: 'Чаты и миты → любой чат', group: 'service' },
  // интернет (ТЗ-33): не токены, а веб-кредиты — считаются в «Настройки → Лимиты ИИ»
  { key: 'web_search', title: 'Поиск в интернете (QEVO-бот)', where: 'QEVO-бот — тариф «Расширенный»', group: 'knowledge' },
  { key: 'before_after_shot', title: 'Страницы и документы, открытые для проверки сдачи', where: 'Постановка и сдача задачи со ссылкой — без токенов и кредитов', group: 'knowledge' },
  { key: 'read_url', title: 'Чтение страницы по ссылке (QEVO-бот)', where: 'QEVO-бот — тариф «Расширенный»', group: 'knowledge' },
  { key: 'chat_digest', title: 'Сводка непрочитанного', where: 'Чаты и миты → «Кратко» и «Что я пропустил»', group: 'service' },
  { key: 'chat_search', title: 'Поиск по переписке словами', where: 'Чаты и миты → «Входящие»', group: 'service' },
  { key: 'smart_reply', title: 'Готовый ответ в чате', where: 'Чаты — серый текст в поле ввода', group: 'service' },
  { key: 'client_followup', title: 'Письмо клиенту после встречи', where: 'Секретарь → «После встреч»', group: 'meetings' },
  { key: 'morning_voice', title: 'Утренний бриф голосом', where: 'Секретарь → «Сегодня утром», Telegram', group: 'service' },
  { key: 'focus_brief', title: 'Брифинг «Фокуса дня»: формулировка', where: 'Фокус дня → персональный брифинг', group: 'service' },
  { key: 'focus_brief_voice', title: 'Брифинг «Фокуса дня» голосом', where: 'Фокус дня → «Прослушать»', group: 'service' },

  { key: 'meeting_transcribe', title: 'Расшифровка записи встречи', where: 'Встречи → загрузка записи', group: 'meetings' },
  { key: 'meeting_analyze', title: 'Разбор встречи: сводка и задачи', where: 'Встречи → после расшифровки', group: 'meetings' },
  { key: 'chat_task_instruct', title: 'Задача из сообщения: правка словами', where: 'Чат → ✨ → «сделай короче», «разбей на 3»', group: 'meetings' },
  { key: 'onboarding_demo', title: 'Демо ИИ-созвона в онбординге', where: 'Онбординг → «Протестировать магию ИИ-созвона»', group: 'meetings' },
  { key: 'meeting_summary_quick', title: 'Итоги встречи: «Кратко»', where: 'Экран итогов после звонка', group: 'meetings' },
  { key: 'meeting_summary_addendum', title: 'Итоги встречи: дополнение голосом', where: 'Протокол встречи → «Дополнить голосом»', group: 'meetings' },
  { key: 'sticker_title', title: 'Стикеры: заголовок длинной надиктовки', where: 'Стикеры → надиктовать', group: 'meetings' },
  { key: 'meeting_agenda', title: 'Повестка перед встречей', where: 'Секретарь, за 5 минут до начала', group: 'meetings' },
  { key: 'standup_parse', title: 'Разбор дейлика из Telegram', where: 'Бот QEVO в Telegram', group: 'meetings' },

  { key: 'brain', title: 'Ответы по базе знаний', where: 'Поиск по смыслу, вопросы к базе', group: 'knowledge' },
  { key: 'embedding', title: 'Индексация задач и документов', where: 'Фоном, при изменении данных', group: 'knowledge' },
  { key: 'knowledge_summary', title: 'Сводка по документу', where: 'База знаний', group: 'knowledge' },
  { key: 'hub_learning', title: 'Изучение Инфоцентра: «Что я выучил»', where: 'Каждый вечер, сводка в «Заметках»', group: 'knowledge' },
  { key: 'file_ocr', title: 'Распознавание текста на картинке и скане', where: 'Файл → «Распознать текст»', group: 'knowledge' },
  { key: 'hub_librarian', title: 'ИИ-библиотекарь Инфоцентра проекта', where: 'Доска проекта → Инфоцентр, каждое утро в 08:00 и «Собрать сейчас»', group: 'knowledge' },

  { key: 'news_highlight', title: 'Новости: главное за день и выводы недели', where: 'Новости — текст из фактов, модель только шлифует', group: 'service' },
  { key: 'bitrix_route', title: 'Разбор импорта из Битрикс24', where: 'Интеграции → Битрикс24', group: 'service' },
  { key: 'promptops_optimize', title: 'Улучшение промптов', where: 'Интеграции → библиотека промптов', group: 'service' },
  // #5340: ключи бота и фоновых помощников — без них в отчёте были видны внутренние имена (anthill_plan…)
  { key: 'anthill_plan', title: 'QEVO-бот: план ответа', where: 'Чат с QEVO-ботом', group: 'service' },
  { key: 'anthill_answer', title: 'QEVO-бот: ответы', where: 'Чат с QEVO-ботом', group: 'service' },
  { key: 'anthill_deep', title: 'QEVO-бот: глубокий ответ', where: 'Чат с QEVO-ботом → «Подробнее»', group: 'service' },
  { key: 'anthill_memory', title: 'QEVO-бот: память', where: 'Чат с QEVO-ботом — что бот запомнил о вас', group: 'service' },
  { key: 'agent_loops', title: 'Фоновый помощник', where: 'ИИ-агент → Фоновый помощник', group: 'service' },
  { key: 'catcher', title: 'Ловец договорённостей', where: 'Чаты — плашка под сообщением', group: 'service' },
  { key: 'chat_analysis', title: 'Разбор затихших чатов', where: 'Настройки → Разбор переписки', group: 'service' },
  { key: 'chat_clip_voice', title: 'Расшифровка голосовых в чате', where: 'Чаты → голосовое сообщение', group: 'service' },
  { key: 'chat_voice_tidy', title: 'Голосовое: текст без оговорок', where: 'Чаты → голосовое сообщение', group: 'service' },
  { key: 'chat_context_answer', title: 'Ответ с учётом переписки', where: 'Чаты → @AI', group: 'service' },
  { key: 'chat_missed_summary', title: 'Что я пропустил', where: 'Чаты → «Что я пропустил»', group: 'service' },
  { key: 'chat_task_screens', title: 'Задача из записи экрана', where: 'Чаты → видео → «В задачу»', group: 'tasks' },
  { key: 'chat_tasks_extract', title: 'Поручения из сообщения', where: 'Чаты → «Поручения → задачи»', group: 'tasks' },
  { key: 'decision_recap', title: 'Итог решения', where: 'Чаты → «Решения»', group: 'service' },
  { key: 'focus_estimate', title: 'Фокус дня: оценка времени', where: 'Фокус дня', group: 'service' },
  { key: 'focus_first_day', title: 'Фокус дня: первый день', where: 'Фокус дня → первый вход', group: 'service' },
  { key: 'meeting_live_recap', title: 'Итоги во время созвона', where: 'Созвон → «Что решили»', group: 'meetings' },
  { key: 'meeting_title', title: 'Название встречи', where: 'Встречи → после расшифровки', group: 'meetings' },
  { key: 'meeting_analyze_sandbox', title: 'Разбор встречи: песочница', where: 'Обучение агента → песочница', group: 'meetings' },
  { key: 'sandbox_run', title: 'Песочница промптов', where: 'Обучение агента → песочница', group: 'service' },
  { key: 'pulse_message', title: 'Пульс команды: сообщение', where: 'Пульс команды → «Написать»', group: 'service' },
  { key: 'sprint_plan', title: 'Спринты: план', where: 'Спринты → «Спланировать»', group: 'tasks' },
  { key: 'sprint_retro', title: 'Спринты: ретро', where: 'Спринты → «Итоги»', group: 'tasks' },
  { key: 'sprint_standup', title: 'Спринты: препятствия со стендапа', where: 'Спринты → стендап', group: 'tasks' },
  { key: 'support_handoff', title: 'Служба заботы: передача инженеру', where: 'QEVO Care', group: 'service' },
  { key: 'task_merge', title: 'Слияние задач', where: 'Карточка задачи → «Объединить»', group: 'tasks' },
  { key: 'chat_clip_screen', title: 'Расшифровка записи экрана', where: 'Чаты → запись экрана', group: 'service' },
  { key: 'chat_decisions', title: 'Решения из переписки', where: 'Чаты → «Решения»', group: 'service' },
  { key: 'chat_reply_draft', title: 'Черновик ответа в чате', where: 'Чаты → «Ответить с ИИ»', group: 'service' },
  { key: 'chat_translate', title: 'Перевод сообщений', where: 'Чаты → перевод на мой язык', group: 'service' },
  { key: 'client_reply', title: 'Ответ клиенту', where: 'Карточка клиента', group: 'tasks' },
  { key: 'guest_summary', title: 'Итоги встречи для гостя', where: 'Гостевая страница', group: 'meetings' },
  { key: 'task_review', title: 'Проверка сдачи задачи', where: 'Карточка задачи → сдача на проверку', group: 'tasks' },
];

const BY_KEY = new Map(AI_FEATURES.map((f) => [f.key, f]));

/** Неизвестный ключ — не повод прятать расход: показываем как есть. */
export function describeFeature(key: string): FeatureInfo {
  return BY_KEY.get(key) ?? { key, title: 'Другие обращения к ИИ', where: '—', group: 'service' };
}

/**
 * Цена вызова.
 *
 * В базе `cost_estimate` заполняется только для расшифровки (она тарифицируется по
 * минутам звука). Для текстовых моделей там нули — цену считаем здесь, по числу
 * токенов, иначе отчёт о расходах показывал бы «0 ₽» при миллионах токенов.
 *
 * Цены — в долларах за миллион токенов, по публичным прайсам на август 2026.
 * Бесплатные модели OpenRouter стоят ноль честно, а не по недосмотру.
 */
const PRICES: { match: RegExp; input: number; output: number; cached?: number }[] = [
  // developers.openai.com, декабрь 2026
  { match: /^gpt-6-luna/, input: 0.1, output: 0.5 },
  { match: /^gpt-5\.6-luna/, input: 0.2, output: 1.2 },
  { match: /^gpt-5\.4-mini/, input: 0.75, output: 4.5 },
  { match: /^gpt-4o-mini/, input: 0.15, output: 0.6 },
  { match: /^gpt-4o/, input: 2.5, output: 10 },
  { match: /^gpt-4\.1-mini/, input: 0.4, output: 1.6 },
  { match: /^gpt-4\.1/, input: 2, output: 8 },
  { match: /^text-embedding-3-small/, input: 0.02, output: 0 },
  { match: /^text-embedding-3-large/, input: 0.13, output: 0 },
  { match: /^claude-haiku/, input: 1, output: 5 },
  { match: /^claude-3-5-sonnet|^claude-sonnet/, input: 3, output: 15 },
  { match: /^claude-opus/, input: 15, output: 75 },
  // Kimi (Moonshot AI), прайс platform.kimi.ai на октябрь 2026; у K3 рассуждение
  // всегда включено и тарифицируется как выход
  // #4921: K3.1 Pro (платформа Kimi, ноябрь 2026): $2/$10, highspeed — $4/$20; раньше K3 — иначе цена K3
  { match: /^kimi-k3\.1-pro-highspeed/, input: 4, output: 20, cached: 0.2 },
  { match: /^kimi-k3\.1/, input: 2, output: 10, cached: 0.2 },
  // #5696: общая модель с 29.12.2026
  { match: /^kimi-k3\.2-flash/, input: 0.3, output: 1.2 },
  { match: /^kimi-k3/, input: 3, output: 15, cached: 0.3 },
  { match: /^kimi-k2\.7-code-highspeed/, input: 1.9, output: 8 },
  { match: /^kimi-k2/, input: 0.95, output: 4 },
  { match: /:free$/, input: 0, output: 0 },
];

/**
 * #5697: cache.read — токены входа, взятые по сниженной цене (повтор начала запроса);
 * cache.hour — записанные на час, они вдвое дороже обычных. Обе части входят в inputTokens.
 */
export function estimateCost(model: string, inputTokens: number, outputTokens: number, cache?: { read?: number; hour?: number }): number {
  const price = PRICES.find((p) => p.match.test(model));
  if (!price) return 0;
  // скидки поставщика не знаем — считаем полную цену
  const saved = price.cached === undefined ? 0 : (cache?.read ?? 0) * (price.input - price.cached) - (cache?.hour ?? 0) * price.input;
  const usd = (inputTokens * price.input - saved + outputTokens * price.output) / 1_000_000;
  return Number(usd.toFixed(4));
}

/**
 * Настоящий это ИИ или заглушка.
 *
 * Без ключа система работает на встроенном моке — конвейер живёт, но думает не модель.
 * В отчёте это надо видеть отдельно: «сработало 40 раз» и «сработало 40 раз вхолостую»
 * — разные новости, и именно вторая объясняет ощущение «ИИ будто не работает».
 */
export function isMockModel(model: string): boolean {
  return model.startsWith('mock');
}
