-- #5460: каждый новый лид — Борису в Telegram. Очередь: не ушло — повторяем, совсем не ушло — письмо.
CREATE TABLE IF NOT EXISTS lead_alerts (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  task_id BIGINT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  body TEXT NOT NULL,
  -- pending — ждёт отправки, sent — ушло в Telegram, mailed — ушло письмом
  status VARCHAR(12) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'sent', 'mailed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error VARCHAR(300) NULL,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS lead_alerts_queue_idx ON lead_alerts (next_attempt_at) WHERE status = 'pending';
