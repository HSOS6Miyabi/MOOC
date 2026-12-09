ALTER TABLE attendance_sessions ADD COLUMN network_enabled boolean NOT NULL DEFAULT false;
ALTER TABLE attendance_sessions ADD COLUMN network_cidr text;
ALTER TABLE attendance_sessions ADD COLUMN network_key uuid NOT NULL DEFAULT gen_random_uuid();
ALTER TABLE attendance_sessions ADD CONSTRAINT attendance_network_configuration
    CHECK (network_enabled = (network_cidr IS NOT NULL));

ALTER TABLE attendance_records ADD COLUMN challenge_network_claim text;
ALTER TABLE attendance_records ADD COLUMN challenge_network_at timestamptz;
CREATE UNIQUE INDEX attendance_active_challenge ON attendance_records(challenge_hash)
    WHERE challenge_hash IS NOT NULL;

CREATE TABLE attendance_network_claims (
    attendance_id uuid NOT NULL,
    user_id uuid NOT NULL,
    ip_hash text NOT NULL,
    claimed_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (attendance_id, ip_hash),
    UNIQUE (attendance_id, user_id),
    FOREIGN KEY (attendance_id, user_id) REFERENCES attendance_records(attendance_id, user_id)
        ON UPDATE CASCADE ON DELETE CASCADE
);
