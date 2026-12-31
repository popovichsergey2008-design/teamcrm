-- #5663 п. 6: человек удаляет свой аккаунт сам — из приложения и с сайта. Две недели можно передумать.
CREATE TABLE IF NOT EXISTS account_deletions (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  -- без внешнего ключа: запись о выполненном удалении переживает сам аккаунт. Почту и имя не храним.
  account_id   BIGINT NOT NULL,
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delete_after TIMESTAMPTZ NOT NULL,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled', 'done')),
  finished_at  TIMESTAMPTZ NULL,
  -- пространства, где человек был один: их данные удаляются следом
  solo_tenants JSONB NOT NULL DEFAULT '[]'::jsonb
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_deletions_pending ON account_deletions (account_id) WHERE status = 'pending';
