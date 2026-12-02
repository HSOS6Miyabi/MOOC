ALTER TABLE items ADD COLUMN subtitle_asset_id uuid REFERENCES assets(id);

ALTER TABLE assessments DROP CONSTRAINT assessments_mode_check;
ALTER TABLE assessments ADD CONSTRAINT assessments_mode_check CHECK(mode IN ('homework','lab','exam'));
