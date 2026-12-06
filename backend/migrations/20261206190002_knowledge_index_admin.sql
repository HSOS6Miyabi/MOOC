ALTER TABLE job_scheduling DROP CONSTRAINT job_scheduling_kind_check;
ALTER TABLE job_scheduling ADD CONSTRAINT job_scheduling_kind_check
    CHECK (kind IN ('*','video','document','probe','judge','java_run','quality','similarity','knowledge_index'));
CREATE INDEX jobs_knowledge_index_asset ON jobs ((payload->>'asset_id'), (status IN ('queued','running')) DESC, updated_at DESC, id DESC)
    WHERE kind='knowledge_index';
CREATE UNIQUE INDEX jobs_knowledge_index_active ON jobs ((payload->>'asset_id'))
    WHERE kind='knowledge_index' AND status IN ('queued','running');
