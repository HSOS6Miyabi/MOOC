-- Archived classes immediately change the student's attendance eligibility.
-- Wake only subscribers to the actual class; the next snapshot rechecks access.
CREATE FUNCTION smartcourse_signal_attendance_archived() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM smartcourse_signal_scope('attendance', NEW.id);
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_attendance_class_archived_events
AFTER UPDATE OF archived ON classes
FOR EACH ROW
WHEN (OLD.archived IS DISTINCT FROM NEW.archived)
EXECUTE FUNCTION smartcourse_signal_attendance_archived();
