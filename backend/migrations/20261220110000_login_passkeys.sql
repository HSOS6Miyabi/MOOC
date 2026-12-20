CREATE TABLE login_passkeys (
    id uuid PRIMARY KEY,
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    origin text NOT NULL,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    credential_id bytea NOT NULL UNIQUE CHECK (octet_length(credential_id) BETWEEN 1 AND 1023),
    credential jsonb NOT NULL,
    last_counter bigint NOT NULL DEFAULT 0 CHECK (last_counter BETWEEN 0 AND 4294967295),
    created_at timestamptz NOT NULL DEFAULT now(),
    activated_at timestamptz,
    last_used_at timestamptz
);
CREATE INDEX login_passkeys_owner ON login_passkeys (user_id, created_at, id);

ALTER TABLE sessions ADD COLUMN login_passkey_id uuid REFERENCES login_passkeys(id) ON DELETE CASCADE;
CREATE INDEX sessions_login_passkey ON sessions (login_passkey_id) WHERE login_passkey_id IS NOT NULL;

CREATE TABLE login_passkey_challenges (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('login', 'register', 'activate')),
    origin text NOT NULL,
    session_token text REFERENCES sessions(token) ON DELETE CASCADE,
    browser_binding bytea,
    state jsonb NOT NULL,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
    UNIQUE (session_token, kind),
    CHECK ((kind = 'login' AND session_token IS NULL AND octet_length(browser_binding) = 32
            AND browser_binding IS NOT NULL)
        OR (kind <> 'login' AND session_token IS NOT NULL AND browser_binding IS NULL))
);
CREATE INDEX login_passkey_challenges_expiry ON login_passkey_challenges (expires_at, id);
