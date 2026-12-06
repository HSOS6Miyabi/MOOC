CREATE TABLE user_email_preferences (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    preferences jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (jsonb_typeof(preferences) = 'object')
);

CREATE FUNCTION email_preference_allows(recipient uuid, category text)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT (value->>category)::boolean FROM system_settings WHERE key='email_preferences'), true)
       AND COALESCE((SELECT (preferences->>category)::boolean FROM user_email_preferences WHERE user_id=recipient), true)
$$;

CREATE FUNCTION apply_notification_email_preferences()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.email_status='pending' AND NOT email_preference_allows(NEW.user_id, NEW.kind) THEN
        NEW.email_status := 'disabled';
    END IF;
    RETURN NEW;
END
$$;

CREATE TRIGGER apply_notification_email_preferences BEFORE INSERT ON user_notifications
FOR EACH ROW EXECUTE FUNCTION apply_notification_email_preferences();
