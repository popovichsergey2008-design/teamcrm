-- #5537: стикеры напоминают в срок, в 9:00 и в 12:00; ответил на одном устройстве — гаснет на остальных.
-- dated_at — когда стикер поставили на этот день: созданный в 10:00 не попадает в утренний список задним числом.
ALTER TABLE stickers ADD COLUMN IF NOT EXISTS dated_at TIMESTAMPTZ NOT NULL DEFAULT now();
UPDATE stickers SET dated_at = created_at;
ALTER TABLE sticker_prefs ADD COLUMN IF NOT EXISTS noon_on DATE NULL;

-- Отправленные напоминания: какие стикеры в нём, что погасить во «Входящих» и какое сообщение поправить в Telegram.
CREATE TABLE IF NOT EXISTS sticker_reminders (
  id            BIGSERIAL PRIMARY KEY,
  tenant_id     BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  user_id       BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind          VARCHAR(8) NOT NULL,   -- time | morning | noon
  sticker_ids   BIGINT[] NOT NULL,
  title         TEXT NOT NULL,
  path          TEXT NOT NULL,
  tg_chat_id    TEXT NULL,
  tg_message_id BIGINT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at     TIMESTAMPTZ NULL
);
CREATE INDEX IF NOT EXISTS idx_sticker_reminders_open ON sticker_reminders (user_id) WHERE closed_at IS NULL;
