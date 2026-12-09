CREATE TABLE attendance_sessions (
    id uuid PRIMARY KEY,
    class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
    created_by uuid NOT NULL REFERENCES users(id),
    title text NOT NULL CHECK (char_length(title) BETWEEN 1 AND 200),
    starts_at timestamptz NOT NULL,
    ends_at timestamptz NOT NULL,
    code_enabled boolean NOT NULL DEFAULT false,
    location_enabled boolean NOT NULL DEFAULT false,
    code_secret text NOT NULL,
    rotation_seconds integer NOT NULL CHECK (rotation_seconds BETWEEN 5 AND 120),
    latitude double precision CHECK (latitude BETWEEN -90 AND 90),
    longitude double precision CHECK (longitude BETWEEN -180 AND 180),
    radius_m integer NOT NULL CHECK (radius_m BETWEEN 10 AND 2000),
    max_accuracy_m integer NOT NULL CHECK (max_accuracy_m BETWEEN 5 AND 500),
    version bigint NOT NULL DEFAULT 1,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (ends_at > starts_at),
    CHECK (NOT code_enabled OR ends_at <= starts_at + interval '12 hours'),
    CHECK ((location_enabled AND latitude IS NOT NULL AND longitude IS NOT NULL)
        OR (NOT location_enabled AND latitude IS NULL AND longitude IS NULL))
);
CREATE INDEX attendance_sessions_class_time ON attendance_sessions(class_id, starts_at DESC, id);

CREATE TABLE attendance_records (
    attendance_id uuid NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
    user_id uuid NOT NULL REFERENCES users(id),
    present boolean NOT NULL DEFAULT false,
    source text CHECK (source IN ('manual', 'self')),
    updated_at timestamptz,
    version bigint NOT NULL DEFAULT 0,
    challenge_hash text,
    challenge_session_hash text,
    challenge_issued_at timestamptz,
    attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    attempt_window timestamptz,
    PRIMARY KEY (attendance_id, user_id),
    CHECK (source IS DISTINCT FROM 'self' OR present)
);
CREATE INDEX attendance_records_user ON attendance_records(user_id, attendance_id);
CREATE INDEX attendance_sessions_class_end ON attendance_sessions(class_id, ends_at);
ALTER TABLE learning_alerts DROP CONSTRAINT learning_alerts_kind_check;
ALTER TABLE learning_alerts ADD CONSTRAINT learning_alerts_kind_check
    CHECK (kind IN ('inactivity','completion','activity','grade','missed','topic','attendance'));
