-- #5239 п. 5 (13.12, решение Бориса и Сергея): «База знаний для всех» — файлы о QEVO, которые
-- бот читает во ВСЕХ пространствах. Хранятся на нашем сервере, правятся в «Обучении агента»
-- (owner.qevo.one) без выкладки, с версиями и откатом. Индексируются один раз — регламентом в
-- пространстве платформы; поиск бота в любом пространстве подмешивает их к своему справочнику.
CREATE TABLE IF NOT EXISTS platform_kb (
  id            BIGSERIAL PRIMARY KEY,
  slug          VARCHAR(120) NOT NULL,
  version       INT NOT NULL,
  title         VARCHAR(200) NOT NULL,
  file_name     VARCHAR(200) NOT NULL,
  body          TEXT NOT NULL,
  -- active — эту версию читает бот; old — прежняя (можно вернуть); removed — файл убран
  status        VARCHAR(10) NOT NULL DEFAULT 'active',
  regulation_id BIGINT NULL,
  note          VARCHAR(500) NULL,
  created_by_pc BIGINT NULL,
  created_by_name VARCHAR(200) NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (slug, version)
);
CREATE INDEX IF NOT EXISTS idx_platform_kb_slug ON platform_kb (slug, status);
