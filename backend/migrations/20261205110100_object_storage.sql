CREATE TABLE storage_providers (
    id uuid PRIMARY KEY,
    name text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
    endpoint text NOT NULL,
    bucket text NOT NULL,
    region text NOT NULL,
    key_prefix text NOT NULL DEFAULT '',
    path_style boolean NOT NULL DEFAULT true,
    access_key text NOT NULL,
    secret_key text NOT NULL,
    session_token text NOT NULL DEFAULT '',
    direct_upload boolean NOT NULL DEFAULT true,
    direct_download boolean NOT NULL DEFAULT true,
    student_direct_download boolean NOT NULL DEFAULT false,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE storage_default (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    provider_id uuid REFERENCES storage_providers(id) ON DELETE RESTRICT
);
INSERT INTO storage_default(singleton) VALUES(true);
ALTER TABLE uploads ADD COLUMN destination text;
CREATE TABLE storage_uploads (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL REFERENCES users(id),
    storage_path text NOT NULL,
    multipart_id text NOT NULL,
    name text NOT NULL,
    size bigint NOT NULL CHECK(size > 0),
    lossless boolean NOT NULL DEFAULT false,
    asset_id uuid REFERENCES assets(id) ON DELETE SET NULL,
    completed boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX storage_uploads_expiry_idx ON storage_uploads(updated_at);
CREATE TABLE storage_deletions (
    path text PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT now()
);
