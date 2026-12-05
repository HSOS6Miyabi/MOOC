ALTER TABLE users
    ADD COLUMN identity_source text NOT NULL DEFAULT 'legacy',
    ADD COLUMN phone text NOT NULL DEFAULT '',
    ADD COLUMN bio text NOT NULL DEFAULT '',
    ADD COLUMN profile_overrides text[] NOT NULL DEFAULT '{}';

ALTER TABLE login_flows
    ADD COLUMN source_id text NOT NULL DEFAULT 'default',
    ADD COLUMN return_to text NOT NULL DEFAULT '/';
DELETE FROM login_flows;
