-- #5687: «возможно, повторный пробный» в консоли владельца.
-- Номер браузера случайный, создаётся в самом приложении; кроме сравнения пространств нигде не используется.
CREATE TABLE user_browsers (
  browser_id    UUID NOT NULL,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tenant_id     BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  first_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (browser_id, user_id)
);
CREATE INDEX user_browsers_tenant ON user_browsers (tenant_id);

-- «Это другой человек»: пара больше не отмечается. tenant_id — новое пространство, other_tenant_id — прежнее.
CREATE TABLE trial_repeat_dismissed (
  tenant_id       BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  other_tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  by_account_id   BIGINT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, other_tenant_id)
);
