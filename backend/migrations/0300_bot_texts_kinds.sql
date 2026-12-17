-- #5309, пп. 4–5: описания инструментов бота и настройки — те же версии, что у справки и ответов.
ALTER TABLE bot_texts DROP CONSTRAINT IF EXISTS bot_texts_kind_check;
ALTER TABLE bot_texts ADD CONSTRAINT bot_texts_kind_check CHECK (kind IN ('handbook', 'qa', 'tool', 'setting'));
