-- #5110: правил вышло слишком много (до 40 на файл, вместе с новостями и разовыми правками) — прочитать
-- изученное заново по новым правилам. Непроверенные правила сменятся при чтении, проверенные человеком остаются.
UPDATE hub_learned_items SET hash = 'relearn' WHERE hash <> 'unread';

-- О непрочитанных файлах проектов без ответственного сказать было некому — теперь скажем владельцу пространства
DELETE FROM hub_learned_items l USING project_hub_items i, projects p
 WHERE l.item_id = i.id AND p.id = i.project_id AND l.hash = 'unread' AND p.hub_summary_to IS NULL AND p.owner_user_id IS NULL;
