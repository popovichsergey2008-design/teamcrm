-- #5661: стикер напоминает заранее — за 30, 15, 5 минут и в срок; за сколько — выбирает человек.
-- last_lead — за сколько минут уже напомнили (NULL — ещё ни разу).
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS remind_before INT[] NOT NULL DEFAULT '{30,15,5,0}';
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS last_lead INT NULL;
-- выбор из последнего нового стикера — для следующих, в том числе созданных ботом и в Telegram
ALTER TABLE sticker_prefs ADD COLUMN IF NOT EXISTS remind_before INT[] NULL;

-- Напоминание бота: «Отложить» и сообщение в Telegram, которое правим после ответа.
ALTER TABLE ai_reminders ADD COLUMN IF NOT EXISTS snooze_until TIMESTAMPTZ NULL;
ALTER TABLE ai_reminders ADD COLUMN IF NOT EXISTS tg_chat_id TEXT NULL;
ALTER TABLE ai_reminders ADD COLUMN IF NOT EXISTS tg_message_id BIGINT NULL;
CREATE INDEX IF NOT EXISTS idx_ai_reminders_snooze ON ai_reminders (snooze_until) WHERE snooze_until IS NOT NULL;
