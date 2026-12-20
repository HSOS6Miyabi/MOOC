-- no-transaction
-- Student insights shows the entire history, not only uncleared alerts.
CREATE INDEX CONCURRENTLY learning_alerts_student_history_idx
    ON learning_alerts (class_id, student_id, opened_at DESC);
