-- #5127: ключи доступа по API для внешних помощников (например, Claude у руководителя):
-- обучать QEVO-бота — навыки, память, быстрые ответы, автопилоты, знания — без пароля
-- и без сессии в браузере. Хранится только хэш; сам ключ показывается один раз при выдаче.
-- Ключ действует от имени сотрудника, который его выдал, и только в своей области
-- (scope): «bot» — настройки и память бота, знания, Инфоцентр, чтение задач и команды.

CREATE TABLE IF NOT EXISTS api_tokens (
  id            BIGSERIAL    PRIMARY KEY,
  tenant_id     BIGINT       NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id       BIGINT       NOT NULL REFERENCES users(id)   ON DELETE CASCADE,  -- от чьего имени действует
  created_by    BIGINT       NOT NULL REFERENCES users(id)   ON DELETE CASCADE,
  name          VARCHAR(120) NOT NULL,                                           -- «Claude Бориса»
  token_hash    CHAR(64)     NOT NULL UNIQUE,                                    -- sha256 ключа
  token_hint    VARCHAR(12)  NOT NULL,                                           -- последние знаки, чтобы узнать ключ в списке
  scope         VARCHAR(20)  NOT NULL DEFAULT 'bot',
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ  NULL,
  last_used_at  TIMESTAMPTZ  NULL,
  revoked_at    TIMESTAMPTZ  NULL
);

CREATE INDEX IF NOT EXISTS api_tokens_tenant_idx ON api_tokens (tenant_id, created_at DESC);
