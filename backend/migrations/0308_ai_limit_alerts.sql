-- #5483: журнал уведомлений «лимит ИИ заканчивается/закончился» — для консоли владельца.
-- Одна строка на пространство, месяц и порог (80 / 100): она же не даёт слать письма повторно.
CREATE TABLE IF NOT EXISTS ai_limit_alerts (
  id BIGSERIAL PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  month VARCHAR(7) NOT NULL,
  level SMALLINT NOT NULL CHECK (level IN (80, 100)),
  tokens_used BIGINT NOT NULL,
  tokens_limit BIGINT NOT NULL,
  recipients JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, month, level)
);
CREATE INDEX IF NOT EXISTS ai_limit_alerts_created_idx ON ai_limit_alerts (created_at DESC);
