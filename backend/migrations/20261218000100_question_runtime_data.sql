-- Immutable public question input. Attempts store the question's UUID + SHA256 manifest.
CREATE TABLE question_runtime_data (
 id uuid PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 owner_id uuid NOT NULL REFERENCES users(id), name text NOT NULL, mime text NOT NULL,
 size_bytes integer NOT NULL CHECK(size_bytes BETWEEN 0 AND 2097152),
 sha256 text NOT NULL CHECK(length(sha256)=64), data bytea NOT NULL CHECK(octet_length(data)=size_bytes),
 created_at timestamptz NOT NULL DEFAULT now(), UNIQUE(class_id,name,sha256)
);
CREATE INDEX question_runtime_data_scope ON question_runtime_data(class_id,owner_id);
