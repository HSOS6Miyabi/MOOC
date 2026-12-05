CREATE INDEX IF NOT EXISTS attempts_similarity_latest_idx
    ON attempts(assessment_id,user_id,submitted_at DESC NULLS LAST,id DESC)
    WHERE status<>'working';
CREATE INDEX IF NOT EXISTS jobs_similarity_history_idx
    ON jobs((payload->>'assessment_id'),created_at DESC,id DESC)
    WHERE kind='similarity';
CREATE INDEX IF NOT EXISTS jobs_attempt_history_idx
    ON jobs((payload->>'attempt_id'),created_at DESC)
    WHERE kind IN ('judge','quality','java_run');
CREATE INDEX IF NOT EXISTS assets_storage_path_idx ON assets(path);
CREATE INDEX IF NOT EXISTS assets_preview_path_idx ON assets(preview_path) WHERE preview_path IS NOT NULL;
CREATE INDEX IF NOT EXISTS storage_deletions_due_idx ON storage_deletions(created_at);
CREATE INDEX IF NOT EXISTS worker_capabilities_updated_idx ON worker_capabilities(updated_at);
