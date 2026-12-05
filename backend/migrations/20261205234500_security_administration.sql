ALTER TABLE users ADD COLUMN enabled boolean NOT NULL DEFAULT true;
ALTER TABLE sessions ADD COLUMN id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
    ADD COLUMN ip text NOT NULL DEFAULT '',
    ADD COLUMN user_agent text NOT NULL DEFAULT '',
    ADD COLUMN login_method text NOT NULL DEFAULT '';
CREATE UNIQUE INDEX sessions_id_idx ON sessions(id);
CREATE INDEX sessions_user_expiry_idx ON sessions(user_id,expires_at);
CREATE INDEX sessions_expiry_idx ON sessions(expires_at);
ALTER TABLE integration_tokens ADD COLUMN read_only boolean NOT NULL DEFAULT false;

CREATE TABLE security_login_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid REFERENCES users(id) ON DELETE SET NULL,
    username text NOT NULL DEFAULT '',
    method text NOT NULL,
    outcome text NOT NULL CHECK (outcome IN ('success','failure','blocked','error')),
    ip text NOT NULL DEFAULT '',
    user_agent text NOT NULL DEFAULT '',
    status integer NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX security_login_events_time_idx ON security_login_events(created_at DESC,id);
CREATE INDEX security_login_events_user_idx ON security_login_events(user_id,created_at DESC);

CREATE TABLE security_login_limits (
    bucket text PRIMARY KEY,
    started_at timestamptz NOT NULL DEFAULT now(),
    attempts bigint NOT NULL DEFAULT 1
);
CREATE INDEX security_login_limits_time_idx ON security_login_limits(started_at);

CREATE TABLE security_alerts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    kind text NOT NULL,
    dedup_key text NOT NULL,
    message text NOT NULL,
    occurrences bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    last_seen timestamptz NOT NULL DEFAULT now(),
    acknowledged_at timestamptz,
    acknowledged_by uuid REFERENCES users(id) ON DELETE SET NULL,
    UNIQUE(kind,dedup_key)
);
CREATE INDEX security_alerts_time_idx ON security_alerts(last_seen DESC,id);
CREATE INDEX security_alerts_unread_idx ON security_alerts(last_seen DESC) WHERE acknowledged_at IS NULL;
CREATE INDEX security_audit_created_idx ON audit_log(created_at);
CREATE TABLE security_cleanup_state (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    last_cleanup timestamptz NOT NULL DEFAULT '-infinity'
);
INSERT INTO security_cleanup_state(singleton) VALUES(true);
