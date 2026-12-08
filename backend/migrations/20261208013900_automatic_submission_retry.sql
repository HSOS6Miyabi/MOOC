ALTER TABLE attempts ADD COLUMN auto_submit_retry_at timestamptz;

CREATE INDEX attempts_auto_submit_due_idx
    ON attempts ((GREATEST(deadline, auto_submit_retry_at)), id)
    WHERE status='working';
