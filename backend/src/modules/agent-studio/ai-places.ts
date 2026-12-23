/**
 * #5309, п. 1 и 8: где ИИ что-то пишет или решает — и под каким ключом PromptOps.
 * key — ключ в GET /prompts (правят и проверяют в обучении агента); key null — промпт пока в коде,
 * why — почему (текст собирается из данных на лету или правило держится кодом).
 */
export interface AiPlace { key: string | null; feature: string; title: string; where: string; why?: string }

export const AI_PLACES: AiPlace[] = [
  // QEVO-бот
  { key: 'anthill.plan', feature: 'anthill_plan', title: 'QEVO-бот: выбор инструментов', where: 'Чат с QEVO-ботом' },
  { key: 'anthill.answer_rules', feature: 'anthill_answer', title: 'QEVO-бот: правила ответа', where: 'Чат с QEVO-ботом' },
  { key: 'anthill.identity', feature: 'anthill_answer', title: 'QEVO-бот: кто он', where: 'Чат с QEVO-ботом' },
  { key: 'anthill.memory', feature: 'anthill_memory', title: 'QEVO-бот: что запомнить о человеке', where: 'Чат с QEVO-ботом' },
  { key: 'anthill.deep', feature: 'anthill_deep', title: 'QEVO-бот: глубокий анализ', where: 'Чат с QEVO-ботом → «Глубокий анализ»' },
  { key: 'anthill.next_wave', feature: 'anthill_plan', title: 'QEVO-бот: следующий шаг плана', where: 'Чат с QEVO-ботом' },
  { key: 'anthill.attachment_image', feature: 'anthill_answer', title: 'QEVO-бот: картинка во вложении', where: 'Чат с QEVO-ботом → файл' },
  { key: 'agent.loops', feature: 'agent_loops', title: 'Фоновый помощник: незакрытые дела', where: 'Сообщения помощника в личке и задачах' },
  // задачи и голос
  { key: 'nl.command', feature: 'nl_command', title: 'Постановка задачи голосом и текстом', where: 'Быстрая команда, микрофон' },
  { key: 'nl.event', feature: 'nl_event', title: 'Встреча из надиктовки', where: 'Календарь → голосом' },
  { key: 'nl.title', feature: 'nl_command', title: 'Название задачи по тексту', where: 'Постановка задачи' },
  { key: 'nl.skill_suggest', feature: 'nl_command', title: 'Навык бота по фразе', where: 'Постановка задачи' },
  { key: 'tags.suggest', feature: 'nl_command', title: 'Теги задачи', where: 'Форма задачи' },
  { key: 'task.ai_reply', feature: 'task_ai_reply', title: 'Предложить ответ в задаче', where: 'Карточка задачи → у поля ввода' },
  { key: 'task.before_after', feature: 'task_before_after', title: 'Проверка «было/стало»', where: 'Карточка задачи → «Было/стало»' },
  { key: 'task.before_after_split', feature: 'task_before_after', title: '«Было/стало» — разбор по пунктам', where: 'Карточка задачи → «Было/стало»' },
  // фокус дня
  { key: 'focus.brief', feature: 'focus_brief', title: 'Брифинг «Фокус дня»', where: 'Фокус дня' },
  { key: 'focus.estimate', feature: 'focus_estimate', title: 'Оценка времени задачи', where: 'Фокус дня' },
  { key: 'focus.first_day', feature: 'focus_first_day', title: 'Первый день: разбор списка дел', where: 'Фокус дня → «Соберём ваш первый день»' },
  { key: 'standup.parse', feature: 'morning_voice', title: 'Утренний голосовой отчёт', where: 'Утренний стендап голосом' },
  // встречи
  { key: 'meeting.commitments', feature: 'meeting_analyze', title: 'Договорённости из созвона — полный разбор', where: 'Итоги встречи' },
  { key: 'meeting.summary_quick', feature: 'meeting_summary_quick', title: 'Итоги встречи — «Кратко»', where: 'Итоги встречи' },
  { key: 'meeting.guest_summary', feature: 'guest_summary', title: 'Итоги для гостя', where: 'Гостевая страница встречи' },
  { key: 'meeting.title', feature: 'meeting_title', title: 'Название встречи', where: 'Встречи' },
  { key: 'meeting.retell', feature: 'meeting_title', title: 'Пересказ встречи', where: 'Встречи → пересказ' },
  { key: 'meeting.live_recap', feature: 'meeting_live_recap', title: 'Итог на лету во время созвона', where: 'Созвон' },
  { key: 'meeting.agenda_moderator', feature: 'meeting_agenda', title: 'Повестка — модератор', where: 'Созвон → модератор' },
  { key: 'meeting.agenda_from_chat', feature: 'meeting_agenda', title: 'Повестка из переписки', where: 'Чат → «Созвон»' },
  { key: 'meeting.agenda_prep', feature: 'meeting_agenda', title: 'Подготовка к встрече', where: 'Напоминание перед встречей' },
  // чаты
  { key: 'catcher.refine', feature: 'catcher', title: 'Ловец договорённостей в чатах', where: 'Плашка «договорились» в чате' },
  { key: 'chat.analysis', feature: 'chat_analysis', title: 'Анализ затихших рабочих чатов', where: 'Рабочие чаты' },
  { key: 'chat.tasks_extract', feature: 'chat_tasks_extract', title: 'Задачи из выделенных сообщений', where: 'Чат → выделить → «Задачи»' },
  { key: 'chat.context_answer', feature: 'chat_context_answer', title: 'Ответ по выделенной переписке', where: 'Чат → выделить → вопрос' },
  { key: 'chat.decision_suggest', feature: 'chat_decisions', title: 'Решение из переписки', where: 'Чат → решения' },
  { key: 'chat.reply_draft', feature: 'chat_reply_draft', title: 'Черновик ответа в чате', where: 'Чат → «Предложить ответ»' },
  { key: 'chat.missed_summary', feature: 'chat_missed_summary', title: 'Сводка пропущенного', where: 'Чат → «Что я пропустил»' },
  { key: 'chat.task_instruct', feature: 'chat_task_instruct', title: 'Задача из сообщения — инструкция', where: 'Сообщение → «Задача»' },
  { key: 'chat.voice_tidy', feature: 'chat_voice_tidy', title: 'Голосовое — привести текст в порядок', where: 'Чат → голосовое' },
  { key: 'chat.translate', feature: 'chat_translate', title: 'Перевод сообщения', where: 'Чат → «Перевести»' },
  { key: 'client.reply_draft', feature: 'client_reply', title: 'Черновик ответа клиенту', where: 'Чат с клиентом' },
  // секретарь, новости, прочее
  { key: 'secretary.smart_reply', feature: 'smart_reply', title: 'Готовый ответ на письмо', where: 'ИИ-агент → почта' },
  { key: 'secretary.client_followup', feature: 'client_followup', title: 'Письмо клиенту после встречи', where: 'ИИ-агент' },
  { key: 'docs.contract_review', feature: 'contract_review', title: 'Проверка договора', where: 'Задача → Файлы → «Проверить договор»' },
  { key: 'docs.receipt_ocr', feature: 'receipt_ocr', title: 'Распознавание чека', where: 'ИИ-агент → Документы → Чеки' },
  { key: 'decision.recap', feature: 'decision_recap', title: 'Итог разбора решений', where: 'Входящие → очередь решений' },
  { key: 'news.radar', feature: 'news_highlight', title: 'Новости — главное за день', where: 'Новости' },
  { key: 'news.insights', feature: 'news_highlight', title: 'Новости — выводы недели', where: 'Новости' },
  { key: 'news.polish', feature: 'news_highlight', title: 'Новости — правка текста', where: 'Новости' },
  { key: 'pulse.message', feature: 'pulse_message', title: 'Пульс команды — сообщение', where: 'Пульс команды' },
  { key: 'hub.learn', feature: 'hub_learning', title: 'Инфоцентр: что важно в документе', where: 'Каждый вечер, сводка «Что я выучил»' },
  { key: 'hub.conflicts', feature: 'hub_learning', title: 'Инфоцентр: противоречия между документами', where: 'Сводка «Что я выучил»' },
  { key: 'file.ocr', feature: 'file_ocr', title: 'Распознавание текста на картинке и скане', where: 'Файл → «Распознать текст»' },
  { key: 'hub.librarian', feature: 'hub_librarian', title: 'Инфоцентр проекта — библиотекарь', where: 'Проект → Инфоцентр' },
  { key: 'brain.system', feature: 'brain', title: 'База знаний — ответ по документам', where: 'База знаний' },
  { key: 'support.resolution', feature: 'support_handoff', title: 'Служба заботы — итог обращения', where: 'Служба заботы' },
  { key: 'promptops.optimize', feature: 'promptops_optimize', title: 'Улучшение промпта', where: 'Библиотека промптов' },
  { key: 'sprint.plan', feature: 'sprint_plan', title: 'Спринты: состав спринта', where: 'Спринты → «Собрать спринт»' },
  { key: 'sprint.retro', feature: 'sprint_retro', title: 'Спринты: черновик ретро', where: 'Спринты → «Итоги»' },
  { key: 'sprint.standup_blocker', feature: 'sprint_standup', title: 'Спринты: препятствие из стендапа', where: 'Scrum → стендап' },
  { key: 'agent.task_draft', feature: 'agent_task_draft', title: 'ИИ-агент: черновик решения', where: 'Задача → ИИ-агент', why: 'если у компании свой текст агента в настройках — работает он' },
  { key: 'agent.task_execute', feature: 'agent_task_execute', title: 'ИИ-агент: выполнение и доработка', where: 'Задача → ИИ-агент' },
  { key: 'task.assistant', feature: 'task_assistant', title: 'Помощник в обсуждении задачи', where: 'Карточка задачи → «Обсуждение»' },
  { key: 'task.review', feature: 'task_review', title: 'Проверка сдачи задачи', where: 'Карточка задачи → «Проверить ИИ»' },
  { key: 'task.review_final', feature: 'task_review', title: 'Проверка сдачи — итоговый круг', where: 'Карточка задачи → «Проверить ИИ»' },
  { key: 'task.merge', feature: 'task_merge', title: 'Слияние двух задач', where: 'Задача → «Объединить»' },
  { key: 'chat.clip_voice', feature: 'chat_clip_voice', title: 'Голосовое в чате — о чём', where: 'Чат → голосовое' },
  { key: 'chat.clip_screen', feature: 'chat_clip_screen', title: 'Запись экрана в чате — о чём', where: 'Чат → запись экрана' },
  { key: 'chat.assistant', feature: 'chat_assistant', title: '@AI в чате', where: 'Чат → @AI' },
  { key: 'chat.digest', feature: 'chat_digest', title: 'Сводка непрочитанного', where: 'Чат → «Кратко»' },
  { key: 'chat.search', feature: 'chat_search', title: 'Поиск по переписке словами', where: 'Чаты → «Входящие»' },
  { key: 'sticker.title', feature: 'sticker_title', title: 'Заголовок стикера', where: 'Стикеры → надиктовать' },
  { key: 'bitrix.route', feature: 'bitrix_route', title: 'Импорт из Битрикс24 — куда разложить', where: 'Настройки → импорт Битрикс24' },
  { key: 'docs.client_greeting', feature: 'client_greeting', title: 'Поздравление клиенту', where: 'ИИ-агент → Ждут решения' },
  // ещё в коде
  { key: null, feature: 'onboarding_demo', title: 'Демо-разбор на сайте и в онбординге', where: 'qevo.one → демо', why: 'промпт собирается под сценарий демо — отдельно, с сайтом' },
  { key: null, feature: 'support_handoff', title: 'Служба заботы — заметка инженеру', where: 'Служба заботы', why: 'текст склеивается с данными обращения — следующая волна' },
  { key: null, feature: 'embedding / meeting_transcribe / web_search / read_url', title: 'Не промпты', where: '—', why: 'векторы, распознавание речи и интернет — промпта нет' },
];

/** «Где используется» для GET /prompts. */
export function usedIn(key: string): { title: string; where: string; feature: string }[] {
  return AI_PLACES.filter((p) => p.key === key).map((p) => ({ title: p.title, where: p.where, feature: p.feature }));
}
