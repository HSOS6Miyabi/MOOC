-- no-transaction
-- Supports both compatibility-job lookup by source asset and latest/active ordering.
-- After an interruption, inspect this migration and index in the app schema:
-- SELECT version, success FROM _sqlx_migrations WHERE version=20261220203701;
-- SELECT i.indisvalid, pg_get_indexdef(i.indexrelid) FROM pg_index i
-- WHERE i.indexrelid=to_regclass('jobs_video_compatibility_source_idx');
-- Only if the ledger entry is absent and the name/definition is a verified
-- leftover (valid or invalid), a DBA can drop it concurrently outside a
-- transaction, then retry SQLx. Do not modify the migration ledger manually.
CREATE INDEX CONCURRENTLY jobs_video_compatibility_source_idx
ON jobs ((payload->>'source_asset_id'), (status IN ('queued','running')) DESC, created_at DESC, id DESC)
WHERE kind='video' AND payload#>>'{options,compatibility}'='true';
