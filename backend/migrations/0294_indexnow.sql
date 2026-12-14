-- #5082 п. 5: IndexNow для qevo.one — что и когда уже отправили в Яндекс и IndexNow.
CREATE TABLE IF NOT EXISTS indexnow_urls (
  url         TEXT PRIMARY KEY,
  lastmod     TEXT NULL,
  sent_at     TIMESTAMPTZ NULL,
  last_status INT NULL
);
-- ключ сайта (32 hex) — один на платформу; файл https://qevo.one/<ключ>.txt отдаёт API
CREATE TABLE IF NOT EXISTS indexnow_key (
  id   SMALLINT PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  key  VARCHAR(64) NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
