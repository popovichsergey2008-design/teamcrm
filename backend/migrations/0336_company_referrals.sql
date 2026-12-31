-- #5755: «Приведите в QEVO другую компанию и получите 1 месяц после её первой оплаты».
-- Итог по каждой приведённой компании — один раз: месяц начислен или почему не засчитана.
-- Кто кого привёл, известно с регистрации (signup_attribution.referrer_tenant_id).
CREATE TABLE IF NOT EXISTS company_referrals (
  company_tenant_id  BIGINT PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
  referrer_tenant_id BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  outcome            VARCHAR(20) NOT NULL,      -- granted | partner | own_staff | same_company | already_in | test | no_term
  granted_until      TIMESTAMPTZ NULL,          -- новый конец срока у пригласившего
  settled_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_company_referrals_referrer ON company_referrals (referrer_tenant_id);
CREATE INDEX IF NOT EXISTS idx_signup_attribution_referrer ON signup_attribution (referrer_tenant_id) WHERE referrer_tenant_id IS NOT NULL;
