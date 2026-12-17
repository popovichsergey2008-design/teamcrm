-- #5309, п. 3: справка бота и база вопросов-ответов — с версиями, как промпты:
-- черновик → песочница (пространство платформы) → «Включить для всех» (человек) → откат.
-- Текст из кода (backend/handbook/*.md, support/qa-base.data.json) — исходный; активная версия здесь его заменяет.
CREATE TABLE IF NOT EXISTS bot_texts (
    id          BIGSERIAL PRIMARY KEY,
    kind        VARCHAR(16)  NOT NULL CHECK (kind IN ('handbook', 'qa')),
    name        VARCHAR(120) NOT NULL,
    version     INT          NOT NULL,
    body        JSONB        NOT NULL,
    status      VARCHAR(12)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'sandbox', 'active', 'old')),
    note        TEXT,
    created_by  VARCHAR(200),
    created_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    UNIQUE (kind, name, version)
);
CREATE INDEX IF NOT EXISTS bot_texts_live ON bot_texts (kind, status) WHERE status IN ('sandbox', 'active');
