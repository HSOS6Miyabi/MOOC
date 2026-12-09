ALTER TABLE attendance_records
    ADD COLUMN challenge_session_id uuid,
    DROP COLUMN challenge_network_claim,
    DROP COLUMN challenge_network_at,
    DROP COLUMN challenge_session_hash;
UPDATE attendance_records SET challenge_hash=NULL,challenge_issued_at=NULL;
