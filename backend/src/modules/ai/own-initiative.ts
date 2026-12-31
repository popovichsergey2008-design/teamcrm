/**
 * #5688: что QEVO делает сам, без просьбы человека, — в лимит ИИ пространства не идёт.
 *
 * До 28.12 в лимит попадала загрузка нашей же справки в базу знаний (0,15 млн токенов на каждое
 * новое пространство и ещё часть после каждой выкладки): у 20 компаний, где никто ни разу не вошёл,
 * было «израсходовано» до 0,41 млн из 1 млн. Расход настоящий, но наш, а не клиента.
 *
 * Новая фоновая возможность — добавить сюда. То, что человек нажал или спросил, сюда не входит.
 */
export const OWN_INITIATIVE: readonly string[] = [
  'agent_loops', // фоновый помощник (#5478)
  'embedding', // индексация базы знаний, задач и переписки
  'morning_voice', 'focus_brief', 'focus_brief_voice', // утренний бриф готовится сам
  'news_highlight',
  'hub_learning', 'hub_librarian',
  'chat_analysis', 'catcher',
  'smart_reply', 'client_followup',
  'task_template', // шаблоны из похожих задач (#1377)
];
export const isOwnInitiative = (feature: string): boolean => OWN_INITIATIVE.includes(feature);

/** Условие SQL «идёт в лимит» — одно для лимита, консоли и экранов, чтобы числа не расходились. */
export const inLimitSql = (column = 'feature'): string =>
  `COALESCE(${column}, '') NOT IN (${OWN_INITIATIVE.map((f) => `'${f}'`).join(', ')})`;
