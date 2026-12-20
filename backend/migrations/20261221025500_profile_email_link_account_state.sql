-- Additive account-state stage only, not a standalone app release.
-- Never store a verification link, token hash, nonce, target address or expiry.
ALTER TABLE public.users
    ADD COLUMN email_verification_revision integer NOT NULL DEFAULT 0
        CHECK (email_verification_revision >= 0),
    ADD COLUMN email_verification_last_sent_at timestamptz;

CREATE OR REPLACE FUNCTION public.invalidate_user_email_verification() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.email IS DISTINCT FROM OLD.email THEN
        NEW.email_verified_at := NULL;
    END IF;
    IF NEW.email IS DISTINCT FROM OLD.email
        OR NEW.email_verified_at IS DISTINCT FROM OLD.email_verified_at
        OR NEW.enabled IS DISTINCT FROM OLD.enabled THEN
        NEW.email_verification_revision := OLD.email_verification_revision + 1;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER users_email_verification_changed ON public.users;
CREATE TRIGGER users_email_verification_changed
    BEFORE UPDATE OF email, email_verified_at, enabled ON public.users
    FOR EACH ROW EXECUTE FUNCTION public.invalidate_user_email_verification();
