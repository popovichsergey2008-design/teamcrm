-- #5697: события по задаче ждут разбора вместе; очередь в базе — выкладка и перезапуск её не теряют
CREATE TABLE IF NOT EXISTS agent_loop_queue (
  id         BIGSERIAL   PRIMARY KEY,
  tenant_id  BIGINT      NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  task_id    BIGINT      NOT NULL,
  event      JSONB       NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  claimed_at TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS agent_loop_queue_task ON agent_loop_queue (tenant_id, task_id);

-- токены, которые поставщик взял по сниженной цене, и токены, записанные на час (по двойной)
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS cached_tokens INTEGER;
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS cache_hour_tokens INTEGER;
ALTER TABLE agent_loop_runs ADD COLUMN IF NOT EXISTS cached_tokens INTEGER;
ALTER TABLE agent_loop_runs ADD COLUMN IF NOT EXISTS cache_hour_tokens INTEGER;
