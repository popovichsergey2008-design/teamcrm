-- #5574/#5575/#5576: задача в Telegram ставится через черновик — вопросы по одному, итог, «Создать».
-- До «Создать» задачи на доске нет; после — та же строка помнит номер задачи для «Изменить».
CREATE TABLE IF NOT EXISTS telegram_task_drafts (
  id BIGSERIAL PRIMARY KEY,
  telegram_user_id BIGINT NOT NULL,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data JSONB NOT NULL,
  -- queued — ждёт очереди (в одном сообщении несколько задач), open — идут вопросы, creating — создаётся, created, cancelled
  status VARCHAR(12) NOT NULL DEFAULT 'open' CHECK (status IN ('queued', 'open', 'creating', 'created', 'cancelled')),
  task_id BIGINT NULL REFERENCES tasks(id) ON DELETE SET NULL,
  message_id BIGINT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS telegram_task_drafts_user_idx ON telegram_task_drafts (telegram_user_id, status, id);

ALTER TABLE telegram_bot_state DROP CONSTRAINT IF EXISTS telegram_bot_state_pending_kind_check;
ALTER TABLE telegram_bot_state ADD CONSTRAINT telegram_bot_state_pending_kind_check CHECK (pending_kind IN ('ask', 'return', 'draft'));

-- #5570: сообщение о новом лиде дополняется, когда человек назвался, — помним, куда и что отправили.
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS chat_id BIGINT NULL;
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS message_id BIGINT NULL;
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS space_tenant_id BIGINT NULL;
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS silent BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS edit_pending BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS edit_attempts INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS lead_alerts_space_idx ON lead_alerts (space_tenant_id) WHERE space_tenant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS lead_alerts_edit_idx ON lead_alerts (id) WHERE edit_pending;
