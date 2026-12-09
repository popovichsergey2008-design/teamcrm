-- #5175 (ТЗ учёта переходов v2, часть В): метки рекламы при регистрации.
-- signup_utm_* — последнее касание, рядом yclid (клик Директа) и qv_go (короткая ссылка /go/);
-- signup_first_touch — те же метки первого касания. Ни IP, ни почты, ни cookie здесь нет.
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS signup_yclid VARCHAR(64) NULL;
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS signup_qv_go VARCHAR(40) NULL;
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS signup_first_touch JSONB NULL;
CREATE INDEX IF NOT EXISTS idx_signup_attribution_tenant ON signup_attribution (tenant_id);
