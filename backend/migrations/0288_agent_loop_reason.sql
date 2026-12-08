-- #5191 п. 4: почему сообщение фонового помощника не доставлено — один код в журнале
-- (limit_day, quiet_hours, duplicate_loop, no_yes_button, not_participant, bad_recipient,
-- rejected_by_check:<какая проверка>, …). Текст подписи — в коде (agent-loops-rules.SKIP_REASONS).
ALTER TABLE agent_loop_runs ADD COLUMN IF NOT EXISTS reason TEXT;
