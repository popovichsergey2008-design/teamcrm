-- #5338 п. 5: решения собираются и из задач (комментарий постановщика «решили / договорились / итог: …»),
-- а не только из созвонов и чатов. Такое решение — без чата и созвона, с задачей.
ALTER TABLE decisions DROP CONSTRAINT IF EXISTS decisions_one_origin;
ALTER TABLE decisions ADD CONSTRAINT decisions_one_origin
  CHECK (((chat_id IS NULL) <> (meeting_id IS NULL)) OR (chat_id IS NULL AND meeting_id IS NULL AND task_id IS NOT NULL));
CREATE INDEX IF NOT EXISTS decisions_task_idx ON decisions (task_id, decided_at) WHERE task_id IS NOT NULL;
