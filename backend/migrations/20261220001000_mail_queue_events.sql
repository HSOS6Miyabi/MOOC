-- This internal channel carries no message/user/SMTP data. PostgreSQL coalesces
-- identical payloads inside a transaction and publishes only after commit.
CREATE FUNCTION smartcourse_signal_mail_enqueue() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.email_status <> 'sending' AND
       (NEW.email_status <> 'pending' OR NEW.email_attempts >= 5) THEN
        RETURN NULL;
    END IF;
    IF TG_OP = 'INSERT' OR NEW.email_available_at < OLD.email_available_at OR
        (OLD.email_status <> 'sending' AND
         (OLD.email_status <> 'pending' OR OLD.email_attempts >= 5)) THEN
        PERFORM pg_notify('smartcourse_mail_queue_v1', '');
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_mail_enqueue
AFTER INSERT OR UPDATE OF email_status,email_attempts,email_available_at ON user_notifications
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_mail_enqueue();

CREATE FUNCTION smartcourse_signal_mail_smtp() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF (TG_OP <> 'INSERT' AND OLD.key = 'smtp') OR
       (TG_OP <> 'DELETE' AND NEW.key = 'smtp') THEN
        IF TG_OP <> 'UPDATE' OR ROW(OLD.key,OLD.value) IS DISTINCT FROM ROW(NEW.key,NEW.value) THEN
            PERFORM pg_notify('smartcourse_mail_queue_v1', '');
        END IF;
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_mail_smtp
AFTER INSERT OR DELETE OR UPDATE OF key,value ON system_settings
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_mail_smtp();
