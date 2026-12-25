-- Existing sessions and clients which omit the preference remain persistent.
-- Persist the mode across MFA token rotation; the cookie itself is not authority.
ALTER TABLE public.sessions ADD COLUMN remember_login boolean NOT NULL DEFAULT true;
