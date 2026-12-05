ALTER TABLE users
    ADD COLUMN identity_source text NOT NULL DEFAULT 'legacy',
    ADD COLUMN phone text NOT NULL DEFAULT '',
    ADD COLUMN bio text NOT NULL DEFAULT '',
    ADD COLUMN profile_overrides text[] NOT NULL DEFAULT '{}';
