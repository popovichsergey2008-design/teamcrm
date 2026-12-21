-- #5443: письмо от человека — своё имя отправителя («Евгения Попкова, Qevo») и адрес для ответов.
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS from_name VARCHAR(120) NULL;
ALTER TABLE mail_outbox ADD COLUMN IF NOT EXISTS reply_to VARCHAR(320) NULL;
