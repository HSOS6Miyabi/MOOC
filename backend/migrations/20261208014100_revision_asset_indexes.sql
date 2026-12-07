CREATE INDEX item_revisions_asset_idx ON item_revisions(asset_id,item_id) WHERE asset_id IS NOT NULL;
CREATE INDEX item_revisions_snapshot_asset_idx ON item_revisions((snapshot->>'asset_id'),item_id);
CREATE INDEX item_revisions_snapshot_subtitle_idx ON item_revisions((snapshot->>'subtitle_asset_id'),item_id);
