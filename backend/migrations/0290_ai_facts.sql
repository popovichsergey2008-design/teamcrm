-- #5228, ТЗ «Основа ИИ-функций и Ловец договорённостей», этап 1.
-- А1. Общая память фактов: что ИИ нашёл в переписке (позже — в созвонах и задачах), у каждого
-- факта обязательный источник. Видит факт только тот, кто может открыть источник: проверка — в
-- выборке по участию в чате, а не в промпте. Факт одного проекта в черновик другого не попадает.
CREATE TABLE IF NOT EXISTS ai_facts (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- agreement — договорённость; decision, question, client_wait — для следующих функций
  kind          VARCHAR(20) NOT NULL DEFAULT 'agreement',
  feature       VARCHAR(30) NOT NULL DEFAULT 'catcher',
  -- что предлагаем: название задачи (глагол и объект, до 60 знаков) и исходная фраза
  title         VARCHAR(200) NOT NULL,
  quote         TEXT NOT NULL,
  -- кто сказал (автор сообщения) и кому (исполнитель; NULL — «кому?»)
  author_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  assignee_id   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- два подходящих человека (два Сергея): выбор в плашке, по умолчанию никого
  candidates    BIGINT[] NOT NULL DEFAULT '{}',
  due_at        TIMESTAMPTZ NULL,
  due_label     VARCHAR(80) NULL,
  -- «не уверен»: срок или человек угаданы с низкой уверенностью (цифр человеку не показываем)
  uncertain     BOOLEAN NOT NULL DEFAULT FALSE,
  project_id    BIGINT REFERENCES projects(id) ON DELETE SET NULL,
  -- проект не из чата, а последний проект автора — в плашке «можно сменить»
  project_guess BOOLEAN NOT NULL DEFAULT FALSE,
  -- исполнитель — гость или клиент: не задача ему, а напоминание автору
  mode          VARCHAR(10) NOT NULL DEFAULT 'task',
  -- источник: сообщение чата (позже — фрагмент созвона: meeting_id + секунды, или задача)
  source_kind   VARCHAR(10) NOT NULL DEFAULT 'message',
  chat_id       BIGINT REFERENCES chats(id) ON DELETE CASCADE,
  message_id    BIGINT REFERENCES chat_messages(id) ON DELETE CASCADE,
  meeting_id    BIGINT NULL,
  t_start       INT NULL,
  t_end         INT NULL,
  source_task_id BIGINT NULL,
  -- порядковый номер договорённости в сообщении: «ещё 1»
  seq           SMALLINT NOT NULL DEFAULT 0,
  -- похожая открытая задача (Б4): та же работа у того же человека за 14 дней
  similar_task_id BIGINT NULL,
  -- open → accepted (задача создана) | dismissed («Не задача») | removed (сообщение удалили)
  status        VARCHAR(12) NOT NULL DEFAULT 'open',
  task_id       BIGINT REFERENCES tasks(id) ON DELETE SET NULL,
  -- ответ исполнителя в чате («Ок, сделаю») — показывается в задаче рядом с источником
  reply_message_id BIGINT REFERENCES chat_messages(id) ON DELETE SET NULL,
  dismiss_reason VARCHAR(20) NULL,
  decided_by    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  decided_at    TIMESTAMPTZ NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ai_facts_chat ON ai_facts (tenant_id, chat_id, status);
CREATE INDEX IF NOT EXISTS idx_ai_facts_message ON ai_facts (message_id);
CREATE INDEX IF NOT EXISTS idx_ai_facts_task ON ai_facts (task_id) WHERE task_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_facts_author ON ai_facts (tenant_id, author_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_facts_project ON ai_facts (tenant_id, project_id) WHERE project_id IS NOT NULL;

-- А4 (часть этапа 1): «Показывать реже в этом чате?» и выключатель Ловца у человека.
CREATE TABLE IF NOT EXISTS ai_help_prefs (
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  catcher_on  BOOLEAN NOT NULL DEFAULT TRUE,
  -- чаты, где плашки реже: только договорённость с исполнителем И сроком
  rare_chats  BIGINT[] NOT NULL DEFAULT '{}',
  -- чаты, где пользователь уже ответил на «Показывать реже?» — второй раз не спрашиваем
  asked_chats BIGINT[] NOT NULL DEFAULT '{}',
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);
