-- #5406: ручные отрезки времени и правка своих записей.
-- manual — отрезок добавлен или исправлен руками (в карточке видна пометка);
-- edited_at — когда правили; note — что делал (необязательно);
-- still_running_notified_at — напоминание «таймер всё ещё идёт» уже отправлено по этой записи.
ALTER TABLE time_logs
  ADD COLUMN IF NOT EXISTS manual boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS edited_at timestamptz,
  ADD COLUMN IF NOT EXISTS note text,
  ADD COLUMN IF NOT EXISTS still_running_notified_at timestamptz;

-- отчёт «Время» за период по пространству
CREATE INDEX IF NOT EXISTS idx_time_logs_tenant_start ON time_logs (tenant_id, timestamp_start);
