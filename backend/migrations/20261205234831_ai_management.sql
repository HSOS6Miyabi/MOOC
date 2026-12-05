CREATE TABLE ai_model_providers (
 id uuid PRIMARY KEY,
 name text NOT NULL UNIQUE,
 base_url text NOT NULL,
 model text NOT NULL,
 api_key text NOT NULL DEFAULT '',
 timeout_seconds integer NOT NULL DEFAULT 90 CHECK(timeout_seconds BETWEEN 1 AND 600),
 enabled boolean NOT NULL DEFAULT true,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE ai_model_assignments (
 feature text PRIMARY KEY CHECK(feature IN ('default','assistant','teaching','quality','insights')),
 provider_id uuid NOT NULL REFERENCES ai_model_providers(id) ON DELETE RESTRICT
);
CREATE TABLE ai_daily_quotas (
 scope text NOT NULL CHECK(scope IN ('role','user','class','course')),
 subject text NOT NULL,
 requests bigint CHECK(requests>=0),
 tokens bigint CHECK(tokens>=0),
 PRIMARY KEY(scope,subject),
 CHECK(requests IS NOT NULL OR tokens IS NOT NULL)
);
CREATE TABLE ai_model_usage (
 id uuid PRIMARY KEY,
 user_id uuid REFERENCES users(id) ON DELETE SET NULL,
 class_id uuid,
 course_ids uuid[] NOT NULL DEFAULT '{}',
 platform_role text NOT NULL,
 feature text NOT NULL,
 provider_id uuid,
 provider_name text NOT NULL,
 model text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','success','failed')),
 input_tokens bigint CHECK(input_tokens>=0),
 output_tokens bigint CHECK(output_tokens>=0),
 total_tokens bigint CHECK(total_tokens>=0),
 reserved_tokens bigint CHECK(reserved_tokens>=0),
 created_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz
);
CREATE INDEX ai_model_usage_time ON ai_model_usage(created_at);
CREATE INDEX ai_model_usage_user_time ON ai_model_usage(user_id,created_at);
CREATE INDEX ai_model_usage_role_time ON ai_model_usage(platform_role,created_at);
CREATE INDEX ai_model_usage_class_time ON ai_model_usage(class_id,created_at);
CREATE INDEX ai_model_usage_courses ON ai_model_usage USING gin(course_ids);
CREATE INDEX user_notifications_announcement ON user_notifications(announcement_id) WHERE announcement_id IS NOT NULL;
