-- Dedicated judge workers should not walk older media-only queue entries.
-- Predicate matches JUDGE_CLAIM_SCOPE in backend/src/worker.rs.
CREATE INDEX jobs_judge_dispatch_priority
    ON jobs(priority DESC, created_at, id)
    WHERE status='queued' AND kind IN ('judge','java_run','teacher_trial','quality','similarity');
