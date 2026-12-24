-- #5602: версия, которую человек включил для всех, переживает любое обновление приложения.
-- Раньше при старте новый текст из кода сам становился действующим и вытеснял выбор людей.
ALTER TABLE prompt_versions ADD COLUMN IF NOT EXISTS chosen_at TIMESTAMPTZ;
ALTER TABLE prompt_versions ADD COLUMN IF NOT EXISTS chosen_by VARCHAR(200);
COMMENT ON COLUMN prompt_versions.chosen_at IS 'Когда человек включил версию для всех (консоль обучения); пусто — включал только код';

-- прошлые включения — из журнала консоли
UPDATE prompt_versions v SET chosen_at = a.at, chosen_by = a.name
  FROM (SELECT x.target, x.meta->>'to' AS ver, max(x.created_at) AS at, max(p.full_name) AS name
          FROM pc_audit x LEFT JOIN pc_accounts p ON p.id = x.account_id
         WHERE x.action = 'agent.prompt.activate' GROUP BY 1, 2) a
  JOIN prompt_templates t ON t.key = a.target AND t.tenant_id IS NULL
 WHERE v.template_id = t.id AND v.version::text = a.ver;

-- Какой текст справки, ответов, инструментов и настроек был в коде при прошлом запуске:
-- изменился, а в консоли своя версия — новый текст ложится рядом черновиком.
CREATE TABLE IF NOT EXISTS bot_code_texts (
    kind     VARCHAR(16)  NOT NULL,
    name     VARCHAR(120) NOT NULL,
    hash     CHAR(64)     NOT NULL,
    seen_at  TIMESTAMPTZ  NOT NULL DEFAULT now(),
    PRIMARY KEY (kind, name)
);
