CREATE TABLE users (
 id uuid PRIMARY KEY, username text UNIQUE NOT NULL, display_name text NOT NULL,
 email text NOT NULL DEFAULT '', student_no text NOT NULL DEFAULT '', department text NOT NULL DEFAULT '',
 platform_role text NOT NULL DEFAULT 'student' CHECK (platform_role IN ('admin','teacher','student')),
 external_id text UNIQUE, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE sessions (token text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), expires_at timestamptz NOT NULL);
CREATE TABLE classes (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), name text NOT NULL,
 description text NOT NULL DEFAULT '', archived boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE members (class_id uuid REFERENCES classes(id), user_id uuid REFERENCES users(id),
 role text NOT NULL CHECK (role IN ('teacher','student')), status text NOT NULL DEFAULT 'active', PRIMARY KEY(class_id,user_id));
CREATE TABLE invites (token text PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id), expires_at timestamptz,
 max_uses integer, uses integer NOT NULL DEFAULT 0, approval boolean NOT NULL DEFAULT false, enabled boolean NOT NULL DEFAULT true);
CREATE TABLE collections (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), kind text NOT NULL CHECK(kind IN ('course','resource')),
 name text NOT NULL, description text NOT NULL DEFAULT '', published boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE collaborators (collection_id uuid REFERENCES collections(id), user_id uuid REFERENCES users(id), PRIMARY KEY(collection_id,user_id));
CREATE TABLE class_collections (class_id uuid REFERENCES classes(id), collection_id uuid REFERENCES collections(id),
 position integer NOT NULL DEFAULT 0, open_at timestamptz, allow_download boolean NOT NULL DEFAULT true, PRIMARY KEY(class_id,collection_id));
CREATE TABLE assets (id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id), name text NOT NULL, path text NOT NULL,
 media_type text NOT NULL, size bigint NOT NULL DEFAULT 0, state text NOT NULL DEFAULT 'ready', metadata jsonb NOT NULL DEFAULT '{}',
 preview_path text, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE items (id uuid PRIMARY KEY, collection_id uuid NOT NULL REFERENCES collections(id), title text NOT NULL,
 description text NOT NULL DEFAULT '', kind text NOT NULL CHECK(kind IN ('video','document','file')), asset_id uuid REFERENCES assets(id),
 revision integer NOT NULL DEFAULT 1, position integer NOT NULL DEFAULT 0, chapter text NOT NULL DEFAULT '',
 reading_seconds integer NOT NULL DEFAULT 60, completion_ratio real NOT NULL DEFAULT 0.9, deleted boolean NOT NULL DEFAULT false);
CREATE TABLE item_revisions (item_id uuid REFERENCES items(id), revision integer NOT NULL, asset_id uuid REFERENCES assets(id), PRIMARY KEY(item_id,revision));
CREATE TABLE comments (id uuid PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id), item_id uuid NOT NULL REFERENCES items(id),
 author_id uuid NOT NULL REFERENCES users(id), parent_id uuid REFERENCES comments(id), body text NOT NULL, deleted boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE learning_events (id uuid PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id), user_id uuid NOT NULL REFERENCES users(id),
 item_id uuid NOT NULL REFERENCES items(id), revision integer NOT NULL, payload jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE progress (class_id uuid REFERENCES classes(id), user_id uuid REFERENCES users(id), item_id uuid REFERENCES items(id), revision integer NOT NULL,
 watched jsonb NOT NULL DEFAULT '[]', active_seconds double precision NOT NULL DEFAULT 0, completed boolean NOT NULL DEFAULT false,
 last_position double precision NOT NULL DEFAULT 0, updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(class_id,user_id,item_id,revision));
CREATE TABLE question_bank (id uuid PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id), spec jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE assessments (id uuid PRIMARY KEY, class_id uuid NOT NULL REFERENCES classes(id), title text NOT NULL,
 mode text NOT NULL CHECK(mode IN ('homework','exam')), config jsonb NOT NULL DEFAULT '{}', questions jsonb NOT NULL DEFAULT '[]',
 published boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE attempts (id uuid PRIMARY KEY, assessment_id uuid NOT NULL REFERENCES assessments(id), user_id uuid NOT NULL REFERENCES users(id),
 status text NOT NULL DEFAULT 'working', questions jsonb NOT NULL, answers jsonb NOT NULL DEFAULT '{}', grading jsonb NOT NULL DEFAULT '{}',
 score double precision, deadline timestamptz NOT NULL, started_at timestamptz NOT NULL DEFAULT now(), submitted_at timestamptz,
 version integer NOT NULL DEFAULT 0, session_token text NOT NULL);
CREATE UNIQUE INDEX attempt_active ON attempts(assessment_id,user_id) WHERE status='working';
CREATE TABLE exam_events (id uuid PRIMARY KEY, attempt_id uuid NOT NULL REFERENCES attempts(id), kind text NOT NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE jobs (id uuid PRIMARY KEY, kind text NOT NULL, payload jsonb NOT NULL, status text NOT NULL DEFAULT 'queued',
 progress real NOT NULL DEFAULT 0, result jsonb, error text, tries integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
 locked_at timestamptz, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX jobs_pending ON jobs(available_at) WHERE status='queued';
CREATE INDEX learning_lookup ON learning_events(class_id,user_id,item_id,created_at);
CREATE INDEX attempts_lookup ON attempts(assessment_id,user_id);
CREATE INDEX items_collection ON items(collection_id,position);
CREATE TABLE audit_log (id uuid PRIMARY KEY, actor_id uuid REFERENCES users(id), class_id uuid REFERENCES classes(id), action text NOT NULL,
 details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now());
