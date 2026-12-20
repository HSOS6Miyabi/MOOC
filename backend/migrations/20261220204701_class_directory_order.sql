-- no-transaction
-- Default live-class directory order, with id as a deterministic tie-break.
CREATE INDEX CONCURRENTLY classes_directory_created_id_idx
    ON classes (created_at DESC, id) WHERE deleted_at IS NULL;
