ALTER TABLE users ADD COLUMN email_verified_at timestamptz;

CREATE FUNCTION invalidate_user_email_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.email IS DISTINCT FROM OLD.email THEN
        NEW.email_verified_at := NULL;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER users_email_verification_changed
    BEFORE UPDATE OF email ON users
    FOR EACH ROW EXECUTE FUNCTION invalidate_user_email_verification();

CREATE TABLE profile_email_challenges (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    email text NOT NULL,
    code_hash text NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz NOT NULL,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts BETWEEN 0 AND 5)
);
