CREATE TABLE uploads (
 id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), name text NOT NULL,
 size bigint NOT NULL CHECK(size>0), chunk_size integer NOT NULL, chunks integer NOT NULL,
 state text NOT NULL DEFAULT 'uploading' CHECK(state IN ('uploading','completed')),
 asset_id uuid REFERENCES assets(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE upload_chunks (
 upload_id uuid NOT NULL REFERENCES uploads(id), position integer NOT NULL, path text NOT NULL,
 size integer NOT NULL, PRIMARY KEY(upload_id,position)
);
