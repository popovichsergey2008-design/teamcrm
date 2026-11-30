-- #5079 (ТЗ «Недельные спринты в проектах QEVO», 26.11.2026) + #5078 (Scrum отдельным пунктом).
--
-- Спринты живут на своей странице «Проекты и Задачи → Спринты». Доска проекта не меняется:
-- у задачи появляется только поле «Спринт» (и «Оценка» в режиме Scrum).
--
-- «Пространство спринтов» — проект со спринтами (kind = project) или команда из нескольких
-- проектов (kind = team, этап 5). У пространства свои настройки (п. 0, 12.1) и свои спринты.

CREATE TABLE IF NOT EXISTS sprint_spaces (
  id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id        BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  kind             VARCHAR(8) NOT NULL DEFAULT 'project' CHECK (kind IN ('project', 'team')),
  project_id       BIGINT REFERENCES projects(id) ON DELETE CASCADE,
  title            VARCHAR(160),                          -- у команды: «Команда: SEO»
  project_ids      BIGINT[] NOT NULL DEFAULT '{}',        -- у команды: из каких проектов задачи
  duration_weeks   SMALLINT NOT NULL DEFAULT 1 CHECK (duration_weeks IN (1, 2)),
  start_dow        SMALLINT NOT NULL DEFAULT 1 CHECK (start_dow BETWEEN 1 AND 7),  -- 1 = пн
  start_time       VARCHAR(5) NOT NULL DEFAULT '10:00',
  name_template    VARCHAR(80) NOT NULL DEFAULT 'Спринт {номер недели}',
  auto_create      BOOLEAN NOT NULL DEFAULT true,
  carry_over       VARCHAR(8) NOT NULL DEFAULT 'next' CHECK (carry_over IN ('next', 'backlog', 'ask')),
  planner_user_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  -- режим Scrum (п. 12)
  scrum            BOOLEAN NOT NULL DEFAULT false,
  estimate_mode    VARCHAR(8) NOT NULL DEFAULT 'points' CHECK (estimate_mode IN ('points', 'hours', 'none')),
  scale            INT[] NOT NULL DEFAULT '{1,2,3,5,8,13}',
  product_owner_id BIGINT REFERENCES users(id) ON DELETE SET NULL,
  scrum_master_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  standup_enabled  BOOLEAN NOT NULL DEFAULT true,
  standup_time     VARCHAR(5) NOT NULL DEFAULT '10:00',
  standup_days     SMALLINT[] NOT NULL DEFAULT '{1,2,3,4,5}',
  standup_channel  VARCHAR(8) NOT NULL DEFAULT 'chat' CHECK (standup_channel IN ('chat', 'telegram')),
  review_enabled   BOOLEAN NOT NULL DEFAULT true,
  review_time      VARCHAR(5) NOT NULL DEFAULT '15:00',
  retro_enabled    BOOLEAN NOT NULL DEFAULT true,
  retro_time       VARCHAR(5) NOT NULL DEFAULT '16:00',
  is_active        BOOLEAN NOT NULL DEFAULT true,
  created_by       BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_sprint_spaces_project ON sprint_spaces (project_id) WHERE kind = 'project';
CREATE INDEX IF NOT EXISTS idx_sprint_spaces_tenant ON sprint_spaces (tenant_id) WHERE is_active;

CREATE TABLE IF NOT EXISTS sprints (
  id             BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id      BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  space_id       BIGINT NOT NULL REFERENCES sprint_spaces(id) ON DELETE CASCADE,
  number         INT NOT NULL,                 -- номер недели старта (для имени и «Спринт 48» в отчётах)
  name           VARCHAR(120) NOT NULL,
  starts_on      DATE NOT NULL,
  ends_on        DATE NOT NULL,
  goal           TEXT,
  status         VARCHAR(8) NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'active', 'closed')),
  planned_count  INT,                          -- зафиксировано при старте: «запланировано»
  planned_points INT,
  started_at     TIMESTAMPTZ,
  closed_at      TIMESTAMPTZ,
  retro          JSONB,                        -- {helped, hindered, change}
  review_notes   TEXT,
  summary        JSONB,                        -- цифры на момент завершения
  created_by     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (ends_on >= starts_on)
);
CREATE INDEX IF NOT EXISTS idx_sprints_space ON sprints (space_id, starts_on DESC);

CREATE TABLE IF NOT EXISTS sprint_key_results (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sprint_id BIGINT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  title     VARCHAR(300) NOT NULL,
  owner_id  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  done      BOOLEAN NOT NULL DEFAULT false,
  pos       INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sprint_kr ON sprint_key_results (sprint_id, pos);

ALTER TABLE tasks ADD COLUMN IF NOT EXISTS sprint_id BIGINT REFERENCES sprints(id) ON DELETE SET NULL;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS story_points INT;
ALTER TABLE tasks ADD COLUMN IF NOT EXISTS backlog_rank INT;
CREATE INDEX IF NOT EXISTS idx_tasks_sprint ON tasks (sprint_id) WHERE sprint_id IS NOT NULL;

-- Кто когда попал в спринт и ушёл из него: «добавлено в ходе спринта» и график по дням (п. 5).
CREATE TABLE IF NOT EXISTS sprint_task_events (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  sprint_id   BIGINT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  task_id     BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind        VARCHAR(8) NOT NULL CHECK (kind IN ('added', 'removed')),
  after_start BOOLEAN NOT NULL DEFAULT false,
  actor_id    BIGINT REFERENCES users(id) ON DELETE SET NULL,
  at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_sprint_task_events ON sprint_task_events (sprint_id, at);

-- Ежедневный стендап (п. 12.3): черновик бота → человек подтверждает.
CREATE TABLE IF NOT EXISTS sprint_standups (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sprint_id   BIGINT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  user_id     BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day         DATE NOT NULL,
  yesterday   TEXT,
  today       TEXT,
  blockers    TEXT,
  status      VARCHAR(8) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sent')),
  sent_at     TIMESTAMPTZ,
  reminded_at TIMESTAMPTZ,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (sprint_id, user_id, day)
);

CREATE TABLE IF NOT EXISTS sprint_impediments (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  sprint_id   BIGINT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  user_id     BIGINT REFERENCES users(id) ON DELETE SET NULL,
  standup_id  BIGINT REFERENCES sprint_standups(id) ON DELETE SET NULL,
  text        TEXT NOT NULL,
  status      VARCHAR(8) NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  task_id     BIGINT REFERENCES tasks(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_sprint_impediments ON sprint_impediments (sprint_id);

-- Уведомления о спринте — один раз на человека и повод (п. 8), напоминания планировщику (п. 0).
CREATE TABLE IF NOT EXISTS sprint_notify_log (
  sprint_id BIGINT NOT NULL REFERENCES sprints(id) ON DELETE CASCADE,
  user_id   BIGINT NOT NULL,
  kind      VARCHAR(24) NOT NULL,
  at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (sprint_id, user_id, kind)
);
