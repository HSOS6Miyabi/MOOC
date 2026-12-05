CREATE INDEX IF NOT EXISTS exam_events_attempt_created_idx ON exam_events (attempt_id, created_at DESC);
