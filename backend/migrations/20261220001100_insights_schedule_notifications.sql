-- The media workers' 00600 trigger already owns its six task keys.
-- This channel wakes only the API's learning insights schedule and contains
-- no job results, students, credentials, or policy values.
CREATE FUNCTION smartcourse_api_insights_schedule_wake() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'INSERT' THEN
        IF NEW.task_key <> 'learning_insights' THEN RETURN NULL; END IF;
    ELSIF TG_OP = 'DELETE' THEN
        IF OLD.task_key <> 'learning_insights' THEN RETURN NULL; END IF;
    ELSE
        IF NEW.task_key <> 'learning_insights' AND OLD.task_key <> 'learning_insights'
        THEN RETURN NULL; END IF;
        IF ROW(NEW.task_key,NEW.enabled,NEW.run_requested,NEW.next_run_at,NEW.last_status,
               NEW.interval_seconds,NEW.default_interval_seconds,NEW.scope,NEW.manageable)
         IS NOT DISTINCT FROM
           ROW(OLD.task_key,OLD.enabled,OLD.run_requested,OLD.next_run_at,OLD.last_status,
               OLD.interval_seconds,OLD.default_interval_seconds,OLD.scope,OLD.manageable)
        THEN RETURN NULL; END IF;
    END IF;
    PERFORM pg_notify('smartcourse_api_schedule_v1', 'learning_insights');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_api_insights_schedule_wake
AFTER INSERT OR DELETE OR UPDATE OF task_key,enabled,run_requested,next_run_at,last_status,
    interval_seconds,default_interval_seconds,scope,manageable ON scheduled_tasks
FOR EACH ROW EXECUTE FUNCTION smartcourse_api_insights_schedule_wake();
