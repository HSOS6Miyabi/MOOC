ALTER TABLE ai_conversations ADD COLUMN title text NOT NULL DEFAULT '';
ALTER TABLE ai_conversations ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE ai_conversations ADD COLUMN deleted_at timestamptz;
ALTER TABLE ai_messages ADD COLUMN context_count integer NOT NULL DEFAULT 0;
UPDATE ai_conversations c SET
 title=COALESCE((SELECT left(m.content,120) FROM ai_messages m WHERE m.conversation_id=c.id AND m.role='user' ORDER BY m.created_at,m.id LIMIT 1),''),
 updated_at=COALESCE((SELECT max(m.created_at) FROM ai_messages m WHERE m.conversation_id=c.id),c.created_at);
CREATE INDEX ai_conversation_owner_history ON ai_conversations(user_id,class_id,updated_at DESC,id DESC) WHERE deleted_at IS NULL;
CREATE INDEX ai_message_conversation_history ON ai_messages(conversation_id,created_at DESC,id DESC);
CREATE TABLE class_faq (
 id uuid PRIMARY KEY,
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 question text NOT NULL CHECK(char_length(question) BETWEEN 1 AND 300),
 answer text NOT NULL CHECK(char_length(answer) BETWEEN 1 AND 12000),
 keywords text NOT NULL DEFAULT '' CHECK(char_length(keywords)<=500),
 published boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX class_faq_list ON class_faq(class_id,published,updated_at DESC,id DESC);
CREATE TABLE class_knowledge_exclusions (
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
 PRIMARY KEY(class_id,item_id)
);
