-- #5506: «пришли отчёт завтра к 15:00» — час срока у черновика задачи из сообщения (день хранился, время терялось)
ALTER TABLE chat_task_drafts ADD COLUMN IF NOT EXISTS deadline_time TIME NULL;
