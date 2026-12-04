CREATE TABLE teaching_drafts (
 id uuid PRIMARY KEY,
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 author_id uuid NOT NULL REFERENCES users(id),
 kind text NOT NULL CHECK(kind IN ('lesson','slides','questions','activity','report')),
 title text NOT NULL,
 instructions text NOT NULL DEFAULT '',
 body text NOT NULL,
 context jsonb NOT NULL DEFAULT '{}',
 applied jsonb,
 version integer NOT NULL DEFAULT 1,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teaching_drafts_class ON teaching_drafts(class_id,updated_at DESC);
CREATE TABLE teacher_ai_requests (
 id uuid PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX teacher_ai_requests_user ON teacher_ai_requests(user_id,created_at);
CREATE TABLE construction_profiles (
 class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
 credits double precision NOT NULL CHECK(credits>0 AND credits<=30),
 strict boolean NOT NULL DEFAULT false,
 records jsonb NOT NULL DEFAULT '[]',
 version integer NOT NULL DEFAULT 1,
 updated_by uuid NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_created ON audit_log(created_at DESC,id);
CREATE INDEX jobs_updated ON jobs(updated_at DESC,id);
