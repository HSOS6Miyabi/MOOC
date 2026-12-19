
-- Independent cache invalidations; no state, worker IDs or admin data in payloads.
CREATE FUNCTION smartcourse_signal_admin_scheduler() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME = 'scheduled_tasks' AND TG_OP = 'UPDATE' THEN
        IF ROW(OLD.task_key,OLD.scope,OLD.manageable,OLD.enabled,OLD.interval_seconds,
               OLD.default_interval_seconds,OLD.run_requested,OLD.last_status,
               CASE WHEN OLD.manageable THEN OLD.next_run_at END,
               CASE WHEN OLD.manageable THEN OLD.last_started_at END)
           IS NOT DISTINCT FROM
           ROW(NEW.task_key,NEW.scope,NEW.manageable,NEW.enabled,NEW.interval_seconds,
               NEW.default_interval_seconds,NEW.run_requested,NEW.last_status,
               CASE WHEN NEW.manageable THEN NEW.next_run_at END,
               CASE WHEN NEW.manageable THEN NEW.last_started_at END)
        THEN RETURN NULL; END IF;
    ELSIF TG_TABLE_NAME = 'scheduled_task_runs' AND TG_OP = 'UPDATE' THEN
        IF ROW(OLD.id,OLD.task_key,OLD.started_at,OLD.finished_at,OLD.succeeded)
           IS NOT DISTINCT FROM
           ROW(NEW.id,NEW.task_key,NEW.started_at,NEW.finished_at,NEW.succeeded)
        THEN RETURN NULL; END IF;
    END IF;
    -- Routine observe() success updates only counters/timestamps for
    -- unmanageable tasks. A status/config change or a recorded run does count.
    PERFORM pg_notify('smartcourse_job_event_v1', 'admin_scheduler');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_site_scheduler_task_events
AFTER INSERT OR DELETE OR UPDATE OF task_key,scope,manageable,enabled,interval_seconds,
    default_interval_seconds,run_requested,last_status,next_run_at,last_started_at ON scheduled_tasks
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_admin_scheduler();

CREATE TRIGGER smartcourse_site_scheduler_run_events
AFTER INSERT OR DELETE OR UPDATE OF id,task_key,started_at,finished_at,succeeded ON scheduled_task_runs
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_admin_scheduler();

CREATE FUNCTION smartcourse_signal_encoders() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := statement_timestamp() - interval '60 seconds';
    was_present boolean := false;
    is_present boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN was_present := OLD.updated_at > cutoff; END IF;
    IF TG_OP <> 'DELETE' THEN is_present := NEW.updated_at > cutoff; END IF;
    IF was_present IS DISTINCT FROM is_present THEN
        PERFORM pg_notify('smartcourse_job_event_v1', 'encoders');
    ELSIF TG_OP = 'UPDATE' AND is_present THEN
        IF ROW(OLD.id,OLD.capabilities) IS DISTINCT FROM ROW(NEW.id,NEW.capabilities) THEN
            PERFORM pg_notify('smartcourse_job_event_v1', 'encoders');
        END IF;
    END IF;
    -- An ordinary fresh-to-fresh heartbeat is silent. Wall-clock expiry
    -- without a database write is not inferred or periodically queried here.
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_site_encoder_events
AFTER INSERT OR DELETE OR UPDATE OF id,capabilities,updated_at ON worker_capabilities
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_encoders();

CREATE FUNCTION smartcourse_signal_admin_knowledge() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.kind <> 'knowledge_index' THEN RETURN NULL; END IF;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.kind <> 'knowledge_index' THEN RETURN NULL; END IF;
    ELSE
        IF (OLD.kind <> 'knowledge_index' AND NEW.kind <> 'knowledge_index') OR
            ROW(OLD.kind,OLD.status) IS NOT DISTINCT FROM ROW(NEW.kind,NEW.status)
        THEN RETURN NULL; END IF;
    END IF;
    PERFORM pg_notify('smartcourse_job_event_v1', 'admin_knowledge');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_site_knowledge_job_events
AFTER INSERT OR DELETE OR UPDATE OF kind,status ON jobs
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_admin_knowledge();
