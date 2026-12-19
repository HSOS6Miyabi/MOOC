-- NULL preserves pre-upgrade clients and non-local sign-in methods.
-- The browser's persistence preference is not an authentication or expiry grant.
ALTER TABLE sessions ADD COLUMN remember_login boolean;
