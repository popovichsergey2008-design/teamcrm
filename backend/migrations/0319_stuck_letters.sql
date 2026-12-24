-- #5530: письма застрявшим на регистрации через 5 минут. Только тем, кто зарегистрировался
-- после выкладки: у прежних регистраций stuck_letters остаётся false.
ALTER TABLE signup_attribution ADD COLUMN IF NOT EXISTS stuck_letters BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE signup_attribution ALTER COLUMN stuck_letters SET DEFAULT true;
