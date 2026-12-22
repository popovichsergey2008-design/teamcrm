-- #5478: свой месячный лимит токенов ИИ у пространства (премиум-клиентам больше общего).
-- NULL — общий лимит сервера (AI_TRIAL_TOKENS, по умолчанию 1 000 000).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS ai_token_limit BIGINT NULL;
ALTER TABLE tenants DROP CONSTRAINT IF EXISTS tenants_ai_token_limit_chk;
ALTER TABLE tenants ADD CONSTRAINT tenants_ai_token_limit_chk CHECK (ai_token_limit IS NULL OR ai_token_limit > 0);
