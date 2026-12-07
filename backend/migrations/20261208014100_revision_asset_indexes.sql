CREATE INDEX item_revisions_asset_idx ON item_revisions(asset_id,item_id) WHERE asset_id IS NOT NULL;
CREATE INDEX item_revisions_snapshot_asset_idx ON item_revisions((snapshot->>'asset_id'),item_id);
CREATE INDEX item_revisions_snapshot_subtitle_idx ON item_revisions((snapshot->>'subtitle_asset_id'),item_id);
CREATE INDEX assessment_question_attachment_idx ON assessments USING gin (questions jsonb_path_ops);
CREATE INDEX question_bank_attachment_idx ON question_bank USING gin (spec jsonb_path_ops);
