-- #5489: итог рабочего чата за день собирается один раз; ТЗ длиннее 2000 знаков в Инфоцентр не попадали —
-- запись молча отклоняло ограничение на текст
CREATE TABLE IF NOT EXISTS hub_chat_days (
  chat_id BIGINT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  project_id BIGINT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  day DATE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, project_id, day)
);
ALTER TABLE project_hub_items DROP CONSTRAINT IF EXISTS project_hub_items_body_check;
ALTER TABLE project_hub_items ADD CONSTRAINT project_hub_items_body_check CHECK (body IS NULL OR char_length(body) <= 8000);
