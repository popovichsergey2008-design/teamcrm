-- #5682, волна 1: раздел «Доступы» — все доступы компании, права на разделы, журнал, уход сотрудника.
--
-- Пароль и заметка хранятся только зашифрованными (vault-crypto): ни выгрузка базы, ни
-- резервная копия их не раскрывают. Имена таблиц — vault_*, чтобы не путать с правами приложения.

CREATE TABLE IF NOT EXISTS vault_sections (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id           BIGINT NOT NULL REFERENCES tenants(id),
    name                VARCHAR(80) NOT NULL,
    -- код раздела по умолчанию (mail, google…) — по нему примеры сервисов в пустом разделе
    code                VARCHAR(24) NULL,
    position            INT NOT NULL DEFAULT 0,
    responsible_user_id BIGINT NULL REFERENCES users(id),
    created_by          BIGINT NULL REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_vault_sections_name ON vault_sections (tenant_id, lower(name));

-- разделы по умолчанию создаются один раз: удалённый пустой раздел сам не возвращается
CREATE TABLE IF NOT EXISTS vault_state (
    tenant_id BIGINT PRIMARY KEY REFERENCES tenants(id),
    seeded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- право выдаётся человеку ИЛИ роли пространства
CREATE TABLE IF NOT EXISTS vault_grants (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    section_id BIGINT NOT NULL REFERENCES vault_sections(id) ON DELETE CASCADE,
    user_id    BIGINT NULL REFERENCES users(id),
    role       VARCHAR(16) NULL CHECK (role IN ('manager', 'member')),
    can_list   BOOLEAN NOT NULL DEFAULT FALSE,
    can_reveal BOOLEAN NOT NULL DEFAULT FALSE,
    can_edit   BOOLEAN NOT NULL DEFAULT FALSE,
    CHECK ((user_id IS NULL) <> (role IS NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_vault_grants_user ON vault_grants (section_id, user_id) WHERE user_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_vault_grants_role ON vault_grants (section_id, role) WHERE role IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_vault_grants_person ON vault_grants (user_id) WHERE user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS vault_items (
    id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id           BIGINT NOT NULL REFERENCES tenants(id),
    section_id          BIGINT NOT NULL REFERENCES vault_sections(id),
    -- случайный номер карточки: привязывает шифротекст к ней (переставить чужой пароль нельзя)
    seal                UUID NOT NULL,
    service             VARCHAR(160) NOT NULL,
    url                 VARCHAR(500) NULL,
    login               VARCHAR(200) NULL,
    password_enc        TEXT NULL,
    password_changed_at TIMESTAMPTZ NULL,
    note_enc            TEXT NULL,
    owner_user_id       BIGINT NOT NULL REFERENCES users(id),
    created_by          BIGINT NULL REFERENCES users(id),
    created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at          TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_vault_items_section ON vault_items (tenant_id, section_id) WHERE deleted_at IS NULL;

CREATE TABLE IF NOT EXISTS vault_contacts (
    id               BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    item_id          BIGINT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
    kind             VARCHAR(8) NOT NULL CHECK (kind IN ('email', 'phone')),
    value            VARCHAR(200) NOT NULL,
    -- ответ человека «это личное»; пометку всё равно считаем заново при каждом чтении
    is_personal      BOOLEAN NOT NULL DEFAULT FALSE,
    personal_user_id BIGINT NULL REFERENCES users(id),
    position         INT NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_vault_contacts_item ON vault_contacts (item_id, position);

CREATE TABLE IF NOT EXISTS vault_item_users (
    item_id BIGINT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
    user_id BIGINT NOT NULL REFERENCES users(id),
    PRIMARY KEY (item_id, user_id)
);
CREATE INDEX IF NOT EXISTS idx_vault_item_users_user ON vault_item_users (user_id);

-- «Что считать корпоративным»: домен, отдельный ящик или номер
CREATE TABLE IF NOT EXISTS vault_company_contacts (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  BIGINT NOT NULL REFERENCES tenants(id),
    kind       VARCHAR(8) NOT NULL CHECK (kind IN ('domain', 'email', 'phone')),
    value      VARCHAR(200) NOT NULL,
    label      VARCHAR(120) NULL,
    created_by BIGINT NULL REFERENCES users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    UNIQUE (tenant_id, kind, value)
);

-- Журнал. Без внешних ключей: запись переживает и карточку, и раздел.
CREATE TABLE IF NOT EXISTS vault_log (
    id         BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    tenant_id  BIGINT NOT NULL,
    item_id    BIGINT NULL,
    item_name  VARCHAR(160) NULL,
    user_id    BIGINT NULL,
    user_name  VARCHAR(200) NOT NULL,
    action     VARCHAR(24) NOT NULL,
    details    JSONB NULL,
    at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_vault_log_tenant ON vault_log (tenant_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_vault_log_item ON vault_log (item_id, id DESC);
CREATE INDEX IF NOT EXISTS idx_vault_log_person ON vault_log (tenant_id, user_id, action);

-- «Записи журнала никто не может удалить или изменить» — запрет держит сама база
CREATE OR REPLACE FUNCTION vault_log_readonly() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'vault_log: записи журнала нельзя изменить или удалить';
END $$;
DROP TRIGGER IF EXISTS trg_vault_log_readonly ON vault_log;
CREATE TRIGGER trg_vault_log_readonly BEFORE UPDATE OR DELETE ON vault_log FOR EACH ROW EXECUTE FUNCTION vault_log_readonly();
DROP TRIGGER IF EXISTS trg_vault_log_no_truncate ON vault_log;
CREATE TRIGGER trg_vault_log_no_truncate BEFORE TRUNCATE ON vault_log FOR EACH STATEMENT EXECUTE FUNCTION vault_log_readonly();

-- Подтверждённый вход: сессия, где человек недавно ввёл пароль QEVO или код
CREATE TABLE IF NOT EXISTS vault_unlocks (
    session_id   BIGINT PRIMARY KEY,
    user_id      BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    last_used_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Пункт чек-листа «Доступы после ухода…» → что обновить в карточке
CREATE TABLE IF NOT EXISTS vault_checklist (
    checklist_item_id BIGINT PRIMARY KEY REFERENCES task_checklist_items(id) ON DELETE CASCADE,
    item_id           BIGINT NOT NULL REFERENCES vault_items(id) ON DELETE CASCADE,
    action            VARCHAR(8) NOT NULL CHECK (action IN ('password', 'email', 'phone', 'owner'))
);
CREATE INDEX IF NOT EXISTS idx_vault_checklist_item ON vault_checklist (item_id, action);

-- Человека отключили ЛЮБЫМ путём — права в разделе пропадают в той же транзакции
CREATE OR REPLACE FUNCTION vault_close_person() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM vault_grants WHERE user_id = NEW.id;
  DELETE FROM vault_item_users WHERE user_id = NEW.id;
  DELETE FROM vault_unlocks WHERE user_id = NEW.id;
  UPDATE vault_sections SET responsible_user_id = NULL WHERE responsible_user_id = NEW.id;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS trg_vault_close_person ON users;
CREATE TRIGGER trg_vault_close_person AFTER UPDATE OF is_active ON users
  FOR EACH ROW WHEN (OLD.is_active AND NOT NEW.is_active) EXECUTE FUNCTION vault_close_person();
