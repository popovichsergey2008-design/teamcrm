-- #5461: цепочка сообщений Telegram-бота от Евгении новым пользователям и её журнал для консоли.
CREATE TABLE IF NOT EXISTS tg_chain_messages (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  step VARCHAR(4) NOT NULL,
  variant VARCHAR(4) NULL,
  body TEXT NOT NULL,
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'error')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error VARCHAR(300) NULL,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ NULL,
  -- когда человек последний раз ответил на это сообщение
  replied_at TIMESTAMPTZ NULL,
  UNIQUE (user_id, step)
);
CREATE INDEX IF NOT EXISTS tg_chain_queue_idx ON tg_chain_messages (next_attempt_at) WHERE status = 'pending';

-- Кому больше не пишем: попросил сам (asked) или остановил бота (blocked).
CREATE TABLE IF NOT EXISTS tg_chain_stops (
  user_id BIGINT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  reason VARCHAR(16) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
