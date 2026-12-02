ALTER TABLE items DROP CONSTRAINT items_kind_check;
ALTER TABLE items ADD CONSTRAINT items_kind_check CHECK(kind IN ('video','document','file','content'));
ALTER TABLE items ADD COLUMN body_markdown text NOT NULL DEFAULT '';
ALTER TABLE item_revisions ADD COLUMN body_markdown text NOT NULL DEFAULT '';
ALTER TABLE comments ALTER COLUMN item_id DROP NOT NULL;
ALTER TABLE comments ADD COLUMN target_kind text NOT NULL DEFAULT 'course' CHECK(target_kind IN ('class','course','resource'));
ALTER TABLE comments ADD CONSTRAINT comment_target CHECK((target_kind='class' AND item_id IS NULL) OR (target_kind IN ('course','resource') AND item_id IS NOT NULL));
CREATE TABLE comment_images (
 comment_id uuid NOT NULL REFERENCES comments(id), asset_id uuid NOT NULL REFERENCES assets(id),
 position integer NOT NULL DEFAULT 0, PRIMARY KEY(comment_id,asset_id)
);
CREATE TABLE item_images (
 item_id uuid NOT NULL REFERENCES items(id), asset_id uuid NOT NULL REFERENCES assets(id),
 PRIMARY KEY(item_id,asset_id)
);
CREATE TABLE secure_exams (
 id uuid PRIMARY KEY, assessment_id uuid NOT NULL REFERENCES assessments(id),
 starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
 enabled boolean NOT NULL DEFAULT true, created_by uuid NOT NULL REFERENCES users(id),
 CHECK(ends_at>starts_at)
);
CREATE TABLE secure_exam_participants (
 policy_id uuid NOT NULL REFERENCES secure_exams(id), user_id uuid NOT NULL REFERENCES users(id), PRIMARY KEY(policy_id,user_id)
);
CREATE INDEX secure_exam_users ON secure_exam_participants(user_id);
ALTER TABLE jobs ADD COLUMN owner_id uuid REFERENCES users(id);
ALTER TABLE jobs ADD COLUMN class_id uuid REFERENCES classes(id);
ALTER TABLE jobs ADD COLUMN heartbeat_at timestamptz;
CREATE TABLE quality_reports (
 id uuid PRIMARY KEY, attempt_id uuid NOT NULL REFERENCES attempts(id), question_id text NOT NULL,
 configuration jsonb NOT NULL, report jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_conversations (
 id uuid PRIMARY KEY, user_id uuid NOT NULL REFERENCES users(id), class_id uuid NOT NULL REFERENCES classes(id),
 item_id uuid REFERENCES items(id), assessment_id uuid REFERENCES assessments(id), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_messages (
 id uuid PRIMARY KEY, conversation_id uuid NOT NULL REFERENCES ai_conversations(id),
 role text NOT NULL CHECK(role IN ('user','assistant')), content text NOT NULL,
 sources jsonb NOT NULL DEFAULT '[]', created_at timestamptz NOT NULL DEFAULT now()
);
