-- #5705: третий порог лимита ИИ — 90 % (письмо «Лимит ИИ в Qevo почти закончился»)
ALTER TABLE ai_limit_alerts DROP CONSTRAINT IF EXISTS ai_limit_alerts_level_check;
ALTER TABLE ai_limit_alerts ADD CONSTRAINT ai_limit_alerts_level_check CHECK (level IN (80, 90, 100));
