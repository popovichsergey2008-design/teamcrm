-- #5228, этап 2: А3 «От QEVO» во «Входящих», А4 настройки ИИ-помощи, Б6 договорённости из созвона,
-- Б7 обещание себе в стикер, договорённости клиентов.

-- А4, «Мои настройки»: каждая функция отдельно, как часто предлагать, конец рабочего дня
ALTER TABLE ai_help_prefs ADD COLUMN IF NOT EXISTS meeting_on BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE ai_help_prefs ADD COLUMN IF NOT EXISTS self_on BOOLEAN NOT NULL DEFAULT TRUE;
-- rare — только с исполнителем и сроком; normal; often — порог сам не поднимается
ALTER TABLE ai_help_prefs ADD COLUMN IF NOT EXISTS frequency VARCHAR(8) NOT NULL DEFAULT 'normal';
ALTER TABLE ai_help_prefs ADD COLUMN IF NOT EXISTS work_end VARCHAR(5) NULL;

-- А4, «Пространство» (владелец и руководитель): всё выключить, Ловец в клиентских чатах, исключения
CREATE TABLE IF NOT EXISTS ai_help_space (
  tenant_id         BIGINT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  all_off           BOOLEAN NOT NULL DEFAULT FALSE,
  client_chats      BOOLEAN NOT NULL DEFAULT FALSE,
  excluded_chats    BIGINT[] NOT NULL DEFAULT '{}',
  excluded_projects BIGINT[] NOT NULL DEFAULT '{}',
  updated_by        BIGINT NULL,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- А3: какие карточки и когда попали человеку во вкладку «От QEVO» (5 в день, через 3 дня — архив)
CREATE TABLE IF NOT EXISTS ai_inbox_shown (
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  -- fact — договорённость из чата; mdraft — договорённость из созвона (meeting_task_drafts)
  kind      VARCHAR(8) NOT NULL,
  ref_id    BIGINT NOT NULL,
  shown_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, kind, ref_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_inbox_shown_user ON ai_inbox_shown (tenant_id, user_id, shown_at DESC);

-- Б6: протокол открыли — договорённости не уходят организатору во «От QEVO»
ALTER TABLE meetings ADD COLUMN IF NOT EXISTS protocol_opened_at TIMESTAMPTZ NULL;

-- Договорённости клиентов: кто из команды видит напоминание (клиент плашек не видит никогда); Б7 — стикер
ALTER TABLE ai_facts ADD COLUMN IF NOT EXISTS watchers BIGINT[] NOT NULL DEFAULT '{}';
ALTER TABLE ai_facts ADD COLUMN IF NOT EXISTS sticker_id BIGINT NULL;
