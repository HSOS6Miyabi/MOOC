-- Notify only, and only after a transaction changes a failed job. Keep alert
-- inserts separate from execution bookkeeping.
CREATE FUNCTION public.smartcourse_signal_failed_job_alert() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.status <> 'failed' THEN RETURN NULL; END IF;
    IF TG_OP = 'UPDATE' THEN
        IF ROW(OLD.id, OLD.status, OLD.updated_at)
            IS NOT DISTINCT FROM ROW(NEW.id, NEW.status, NEW.updated_at)
        THEN RETURN NULL; END IF;
    END IF;
    PERFORM public.smartcourse_signal_scope('security_job_failed', NEW.id);
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_failed_job_alert_events
AFTER INSERT OR UPDATE OF id,status,updated_at ON public.jobs
FOR EACH ROW EXECUTE FUNCTION public.smartcourse_signal_failed_job_alert();

CREATE FUNCTION public.smartcourse_signal_failed_job_alert_policy() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    before_allowed boolean := true;
    after_allowed boolean := true;
    dirty boolean := false;
BEGIN
    IF TG_OP <> 'INSERT' THEN
        IF OLD.key = 'security' THEN
            dirty := true;
            before_allowed := coalesce(OLD.value->>'alerts_enabled','true') = 'true'
                              AND coalesce(OLD.value->>'alert_failed_jobs','true') = 'true';
        END IF;
    END IF;
    IF TG_OP <> 'DELETE' THEN
        IF NEW.key = 'security' THEN
            dirty := true;
            after_allowed := coalesce(NEW.value->>'alerts_enabled','true') = 'true'
                             AND coalesce(NEW.value->>'alert_failed_jobs','true') = 'true';
        END IF;
    END IF;
    IF dirty AND NOT before_allowed AND after_allowed THEN
        PERFORM pg_notify('smartcourse_job_event_v1','security_job_alert_policy');
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_failed_job_alert_policy_events
AFTER INSERT OR DELETE OR UPDATE OF key,value ON public.system_settings
FOR EACH ROW EXECUTE FUNCTION public.smartcourse_signal_failed_job_alert_policy();
