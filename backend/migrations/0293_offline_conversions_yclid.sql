-- #5080 п. 1c-4 (ТЗ 08.12): офлайн-конверсии в Метрику по yclid, а не по ClientID.
-- ClientID — cookie-идентификатор, по ТЗ (п. 1c-1) его не храним: собранные значения стираем.
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS team_created_at TIMESTAMPTZ NULL;
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS conv_registration_sent_at TIMESTAMPTZ NULL;
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS conv_team_sent_at TIMESTAMPTZ NULL;
UPDATE signup_attribution SET metrika_client_id = NULL WHERE metrika_client_id IS NOT NULL;
-- уже названные пространства: время создания неизвестно точно — берём время регистрации, отправлять их не будем (старше 21 дня)
UPDATE signup_attribution a SET team_created_at = a.signup_at
  FROM tenants t WHERE t.id = a.tenant_id AND a.team_created_at IS NULL AND t.name <> 'Моё пространство' AND a.signup_at < now() - interval '1 day';
