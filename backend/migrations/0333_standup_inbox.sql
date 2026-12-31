-- #5746: во «Входящих» — только свежий черновик стендапа; прежние уходят в «Готово».
UPDATE notification_inbox n SET done_at = now(), read_at = COALESCE(read_at, now())
 WHERE n.event_key = 'sprint' AND n.path LIKE '%standup=%' AND n.done_at IS NULL
   AND EXISTS (SELECT 1 FROM notification_inbox m
                WHERE m.user_id = n.user_id AND m.event_key = 'sprint' AND m.path LIKE '%standup=%' AND m.id > n.id);
