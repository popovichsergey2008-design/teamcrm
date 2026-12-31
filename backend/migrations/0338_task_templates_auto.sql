-- #1377: шаблон ставит проект и наблюдателей, а ИИ собирает шаблоны сам по однотипным задачам.
ALTER TABLE task_templates
  ADD COLUMN IF NOT EXISTS project_id  BIGINT NULL REFERENCES projects(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS watcher_ids JSONB  NOT NULL DEFAULT '[]'::jsonb,
  -- По скольким задачам шаблон собран автоматически. NULL — шаблон завёл человек.
  ADD COLUMN IF NOT EXISTS auto_tasks  INT    NULL;

-- Что уже собирали. Строка живёт и после удаления шаблона: человек убрал — второй раз не предлагаем.
CREATE TABLE IF NOT EXISTS task_template_sources (
  id          BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  tenant_id   BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  -- «tag:<проект>:<тег>» или «text:<номер задачи-образца>»
  basis       TEXT   NOT NULL,
  -- название-образец без цифр: по нему узнаём ту же группу, когда она подросла
  sample      TEXT   NOT NULL DEFAULT '',
  template_id BIGINT NULL REFERENCES task_templates(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, basis)
);
