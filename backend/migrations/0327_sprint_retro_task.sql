-- #5660: какая задача выросла из вывода спринта. Раньше её узнавали по названию «Ретро Спринт N» —
-- в английской версии и у переименованных спринтов это не работало, а одинаковые выводы копились.
ALTER TABLE sprints ADD COLUMN IF NOT EXISTS retro_task_id BIGINT REFERENCES tasks(id) ON DELETE SET NULL;
UPDATE sprints s SET retro_task_id = (
  SELECT max(t.id) FROM tasks t
   WHERE t.tenant_id = s.tenant_id AND (starts_with(t.title, 'Ретро ' || s.name || ': ') OR starts_with(t.title, 'Retro ' || s.name || ': ')))
 WHERE s.status = 'closed' AND s.retro_task_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_sprints_retro_task ON sprints (retro_task_id) WHERE retro_task_id IS NOT NULL;
