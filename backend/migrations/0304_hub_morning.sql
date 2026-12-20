-- #5339: утренний обход Инфоцентра — свой час у проекта (по умолчанию 06:00, до начала
-- рабочего дня) и кому слать утреннюю сводку (по умолчанию — ответственный за проект).
ALTER TABLE projects ADD COLUMN IF NOT EXISTS hub_librarian_hour smallint NOT NULL DEFAULT 6;
ALTER TABLE projects ADD COLUMN IF NOT EXISTS hub_summary_to bigint;
-- журнал обхода в консоли владельца: кому ушла сводка
ALTER TABLE hub_librarian_runs ADD COLUMN IF NOT EXISTS summary_to bigint;
