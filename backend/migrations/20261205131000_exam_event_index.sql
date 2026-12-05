CREATE INDEX IF NOT EXISTS exam_events_attempt_created_idx ON exam_events (attempt_id, created_at DESC);
CREATE INDEX IF NOT EXISTS attempts_working_user_idx ON attempts (user_id, started_at) WHERE status='working';
