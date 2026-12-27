-- Разовые фоновые работы: сделано — строка есть. Тяжёлую правку данных в миграцию не кладём:
-- её ждёт запуск сервера, а knowledge_chunks с векторным индексом переписывается минутами.
-- Первая работа — 'knowledge.remask' (#5666): старое правило маскировки портило обычные слова
-- («free-ship[SECRET] code»), KnowledgeService один раз переиндексирует такие источники.
CREATE TABLE IF NOT EXISTS one_time_jobs (
  name    VARCHAR(64) PRIMARY KEY,
  done_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
