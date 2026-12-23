-- #5110 (BOT_KNOWLEDGE, пп. 1–3): распознанный текст сканов и картинок, пометки «эталон» и «не использовать»,
-- правила «что выучил бот» с проверкой человеком, противоречия между файлами, предложения навыков.

-- Пометка человека у записи Инфоцентра: standard — при противоречии верить ей, off — не использовать в ответах
ALTER TABLE project_hub_items ADD COLUMN IF NOT EXISTS trust VARCHAR(10) NULL CHECK (trust IN ('standard', 'off'));
ALTER TABLE project_hub_items ADD COLUMN IF NOT EXISTS trust_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL;
ALTER TABLE project_hub_items ADD COLUMN IF NOT EXISTS trust_at TIMESTAMPTZ NULL;

-- «Распознать текст»: один раз на файл, где бы он ни лежал — Инфоцентр, задача, чат
CREATE TABLE IF NOT EXISTS file_texts (
  file_id BIGINT PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  status VARCHAR(10) NOT NULL DEFAULT 'running' CHECK (status IN ('running', 'done', 'failed')),
  text TEXT NULL,
  reason VARCHAR(300) NULL,
  requested_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NULL
);

-- Час вечернего изучения — один на пространство, меняет владелец
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS hub_learn_hour SMALLINT NOT NULL DEFAULT 19 CHECK (hub_learn_hour BETWEEN 0 AND 23);

-- Вечер занимается строкой до работы: второй экземпляр API не повторит проход
CREATE TABLE IF NOT EXISTS hub_learn_days (
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  finished_at TIMESTAMPTZ NULL,
  learned INT NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, day)
);

-- Какая версия записи уже разобрана (hash фрагментов памяти); unread — о непрочитанном сообщили
CREATE TABLE IF NOT EXISTS hub_learned_items (
  item_id BIGINT PRIMARY KEY REFERENCES project_hub_items(id) ON DELETE CASCADE,
  hash VARCHAR(64) NOT NULL,
  summary VARCHAR(600) NULL,
  learned_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS hub_rules (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL REFERENCES project_hub_items(id) ON DELETE CASCADE,
  text VARCHAR(600) NOT NULL,
  -- как было у бота, если человек исправил
  original VARCHAR(600) NULL,
  section VARCHAR(200) NULL,
  status VARCHAR(10) NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'ok', 'fixed', 'off')),
  reviewed_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_hub_rules_item ON hub_rules (item_id);

CREATE TABLE IF NOT EXISTS hub_conflicts (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  rule_a BIGINT NOT NULL REFERENCES hub_rules(id) ON DELETE CASCADE,
  rule_b BIGINT NOT NULL REFERENCES hub_rules(id) ON DELETE CASCADE,
  topic VARCHAR(200) NOT NULL DEFAULT '',
  -- open — ждёт человека; a/b — верно правило a/b; none — не противоречие
  verdict VARCHAR(6) NOT NULL DEFAULT 'open' CHECK (verdict IN ('open', 'a', 'b', 'none')),
  resolved_by BIGINT NULL REFERENCES users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (rule_a, rule_b)
);
CREATE INDEX IF NOT EXISTS idx_hub_conflicts_project ON hub_conflicts (project_id, verdict);

CREATE TABLE IF NOT EXISTS hub_skill_offers (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  item_id BIGINT NOT NULL UNIQUE REFERENCES project_hub_items(id) ON DELETE CASCADE,
  name VARCHAR(120) NOT NULL,
  when_to_use VARCHAR(500) NOT NULL DEFAULT '',
  steps JSONB NOT NULL DEFAULT '[]'::jsonb,
  status VARCHAR(10) NOT NULL DEFAULT 'offered' CHECK (status IN ('offered', 'created', 'dismissed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Сводка одного вечера одному человеку: сообщение в «Заметках» ссылается на неё
CREATE TABLE IF NOT EXISTS hub_digests (
  id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  item_ids BIGINT[] NOT NULL DEFAULT '{}',
  unread JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (user_id, day)
);
