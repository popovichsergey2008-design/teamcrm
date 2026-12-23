-- #5495 п. 12: встречи спринта ставились по московскому времени, хотя время в настройках спринта —
-- по часам того, кто их создал (в Нью-Йорке «Обзор» в 15:00 стоял в календаре на 7:00 AM).
-- Переставляем только будущие встречи, которые никто не двигал (updated_at = created_at) и у которых
-- время из настроек совпадает по Москве, но не совпадает по часам владельца: верные не трогаем.
UPDATE calendar_events e
   SET starts_at = (e.starts_at AT TIME ZONE 'Europe/Moscow') AT TIME ZONE u.timezone,
       ends_at   = (e.ends_at   AT TIME ZONE 'Europe/Moscow') AT TIME ZONE u.timezone
  FROM users u, sprints s, sprint_spaces sp
 WHERE u.id = e.created_by
   AND s.tenant_id = e.tenant_id
   AND s.id::text = substring(e.description from '[?]sprint=([0-9]+)')
   AND sp.id = s.space_id
   AND e.series_id IS NOT NULL
   AND e.starts_at > now()
   AND e.updated_at = e.created_at
   AND e.description LIKE '%(QEVO)%?sprint=%'
   AND EXISTS (SELECT 1 FROM pg_timezone_names z WHERE z.name = u.timezone)
   AND to_char(e.starts_at AT TIME ZONE 'Europe/Moscow', 'HH24:MI') IN (sp.start_time, sp.review_time, sp.standup_time)
   AND to_char(e.starts_at AT TIME ZONE u.timezone, 'HH24:MI') NOT IN (sp.start_time, sp.review_time, sp.standup_time);
