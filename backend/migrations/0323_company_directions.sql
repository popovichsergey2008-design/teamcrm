-- #5594, п. 4: направления работы — по сфере компании (сметы, закупки, монтаж, приёмка) и свои.
-- Пусто — прежний общий список (бэкенд, фронтенд, контент…): у работающих компаний ничего не меняется.
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS directions TEXT[] NULL;
-- своё направление хранится кодом «own:<название>» — в прежние 24 и 16 знаков не помещается
ALTER TABLE user_skills ALTER COLUMN skill TYPE VARCHAR(64);
ALTER TABLE org_reassign_log ALTER COLUMN skill TYPE VARCHAR(64);
