-- #5513: аккаунт Telegram того, кто подключил бота, — в карточку лида, в сообщение и в консоль.
ALTER TABLE telegram_accounts ADD COLUMN IF NOT EXISTS username VARCHAR(64) NULL;
ALTER TABLE telegram_accounts ADD COLUMN IF NOT EXISTS tg_name VARCHAR(200) NULL;
-- когда аккаунт записан в карточку лида; NULL — ещё предстоит
ALTER TABLE telegram_accounts ADD COLUMN IF NOT EXISTS lead_synced_at TIMESTAMPTZ NULL;

-- #5514: сообщения о лидах получает не только владелец доски. recipient NULL — владелец, иначе ник.
ALTER TABLE lead_alerts ADD COLUMN IF NOT EXISTS recipient VARCHAR(64) NULL;
ALTER TABLE lead_alerts DROP CONSTRAINT IF EXISTS lead_alerts_status_check;
ALTER TABLE lead_alerts ADD CONSTRAINT lead_alerts_status_check CHECK (status IN ('pending', 'sent', 'mailed', 'skipped'));

-- Чат получателя запоминаем при первом «Старт»: ник потом может перейти к другому человеку.
CREATE TABLE IF NOT EXISTS lead_alert_recipients (
  username VARCHAR(64) PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  bound_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
