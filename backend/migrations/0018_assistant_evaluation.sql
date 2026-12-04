CREATE TABLE class_assistant_settings (
 class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT true,
 name text NOT NULL DEFAULT '课程 AI 助教',
 welcome text NOT NULL DEFAULT '',
 instructions text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE ai_messages ADD COLUMN context_count integer NOT NULL DEFAULT 0 CHECK(context_count BETWEEN 0 AND 3);
ALTER TABLE ai_messages ADD COLUMN context jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(context)='object');
ALTER TABLE ai_messages ADD COLUMN response_status text CHECK(response_status IN ('pending','answered','refused','failed'));
WITH sequence AS (
 SELECT id,role,lead(role) OVER w AS next_role,lead(content) OVER w AS next_content
 FROM ai_messages WINDOW w AS (PARTITION BY conversation_id ORDER BY created_at,id)
)
UPDATE ai_messages m SET response_status=CASE
 WHEN s.next_role IS DISTINCT FROM 'assistant' THEN 'failed'
 WHEN s.next_content='AI 服务暂不可用，请稍后重新提问。' THEN 'failed'
 WHEN s.next_content='我可以解释相关概念、帮助你理解报错或设计检查步骤。请先描述你的思路和具体困难，我会提供逐步提示，帮助你独立完成。' THEN 'refused'
 ELSE 'answered' END
FROM sequence s WHERE m.id=s.id AND s.role='user';
CREATE INDEX ai_conversations_class_user ON ai_conversations(class_id,user_id,created_at DESC);
CREATE INDEX ai_messages_conversation_time ON ai_messages(conversation_id,created_at DESC,id DESC);
CREATE INDEX ai_messages_usage ON ai_messages(created_at,conversation_id) WHERE role='user';

CREATE TABLE evaluation_policies (
 assessment_id uuid PRIMARY KEY REFERENCES assessments(id) ON DELETE CASCADE,
 weights jsonb NOT NULL,
 rubric jsonb NOT NULL,
 peer_count integer NOT NULL CHECK(peer_count BETWEEN 1 AND 5),
 state text NOT NULL DEFAULT 'draft' CHECK(state IN ('draft','open','published')),
 version integer NOT NULL DEFAULT 1,
 opened_at timestamptz,
 published_at timestamptz
);
CREATE TABLE evaluation_participants (
 assessment_id uuid NOT NULL REFERENCES evaluation_policies(assessment_id) ON DELETE CASCADE,
 attempt_id uuid NOT NULL REFERENCES attempts(id),
 user_id uuid NOT NULL REFERENCES users(id),
 submission jsonb NOT NULL,
 automatic_score double precision CHECK(automatic_score BETWEEN 0 AND 100),
 result jsonb,
 PRIMARY KEY(assessment_id,attempt_id),
 UNIQUE(assessment_id,user_id)
);
CREATE TABLE evaluation_assignments (
 assessment_id uuid NOT NULL REFERENCES evaluation_policies(assessment_id) ON DELETE CASCADE,
 reviewer_id uuid NOT NULL REFERENCES users(id),
 target_id uuid NOT NULL,
 PRIMARY KEY(assessment_id,reviewer_id,target_id),
 FOREIGN KEY(assessment_id,target_id) REFERENCES evaluation_participants(assessment_id,attempt_id) ON DELETE CASCADE,
 FOREIGN KEY(assessment_id,reviewer_id) REFERENCES evaluation_participants(assessment_id,user_id) ON DELETE CASCADE
);
CREATE TABLE evaluation_reviews (
 assessment_id uuid NOT NULL REFERENCES evaluation_policies(assessment_id) ON DELETE CASCADE,
 target_id uuid NOT NULL,
 reviewer_id uuid NOT NULL REFERENCES users(id),
 kind text NOT NULL CHECK(kind IN ('teacher','self','peer')),
 scores jsonb NOT NULL,
 score double precision NOT NULL CHECK(score BETWEEN 0 AND 100),
 comment text NOT NULL DEFAULT '',
 updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(assessment_id,target_id,kind,reviewer_id),
 FOREIGN KEY(assessment_id,target_id) REFERENCES evaluation_participants(assessment_id,attempt_id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX evaluation_single_teacher ON evaluation_reviews(assessment_id,target_id) WHERE kind='teacher';
