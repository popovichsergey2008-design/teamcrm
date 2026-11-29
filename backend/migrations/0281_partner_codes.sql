-- #5039 (ТЗ сайта, п. 9 и 22): партнёрские коды, скидка 5 % клиентам партнёра, ClientID Метрики.
--
-- Код партнёра приходит при регистрации (поле «Промокод» → ?ref= → cookie qevo_partner сайта).
-- Действительный код запоминается у пространства один раз (tenants.signup_ref) и даёт скидку
-- 5 % на подписку 12 месяцев с первой оплаты. В оплате храним сумму до скидки и скидку —
-- для расчёта с партнёром.

CREATE TABLE IF NOT EXISTS partner_codes (
  code         VARCHAR(80)  PRIMARY KEY,           -- как выдали партнёру; сравнение без учёта регистра
  partner_name VARCHAR(160) NOT NULL,
  is_active    BOOLEAN      NOT NULL DEFAULT true,
  is_test      BOOLEAN      NOT NULL DEFAULT false,
  created_at   TIMESTAMPTZ  NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_partner_codes_upper ON partner_codes (upper(code));

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS signup_ref VARCHAR(80);
CREATE INDEX IF NOT EXISTS idx_tenants_signup_ref ON tenants (upper(signup_ref)) WHERE signup_ref IS NOT NULL;

ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS partner_code VARCHAR(80);
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS metrika_client_id VARCHAR(40);

ALTER TABLE billing_payments ADD COLUMN IF NOT EXISTS amount_before_rub NUMERIC(12,2);
ALTER TABLE billing_payments ADD COLUMN IF NOT EXISTS discount_rub NUMERIC(12,2);
ALTER TABLE billing_payments ADD COLUMN IF NOT EXISTS partner_code VARCHAR(80);

-- Два тестовых кода для приёмки (п. 3 ТЗ): промокод из поля должен перекрывать код из ссылки.
INSERT INTO partner_codes (code, partner_name, is_test) VALUES
  ('QEVO-TEST-A', 'Тестовый партнёр A', true),
  ('QEVO-TEST-B', 'Тестовый партнёр B', true)
ON CONFLICT DO NOTHING;
