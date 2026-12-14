-- #5080 п. 2c-1: напоминание исполнителю о поручении со встречи — накануне и в день срока, по разу.
CREATE TABLE IF NOT EXISTS meeting_task_reminders (
  task_id  BIGINT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind     VARCHAR(12) NOT NULL,
  deadline TIMESTAMPTZ NOT NULL,
  sent_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (task_id, kind, deadline)
);
