-- #5127: «Обучение агента» в консоли владельца (owner.qevo.one) и ключи для Claude Code.
--
-- Ключ выдаёт человек в консоли (роль trainer, код из приложения) и отдаёт своему Claude Code.
-- Ключ открывает только /api/pc/agent/*: читать всё об агенте, готовить черновики промптов,
-- проверять их в песочнице (пространство платформы). Включить промпт для ВСЕХ компаний,
-- откатить или выдать новый ключ — только человек в консоли. Хранится sha256, ключ показывается один раз.
CREATE TABLE IF NOT EXISTS pc_agent_tokens (
  id            BIGSERIAL    PRIMARY KEY,
  account_id    BIGINT       NOT NULL REFERENCES pc_accounts(id) ON DELETE CASCADE,
  name          VARCHAR(120) NOT NULL,
  token_hash    CHAR(64)     NOT NULL UNIQUE,
  token_hint    VARCHAR(12)  NOT NULL,
  created_at    TIMESTAMPTZ  NOT NULL DEFAULT now(),
  expires_at    TIMESTAMPTZ  NULL,
  last_used_at  TIMESTAMPTZ  NULL,
  revoked_at    TIMESTAMPTZ  NULL
);
CREATE INDEX IF NOT EXISTS pc_agent_tokens_account_idx ON pc_agent_tokens (account_id, created_at DESC);
