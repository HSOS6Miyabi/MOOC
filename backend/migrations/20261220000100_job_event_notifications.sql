
-- Transactional invalidation only. Notifications carry scope UUIDs, never
-- credentials, exam text, traces, job results, or authorization decisions.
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

-- Updating only heartbeat_at/lease_id or touching updated_at is not a state event.
CREATE TRIGGER smartcourse_job_events
AFTER INSERT OR DELETE OR UPDATE OF id,kind,status,progress,result,error,log,tries,
    created_at,locked_at,owner_id,class_id,payload ON jobs
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_job();

CREATE FUNCTION smartcourse_signal_user() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('user', (to_jsonb(OLD)->>TG_ARGV[0])::uuid);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('user', (to_jsonb(NEW)->>TG_ARGV[0])::uuid);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_user_events
AFTER INSERT OR DELETE OR UPDATE OF id,enabled,platform_role,username,display_name,
    student_no,email,department,avatar_asset_id ON users
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('id');
CREATE TRIGGER smartcourse_session_events
AFTER DELETE OR UPDATE OF user_id,token,expires_at,mfa_verified_at ON sessions
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');
CREATE TRIGGER smartcourse_token_events
AFTER DELETE OR UPDATE OF user_id,token_hash,expires_at,revoked_at,created_at,read_only ON integration_tokens
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');
CREATE TRIGGER smartcourse_mfa_presence_events
AFTER INSERT OR DELETE OR UPDATE OF user_id ON mfa_factors
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');
CREATE TRIGGER smartcourse_member_events
AFTER INSERT OR DELETE OR UPDATE OF user_id,class_id,status,role ON members
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');
CREATE TRIGGER smartcourse_assignment_events
AFTER INSERT OR DELETE OR UPDATE ON authorization_assignments
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');
CREATE TRIGGER smartcourse_exam_participant_events
AFTER INSERT OR DELETE OR UPDATE OF user_id,policy_id ON secure_exam_participants
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_user('user_id');

CREATE FUNCTION smartcourse_signal_role_change() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_role uuid;
    next_role_id uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN previous_role := OLD.role_id; END IF;
    IF TG_OP <> 'DELETE' THEN next_role_id := NEW.role_id; END IF;
    PERFORM smartcourse_signal_scope('user', a.user_id)
    FROM authorization_assignments a
    WHERE a.role_id = previous_role OR a.role_id = next_role_id;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_role_permission_events
AFTER INSERT OR DELETE OR UPDATE ON authorization_role_permissions
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_role_change();

CREATE FUNCTION smartcourse_signal_jobs_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM pg_notify('smartcourse_job_event_v1','jobs_policy');
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_class_policy_events
AFTER DELETE OR UPDATE OF id,organization_id,deleted_at,owner_id ON classes
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_jobs_policy();
CREATE TRIGGER smartcourse_organization_policy_events
AFTER DELETE OR UPDATE ON organization_units
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_jobs_policy();
CREATE TRIGGER smartcourse_class_feature_events
AFTER INSERT OR DELETE OR UPDATE ON class_feature_settings
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_jobs_policy();

CREATE FUNCTION smartcourse_signal_settings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (TG_OP <> 'INSERT' AND OLD.key IN ('security','features')) OR
       (TG_OP <> 'DELETE' AND NEW.key IN ('security','features')) THEN
        IF TG_OP <> 'UPDATE' OR ROW(OLD.key,OLD.value) IS DISTINCT FROM ROW(NEW.key,NEW.value) THEN
            PERFORM pg_notify('smartcourse_job_event_v1','access_policy');
        END IF;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_access_setting_events
AFTER INSERT OR DELETE OR UPDATE OF key,value ON system_settings
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_settings();

CREATE FUNCTION smartcourse_signal_attempt() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND
       ROW(OLD.id,OLD.user_id,OLD.assessment_id,OLD.status,OLD.deadline,OLD.session_token)
       IS NOT DISTINCT FROM
       ROW(NEW.id,NEW.user_id,NEW.assessment_id,NEW.status,NEW.deadline,NEW.session_token)
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('attempt', OLD.id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('attempt', NEW.id);
    END IF;
    IF TG_OP <> 'UPDATE' OR ROW(OLD.user_id,OLD.assessment_id,OLD.status,OLD.deadline)
                           IS DISTINCT FROM ROW(NEW.user_id,NEW.assessment_id,NEW.status,NEW.deadline) THEN
        IF TG_OP <> 'INSERT' THEN PERFORM smartcourse_signal_scope('user', OLD.user_id); END IF;
        IF TG_OP <> 'DELETE' THEN PERFORM smartcourse_signal_scope('user', NEW.user_id); END IF;
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_attempt_access_events
AFTER INSERT OR DELETE OR UPDATE OF id,user_id,assessment_id,status,deadline,session_token ON attempts
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_attempt();

CREATE FUNCTION smartcourse_signal_secure_window() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_id uuid;
    current_id uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND ROW(OLD.id,OLD.assessment_id,OLD.enabled,OLD.starts_at,OLD.ends_at)
       IS NOT DISTINCT FROM ROW(NEW.id,NEW.assessment_id,NEW.enabled,NEW.starts_at,NEW.ends_at)
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN previous_id := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN current_id := NEW.id; END IF;
    PERFORM smartcourse_signal_scope('user', p.user_id)
    FROM secure_exam_participants p WHERE p.policy_id=previous_id OR p.policy_id=current_id;
    -- Attempt viewers not on a newly enabled roster can also lose rights.
    PERFORM pg_notify('smartcourse_job_event_v1','jobs_policy');
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_secure_window_events
AFTER INSERT OR DELETE OR UPDATE OF id,assessment_id,enabled,starts_at,ends_at ON secure_exams
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_secure_window();

CREATE FUNCTION smartcourse_signal_assessment_policy() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_id uuid;
    current_id uuid;
BEGIN
    IF TG_OP = 'UPDATE' AND
       ROW(OLD.id,OLD.class_id,OLD.deleted,OLD.published,OLD.mode,
           OLD.config->'restrict_browser',OLD.config->'single_session',
           OLD.config->'allow_late',OLD.config->'late_until',OLD.config->'closes_at')
       IS NOT DISTINCT FROM
       ROW(NEW.id,NEW.class_id,NEW.deleted,NEW.published,NEW.mode,
           NEW.config->'restrict_browser',NEW.config->'single_session',
           NEW.config->'allow_late',NEW.config->'late_until',NEW.config->'closes_at')
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN previous_id := OLD.id; END IF;
    IF TG_OP <> 'DELETE' THEN current_id := NEW.id; END IF;
    PERFORM smartcourse_signal_scope('user', protected_user.user_id)
    FROM (
        SELECT t.user_id FROM attempts t
        WHERE t.status='working' AND (t.assessment_id=previous_id OR t.assessment_id=current_id)
        UNION
        SELECT p.user_id FROM secure_exam_participants p JOIN secure_exams s ON s.id=p.policy_id
        WHERE s.enabled AND (s.assessment_id=previous_id OR s.assessment_id=current_id)
    ) AS protected_user;
    PERFORM pg_notify('smartcourse_job_event_v1','jobs_policy');
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_assessment_access_events
AFTER DELETE OR UPDATE OF id,class_id,deleted,published,mode,config ON assessments
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_assessment_policy();
