-- #5497: письма А, Б и В новым клиентам уходят сами. Только тем, кто зарегистрировался после
-- выкладки: у прежних регистраций auto_letters остаётся false — им пишут вручную.
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS auto_letters BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE signup_attribution ALTER COLUMN auto_letters SET DEFAULT true;
-- первый вход в приложение: от него считается срок письма А
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS first_login_at TIMESTAMPTZ NULL;
-- отметка из консоли владельца: «Ответил» или «Не писать» — письма А, Б и В больше не идут
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS letters_stop VARCHAR(12) NULL CHECK (letters_stop IN ('replied', 'no_write'));
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS letters_stop_at TIMESTAMPTZ NULL;
