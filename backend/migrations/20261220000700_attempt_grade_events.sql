-- Internal invalidations only: never put scores, grading or answer data in a notification.
CREATE FUNCTION smartcourse_signal_attempt_grade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    PERFORM smartcourse_signal_scope('attempt', NEW.id);
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_attempt_grade_events
AFTER UPDATE OF score, grading ON attempts
FOR EACH ROW WHEN (OLD.score IS DISTINCT FROM NEW.score OR OLD.grading IS DISTINCT FROM NEW.grading)
EXECUTE FUNCTION smartcourse_signal_attempt_grade();

CREATE FUNCTION smartcourse_signal_assessment_grade_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('assessment', OLD.id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('assessment', NEW.id);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_assessment_grade_policy_update
AFTER UPDATE OF id, class_id, mode, deleted, published, config ON assessments
FOR EACH ROW WHEN (
    ROW(OLD.id, OLD.class_id, OLD.mode, OLD.deleted, OLD.published,
        OLD.config->'release_scores', OLD.config->'closes_at', OLD.config->'allow_late', OLD.config->'late_until')
    IS DISTINCT FROM
    ROW(NEW.id, NEW.class_id, NEW.mode, NEW.deleted, NEW.published,
        NEW.config->'release_scores', NEW.config->'closes_at', NEW.config->'allow_late', NEW.config->'late_until')
)
EXECUTE FUNCTION smartcourse_signal_assessment_grade_policy();
CREATE TRIGGER smartcourse_assessment_grade_policy_delete
AFTER DELETE ON assessments
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_assessment_grade_policy();

CREATE FUNCTION smartcourse_signal_secure_grade_policy() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND ROW(OLD.assessment_id, OLD.enabled, OLD.ends_at)
        IS NOT DISTINCT FROM ROW(NEW.assessment_id, NEW.enabled, NEW.ends_at) THEN
        RETURN NULL;
    END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('assessment', OLD.assessment_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('assessment', NEW.assessment_id);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_secure_grade_policy_events
AFTER INSERT OR DELETE OR UPDATE OF assessment_id, enabled, ends_at ON secure_exams
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_secure_grade_policy();
