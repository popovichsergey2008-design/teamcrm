-- #5268: лиды и клиенты QEVO — карточки на доске «Продажи QEVO» в пространстве QEVO TEAM.
-- Одна строка на человека: почта и телефон в нормальной форме, по ним — без дублей.
CREATE TABLE IF NOT EXISTS sales_leads (
  id              BIGSERIAL PRIMARY KEY,
  tenant_id       BIGINT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,   -- где доска (QEVO TEAM)
  task_id         BIGINT REFERENCES tasks(id) ON DELETE SET NULL,             -- карточка
  email_norm      VARCHAR(254),
  phone_norm      VARCHAR(20),
  space_tenant_id BIGINT REFERENCES tenants(id) ON DELETE SET NULL,           -- пространство лида, если зарегистрировался
  source          VARCHAR(120) NOT NULL,
  paid_at         TIMESTAMPTZ,
  trial_ended_at  TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS sales_leads_email_uq ON sales_leads (tenant_id, email_norm) WHERE email_norm IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS sales_leads_phone_uq ON sales_leads (tenant_id, phone_norm) WHERE phone_norm IS NOT NULL;
CREATE INDEX IF NOT EXISTS sales_leads_space_idx ON sales_leads (space_tenant_id);
