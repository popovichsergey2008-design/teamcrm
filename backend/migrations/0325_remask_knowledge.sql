-- #5666: старое правило маскировки портило обычные слова («free-ship[SECRET] code»). Источники таких
-- фрагментов переиндексируются один раз: отпечаток сбрасываем, KnowledgeService поставит их в очередь
-- при старте и запишет настоящий. Настоящие пароли при этом снова скроются.
UPDATE knowledge_chunks SET content_hash = 'remask' WHERE content LIKE '%[SECRET]%';
CREATE INDEX IF NOT EXISTS idx_knowledge_remask ON knowledge_chunks (tenant_id, source_type, source_id) WHERE content_hash = 'remask';
