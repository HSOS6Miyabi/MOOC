ALTER TABLE uploads ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX uploads_retention_due ON uploads(updated_at);
