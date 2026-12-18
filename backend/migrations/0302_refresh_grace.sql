-- #5341 п. 1: обновление входа из двух вкладок или на перезагрузке выкидывало на форму входа —
-- токен одноразовый, второй запрос с ним же получал 401. Теперь у сменённого токена есть
-- короткое окно: кем сменён (replaced_by) и когда (rotated_at).
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS rotated_at  TIMESTAMPTZ NULL;
ALTER TABLE refresh_tokens ADD COLUMN IF NOT EXISTS replaced_by BIGINT NULL;
