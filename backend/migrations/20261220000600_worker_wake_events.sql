-- The notification contains no user, material, source, or runtime credentials.
-- PostgreSQL emits NOTIFY only after the associated mutation commits.
CREATE FUNCTION smartcourse_worker_job_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' AND OLD.status = 'running'
        AND (TG_OP = 'DELETE' OR NEW.status IS DISTINCT FROM OLD.status
            OR NEW.lease_id IS DISTINCT FROM OLD.lease_id) THEN
        IF OLD.lease_id IS NOT NULL THEN
            PERFORM pg_notify('smartcourse_work_ready_v1', 'retire:' || OLD.id::text || ':' || OLD.lease_id::text);
        ELSE
            PERFORM pg_notify('smartcourse_work_ready_v1', 'queue');
            PERFORM pg_notify('smartcourse_work_ready_v1', 'lease');
        END IF;
    END IF;
    IF TG_OP = 'DELETE' THEN
        IF OLD.status = 'queued' THEN
            PERFORM pg_notify('smartcourse_work_ready_v1', 'queue');
        END IF;
        RETURN NULL;
    END IF;
    IF NEW.status = 'queued' AND (TG_OP = 'INSERT' OR
        ROW(NEW.status,NEW.available_at,NEW.priority,NEW.kind,NEW.payload,NEW.created_at)
            IS DISTINCT FROM ROW(OLD.status,OLD.available_at,OLD.priority,OLD.kind,OLD.payload,OLD.created_at)) THEN
        PERFORM pg_notify('smartcourse_work_ready_v1', 'queue');
    ELSIF NEW.status = 'running' AND (TG_OP = 'INSERT' OR
        ROW(NEW.status,NEW.locked_at,NEW.lease_id) IS DISTINCT FROM ROW(OLD.status,OLD.locked_at,OLD.lease_id)) THEN
        PERFORM pg_notify('smartcourse_work_ready_v1', 'lease');
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_job_wake
AFTER INSERT OR DELETE OR UPDATE OF status,lease_id,locked_at,available_at,priority,kind,payload,created_at ON jobs
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_job_wake();

CREATE FUNCTION smartcourse_worker_attempt_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (TG_OP <> 'INSERT' AND OLD.status='working')
        OR (TG_OP <> 'DELETE' AND NEW.status='working') THEN
        IF TG_OP <> 'UPDATE' OR ROW(NEW.status,NEW.deadline,NEW.auto_submit_retry_at)
                IS DISTINCT FROM ROW(OLD.status,OLD.deadline,OLD.auto_submit_retry_at) THEN
            PERFORM pg_notify('smartcourse_work_ready_v1', 'exam');
        END IF;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_attempt_wake
AFTER INSERT OR DELETE OR UPDATE OF status,deadline,auto_submit_retry_at ON attempts
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_attempt_wake();

CREATE FUNCTION smartcourse_worker_pause_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'UPDATE' OR ROW(NEW.kind,NEW.paused) IS DISTINCT FROM ROW(OLD.kind,OLD.paused) THEN
        PERFORM pg_notify('smartcourse_work_ready_v1', 'queue');
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_pause_wake
AFTER INSERT OR DELETE OR UPDATE OF kind,paused ON job_scheduling
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_pause_wake();

CREATE FUNCTION smartcourse_worker_media_schedule_wake() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE task text;
BEGIN
    task := CASE WHEN TG_OP='DELETE' THEN OLD.task_key ELSE NEW.task_key END;
    IF task NOT IN ('storage_snapshot','storage_deduplication','teaching_reports',
        'asset_retention','expired_uploads','storage_deletions') THEN RETURN NULL;
    END IF;
    IF TG_OP <> 'UPDATE' OR
        ROW(NEW.enabled,NEW.run_requested,NEW.next_run_at,NEW.last_status)
            IS DISTINCT FROM ROW(OLD.enabled,OLD.run_requested,OLD.next_run_at,OLD.last_status) THEN
        PERFORM pg_notify('smartcourse_work_ready_v1', 'scheduled:' || task);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_media_schedule_wake
AFTER INSERT OR DELETE OR UPDATE OF enabled,run_requested,next_run_at,last_status ON scheduled_tasks
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_media_schedule_wake();

CREATE FUNCTION smartcourse_worker_config_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME='system_settings' THEN
        IF (TG_OP='DELETE' AND OLD.key NOT IN ('runtime','ai'))
            OR (TG_OP<>'DELETE' AND NEW.key NOT IN ('runtime','ai')) THEN RETURN NULL;
        END IF;
        IF TG_OP='UPDATE' THEN
            IF NEW.value IS NOT DISTINCT FROM OLD.value THEN RETURN NULL; END IF;
            IF NEW.key = 'runtime' AND NOT EXISTS (
                SELECT 1 FROM unnest(ARRAY['WORKER_CONCURRENCY','VIDEO_CONCURRENCY','DOCUMENT_CONCURRENCY',
                 'MEDIA_METADATA_CONCURRENCY','JUDGE_CONCURRENCY','QUALITY_CONCURRENCY',
                 'SIMILARITY_CONCURRENCY','PISTON_URL','JAVA_RUNTIME_VERSION']) AS watched(key)
                WHERE NEW.value->watched.key IS DISTINCT FROM OLD.value->watched.key
            ) THEN RETURN NULL; END IF;
        END IF;
    ELSIF TG_TABLE_NAME='ai_model_assignments' THEN
        IF (TG_OP='DELETE' AND OLD.feature NOT IN ('default','quality'))
            OR (TG_OP<>'DELETE' AND NEW.feature NOT IN ('default','quality')) THEN RETURN NULL;
        END IF;
        IF TG_OP='UPDATE' AND NEW.provider_id IS NOT DISTINCT FROM OLD.provider_id THEN RETURN NULL; END IF;
    ELSIF TG_TABLE_NAME='ai_model_providers' THEN
        IF TG_OP='UPDATE' AND NOT EXISTS (
            SELECT 1 FROM ai_model_assignments WHERE feature IN ('default','quality') AND provider_id=NEW.id
        ) THEN RETURN NULL; END IF;
    END IF;
    PERFORM pg_notify('smartcourse_work_ready_v1', 'settings');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_config_wake
AFTER INSERT OR DELETE OR UPDATE OF value ON system_settings
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_config_wake();

CREATE TRIGGER smartcourse_worker_ai_assignment_wake
AFTER INSERT OR DELETE OR UPDATE OF provider_id ON ai_model_assignments
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_config_wake();

CREATE TRIGGER smartcourse_worker_ai_provider_wake
AFTER INSERT OR DELETE OR UPDATE OF enabled,base_url,model,api_key ON ai_model_providers
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_config_wake();

-- Legacy payloads may resolve their runtime from the exact stored question/revision.
CREATE FUNCTION smartcourse_worker_legacy_runtime_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME='attempts' THEN
        IF NEW.questions IS DISTINCT FROM OLD.questions AND EXISTS (
            SELECT 1 FROM jobs WHERE status='queued' AND kind='judge' AND NOT payload ? 'judge_runtimes'
                AND payload->>'attempt_id'=NEW.id::text
        ) THEN PERFORM pg_notify('smartcourse_work_ready_v1','queue'); END IF;
    ELSE
        IF ROW(NEW.questions,NEW.revision,NEW.deleted,NEW.purged_at)
           IS DISTINCT FROM ROW(OLD.questions,OLD.revision,OLD.deleted,OLD.purged_at)
           AND EXISTS (SELECT 1 FROM jobs WHERE status='queued' AND kind='teacher_trial'
               AND NOT payload ? 'judge_runtimes' AND payload->>'assessment_id'=NEW.id::text)
        THEN PERFORM pg_notify('smartcourse_work_ready_v1','queue'); END IF;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_worker_attempt_runtime_wake
AFTER UPDATE OF questions ON attempts FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_legacy_runtime_wake();

CREATE TRIGGER smartcourse_worker_assessment_runtime_wake
AFTER UPDATE OF questions,revision,deleted,purged_at ON assessments
FOR EACH ROW EXECUTE FUNCTION smartcourse_worker_legacy_runtime_wake();
