ALTER TABLE jobs ADD COLUMN lease_id uuid;
CREATE TABLE worker_capabilities (
 id text PRIMARY KEY, capabilities jsonb NOT NULL, updated_at timestamptz NOT NULL DEFAULT now()
);
