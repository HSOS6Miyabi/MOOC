-- Test-only. Two empty FK stubs; no account, class or student data.

CREATE TABLE users(id uuid PRIMARY KEY);

CREATE TABLE classes(id uuid PRIMARY KEY);

CREATE TABLE jobs (id uuid PRIMARY KEY, kind text NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'queued',
 progress real NOT NULL DEFAULT 0, result jsonb, error text, tries integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
 locked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());

ALTER TABLE jobs ADD COLUMN owner_id uuid REFERENCES users(id);

ALTER TABLE jobs ADD COLUMN class_id uuid REFERENCES classes(id);

ALTER TABLE jobs ADD COLUMN heartbeat_at timestamptz;

ALTER TABLE jobs ADD COLUMN lease_id uuid;

ALTER TABLE jobs ADD COLUMN log text;

ALTER TABLE jobs ADD COLUMN priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -10 AND 10);

ALTER TABLE jobs ADD COLUMN judge_phase smallint;

ALTER TABLE jobs ADD CONSTRAINT jobs_judge_phase_check
    CHECK (judge_phase IS NULL OR (kind IN ('judge','java_run') AND judge_phase IN (1,2))) NOT VALID;

CREATE INDEX jobs_pending ON jobs(available_at) WHERE status='queued';

CREATE INDEX jobs_attempt ON jobs((payload->>'attempt_id')) WHERE kind IN ('judge','java_run','quality');

CREATE INDEX jobs_updated ON jobs(updated_at DESC,id);

CREATE INDEX IF NOT EXISTS jobs_running_kind_idx ON jobs(kind) WHERE status='running';

CREATE INDEX IF NOT EXISTS jobs_running_heartbeat_idx ON jobs((COALESCE(heartbeat_at,locked_at))) WHERE status='running';

CREATE INDEX IF NOT EXISTS jobs_similarity_history_idx
    ON jobs((payload->>'assessment_id'),created_at DESC,id DESC)
    WHERE kind='similarity';

CREATE INDEX IF NOT EXISTS jobs_attempt_history_idx
    ON jobs((payload->>'attempt_id'),created_at DESC)
    WHERE kind IN ('judge','quality','java_run');

CREATE INDEX jobs_dispatch_priority ON jobs(priority DESC,created_at,id) WHERE status='queued';

CREATE INDEX jobs_knowledge_index_asset ON jobs ((payload->>'asset_id'), (status IN ('queued','running')) DESC, updated_at DESC, id DESC)
    WHERE kind='knowledge_index';

CREATE UNIQUE INDEX jobs_knowledge_index_active ON jobs ((payload->>'asset_id'))
    WHERE kind='knowledge_index' AND status IN ('queued','running');

CREATE INDEX jobs_judge_dispatch_priority
    ON jobs(priority DESC, created_at, id)
    WHERE status='queued' AND kind IN ('judge','java_run','teacher_trial','quality','similarity');

CREATE INDEX CONCURRENTLY jobs_video_compatibility_source_idx
ON jobs ((payload->>'source_asset_id'), (status IN ('queued','running')) DESC, created_at DESC, id DESC)
WHERE kind='video' AND payload#>>'{options,compatibility}'='true';

CREATE UNIQUE INDEX CONCURRENTLY jobs_owned_run_request_idx
    ON jobs (owner_id, (payload->>'attempt_id'), (payload->>'run_request_id'))
    WHERE kind = 'java_run' AND payload ? 'run_request_id';

CREATE TABLE security_alerts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL,
    dedup_key text NOT NULL,
    message text NOT NULL,
    occurrences bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen timestamptz NOT NULL DEFAULT now(),
    acknowledged_at timestamptz,
    acknowledged_by uuid REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(kind,dedup_key)
);

CREATE INDEX security_alerts_time_idx ON security_alerts(last_seen DESC,id);

CREATE INDEX security_alerts_unread_idx ON security_alerts(last_seen DESC) WHERE acknowledged_at IS NULL;

CREATE FUNCTION smartcourse_signal_scope(scope text, object_id uuid) RETURNS void
LANGUAGE sql AS $$
    SELECT pg_notify('smartcourse_job_event_v1', scope || ':' || object_id::text)
    WHERE object_id IS NOT NULL
$$;

CREATE FUNCTION smartcourse_signal_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND
       ROW(OLD.id,OLD.kind,OLD.status,OLD.progress,OLD.result,OLD.error,OLD.log,OLD.tries,
           OLD.created_at,OLD.locked_at,OLD.owner_id,OLD.class_id,OLD.payload)
       IS NOT DISTINCT FROM
       ROW(NEW.id,NEW.kind,NEW.status,NEW.progress,NEW.result,NEW.error,NEW.log,NEW.tries,
           NEW.created_at,NEW.locked_at,NEW.owner_id,NEW.class_id,NEW.payload)
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('job', OLD.id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('job', NEW.id);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_job_events
AFTER INSERT OR DELETE OR UPDATE OF id,kind,status,progress,result,error,log,tries,
    created_at,locked_at,owner_id,class_id,payload ON jobs
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_job();
