-- #5672: третье предупреждение — остаток у поставщика долго не удаётся узнать.
ALTER TABLE ai_money_alerts DROP CONSTRAINT IF EXISTS ai_money_alerts_kind_check;
ALTER TABLE ai_money_alerts ADD CONSTRAINT ai_money_alerts_kind_check CHECK (kind IN ('low', 'empty', 'unknown'));
