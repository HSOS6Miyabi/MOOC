ALTER TABLE assets ADD COLUMN recycle_at timestamptz;
ALTER TABLE assets ADD COLUMN purge_after timestamptz;
CREATE INDEX assets_recycle_due ON assets(purge_after) WHERE purge_after IS NOT NULL;
