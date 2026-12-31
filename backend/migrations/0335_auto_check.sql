-- #5753: «Проверка от ИИ» сама при каждой сдаче задачи; выключатель — «Настройки → Приёмка работы».
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS auto_check BOOLEAN NOT NULL DEFAULT TRUE;
-- сообщение с итогом проверки: у него кнопка «Проверить ещё раз», и обновляется оно на месте
ALTER TABLE task_comments ADD COLUMN IF NOT EXISTS check_report_id BIGINT;
