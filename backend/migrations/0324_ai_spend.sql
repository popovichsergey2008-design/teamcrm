-- #5618: расход ИИ по поставщикам и предупреждения «деньги кончаются».
-- purpose = 'check' — проверка из «Обучения агента», а не работа людей.
-- real_* — токены по счёту поставщика (usage в ответе). Лимиты компаний считаются по прежним
-- input_tokens/output_tokens, их это не меняет.
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS purpose VARCHAR(16);
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS real_input_tokens INT;
ALTER TABLE ai_usage ADD COLUMN IF NOT EXISTS real_output_tokens INT;
CREATE INDEX IF NOT EXISTS idx_ai_usage_created ON ai_usage (created_at);
CREATE INDEX IF NOT EXISTS idx_ai_usage_check ON ai_usage (created_at) WHERE purpose = 'check';

CREATE TABLE IF NOT EXISTS ai_money_alerts (
    id          BIGSERIAL PRIMARY KEY,
    provider    VARCHAR(16) NOT NULL,
    kind        VARCHAR(8)  NOT NULL CHECK (kind IN ('low', 'empty')),
    details     JSONB       NOT NULL DEFAULT '{}',
    recipients  JSONB       NOT NULL DEFAULT '[]',
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
    closed_at   TIMESTAMPTZ
);
-- одно открытое предупреждение на поставщика и вид — сколько бы процессов ни заметили
CREATE UNIQUE INDEX IF NOT EXISTS uniq_ai_money_alert_open ON ai_money_alerts (provider, kind) WHERE closed_at IS NULL;
