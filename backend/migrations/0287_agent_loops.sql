-- #5176: фоновый помощник QEVO-бота (ключ agent.loops) — сам замечает незакрытое дело
-- («петлю») и пишет тому, за кем следующий шаг. Здесь: режим запуска, настройки человека,
-- петли с их частотой, журнал вызовов детектора и доставленные сообщения с реакциями.

-- Режим: глобальный (tenant_id NULL — «Включить для всех») и по пространству (тень → одному → команде).
CREATE TABLE IF NOT EXISTS agent_loop_modes (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NULL REFERENCES tenants(id) ON DELETE CASCADE,
  mode           VARCHAR(12)  NOT NULL DEFAULT 'off' CHECK (mode IN ('off', 'shadow', 'single', 'team', 'all')),
  single_user_id BIGINT       NULL REFERENCES users(id) ON DELETE SET NULL,
  updated_by     VARCHAR(160) NULL,
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS agent_loop_modes_tenant ON agent_loop_modes (tenant_id) WHERE tenant_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS agent_loop_modes_global ON agent_loop_modes ((tenant_id IS NULL)) WHERE tenant_id IS NULL;

-- Личный кабинет: вкл/выкл, лимит в день, сводка, отключённые темы («Больше не предлагать»).
CREATE TABLE IF NOT EXISTS agent_loop_prefs (
  tenant_id      BIGINT       NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id        BIGINT       NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  enabled        BOOLEAN      NOT NULL DEFAULT TRUE,
  daily_limit    SMALLINT     NOT NULL DEFAULT 5,
  digest_enabled BOOLEAN      NOT NULL DEFAULT TRUE,
  digest_time    VARCHAR(5)   NULL,            -- HH:MM в поясе человека; NULL — начало рабочего дня
  muted          JSONB        NOT NULL DEFAULT '[]'::jsonb,  -- [{loop, topic, at}]
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, user_id)
);

-- Петля: одно дело и один владелец, где бы его ни повторили (loop_id из ответа модели, нормализованный).
CREATE TABLE IF NOT EXISTS agent_loops (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  loop_key       TEXT         NOT NULL,
  loop           VARCHAR(40)  NULL,
  owner_user_id  BIGINT       NULL REFERENCES users(id) ON DELETE SET NULL,
  status         VARCHAR(12)  NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed', 'muted')),
  messages       SMALLINT     NOT NULL DEFAULT 0,     -- отправленные и стоящие в очереди, вместе
  last_text      TEXT         NULL,
  source         JSONB        NULL,
  buttons        JSONB        NULL,
  remind_at      TIMESTAMPTZ  NULL,
  closed_at      TIMESTAMPTZ  NULL,
  closed_reason  VARCHAR(80)  NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, loop_key)
);
CREATE INDEX IF NOT EXISTS agent_loops_remind ON agent_loops (remind_at) WHERE remind_at IS NOT NULL AND status = 'open';

-- Журнал агента: каждый вызов детектора — событие, вход, ответ JSON, почему молчал, доставлено ли.
CREATE TABLE IF NOT EXISTS agent_loop_runs (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now(),
  source         VARCHAR(12)  NOT NULL DEFAULT 'live',   -- live | timer | sandbox
  event_ref      TEXT         NULL,                       -- что уже обработано (q:<msg>, overdue:<task>:<день>)
  event_type     VARCHAR(24)  NULL,
  event_where    TEXT         NULL,
  event_text     TEXT         NULL,
  author_id      BIGINT       NULL,
  input          JSONB        NULL,
  output_raw     TEXT         NULL,
  output         JSONB        NULL,
  action         VARCHAR(12)  NULL,
  loop           VARCHAR(40)  NULL,
  loop_key       TEXT         NULL,
  confidence     NUMERIC(3,2) NULL,
  why_silent     TEXT         NULL,
  recipients     JSONB        NULL,                       -- [{id, name, why}]
  delivered      VARCHAR(16)  NOT NULL DEFAULT 'none',    -- sent | shadow | queued | digest | blocked | error | none
  error          TEXT         NULL,
  mode           VARCHAR(12)  NULL,
  ms             INT          NULL,
  model          VARCHAR(80)  NULL,
  prompt_version INT          NULL,
  tokens_in      INT          NULL,
  tokens_out     INT          NULL
);
CREATE INDEX IF NOT EXISTS agent_loop_runs_tenant ON agent_loop_runs (tenant_id, created_at DESC);
CREATE INDEX IF NOT EXISTS agent_loop_runs_ref ON agent_loop_runs (tenant_id, event_ref) WHERE event_ref IS NOT NULL;

-- Сообщения помощника людям: отправленные, в очереди (delay_until, напоминание, сводка) и реакции.
CREATE TABLE IF NOT EXISTS agent_loop_messages (
  id             BIGSERIAL    PRIMARY KEY,
  tenant_id      BIGINT       NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  run_id         BIGINT       NULL REFERENCES agent_loop_runs(id) ON DELETE SET NULL,
  loop_id        BIGINT       NULL REFERENCES agent_loops(id) ON DELETE SET NULL,
  user_id        BIGINT       NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind           VARCHAR(8)   NOT NULL DEFAULT 'send' CHECK (kind IN ('send', 'remind', 'digest')),
  where_kind     VARCHAR(8)   NOT NULL DEFAULT 'dm' CHECK (where_kind IN ('dm', 'task', 'chat')),
  where_id       BIGINT       NULL,
  text           TEXT         NOT NULL,
  source         JSONB        NULL,
  buttons        JSONB        NOT NULL DEFAULT '[]'::jsonb,   -- кнопки детектора после проверки кодом
  why            JSONB        NULL,                           -- recipients[].why — ответ на «Почему мне?»
  scheduled_at   TIMESTAMPTZ  NULL,
  sent_at        TIMESTAMPTZ  NULL,
  ai_message_id  BIGINT       NULL,
  reaction       VARCHAR(16)  NULL,                           -- useful | mute | why | button | done | replied
  reaction_at    TIMESTAMPTZ  NULL,
  created_at     TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS agent_loop_messages_user ON agent_loop_messages (tenant_id, user_id, sent_at DESC);
CREATE INDEX IF NOT EXISTS agent_loop_messages_queue ON agent_loop_messages (scheduled_at) WHERE sent_at IS NULL AND scheduled_at IS NOT NULL;
CREATE INDEX IF NOT EXISTS agent_loop_messages_loop ON agent_loop_messages (loop_id);
