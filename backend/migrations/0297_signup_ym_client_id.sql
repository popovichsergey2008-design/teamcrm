-- #5039 п. 1: ClientID Метрики при первой регистрации (только с согласием на аналитику);
-- офлайн-конверсии «за сутки» выгружаются по нему: ClientId, Target, DateTime.
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS signup_ym_client_id VARCHAR(32) NULL;
