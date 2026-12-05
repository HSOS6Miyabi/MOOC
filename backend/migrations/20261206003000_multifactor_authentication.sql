ALTER TABLE sessions ADD COLUMN primary_authenticated_at timestamptz;
ALTER TABLE sessions ADD COLUMN mfa_verified_at timestamptz;

CREATE TABLE mfa_factors (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('totp','passkey')),
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    credential_id bytea UNIQUE,
    credential jsonb,
    secret bytea,
    last_counter bigint NOT NULL DEFAULT -1,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz,
    CHECK ((kind='totp' AND secret IS NOT NULL AND credential IS NULL AND credential_id IS NULL)
        OR (kind='passkey' AND secret IS NULL AND credential IS NOT NULL AND credential_id IS NOT NULL))
);
CREATE INDEX mfa_factors_user ON mfa_factors(user_id);
CREATE UNIQUE INDEX mfa_one_totp ON mfa_factors(user_id) WHERE kind='totp';

CREATE TABLE mfa_challenges (
    id uuid PRIMARY KEY,
    session_token text NOT NULL REFERENCES sessions(token) ON DELETE CASCADE,
    kind text NOT NULL CHECK (kind IN ('totp','register','authenticate')),
    state jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now()+interval '5 minutes',
    UNIQUE(session_token,kind)
);
CREATE INDEX mfa_challenges_expiry ON mfa_challenges(expires_at);

CREATE TABLE mfa_recovery_codes (
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    digest bytea NOT NULL,
    PRIMARY KEY(user_id,digest)
);
CREATE TABLE mfa_attempt_limits (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    window_start timestamptz NOT NULL,
    attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 12)
);
