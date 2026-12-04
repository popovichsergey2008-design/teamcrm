-- #5166: сообщения коллег на моём языке. Перевод делается нейросетью по требованию и
-- запоминается на сообщение и язык: второй раз та же лента открывается без расходов.
CREATE TABLE IF NOT EXISTS chat_message_translations (
  message_id  BIGINT      NOT NULL REFERENCES chat_messages(id) ON DELETE CASCADE,
  lang        VARCHAR(8)  NOT NULL,          -- на какой язык
  src         VARCHAR(8)  NOT NULL,          -- с какого (по письму: ru / uk / en)
  text        TEXT        NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (message_id, lang)
);
