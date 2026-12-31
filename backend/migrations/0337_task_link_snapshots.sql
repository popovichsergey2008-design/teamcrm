-- #5758: как выглядела страница или документ по ссылке из ТЗ, когда задачу поставили.
-- Проверка при сдаче сравнивает с этим сама. Файлы — снимки (files), текст — для сравнения слов.
CREATE TABLE IF NOT EXISTS task_link_snapshots (
  id        BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  task_id   BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  url       TEXT NOT NULL CHECK (char_length(url) <= 2000),
  title     TEXT NULL,
  body      TEXT NOT NULL DEFAULT '',
  shots     JSONB NOT NULL DEFAULT '[]'::jsonb,   -- [{fileId, name, view}]
  taken_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (task_id, url)
);
CREATE INDEX IF NOT EXISTS idx_task_link_snapshots_tenant ON task_link_snapshots (tenant_id, taken_at DESC);
