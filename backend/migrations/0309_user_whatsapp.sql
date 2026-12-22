-- #5467: номер WhatsApp или ник в Telegram для связи — человек оставил его в окне «Пространство готово!».
-- Виден владельцу платформы в консоли («Путь регистраций»), больше нигде.
ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_whatsapp VARCHAR(80) NULL;
ALTER TABLE users ADD COLUMN IF NOT EXISTS contact_whatsapp_at TIMESTAMPTZ NULL;
