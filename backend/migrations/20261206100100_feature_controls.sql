CREATE TABLE class_feature_settings (
    class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
    features jsonb NOT NULL DEFAULT '{}'::jsonb,
    updated_by uuid REFERENCES users(id),
    updated_at timestamptz NOT NULL DEFAULT now(),
    CHECK (jsonb_typeof(features) = 'object')
);

CREATE FUNCTION feature_setting_enabled(feature_key text, classroom uuid)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT COALESCE((SELECT (value->>feature_key)::boolean FROM system_settings WHERE key='features'), true)
       AND COALESCE((SELECT (features->>feature_key)::boolean FROM class_feature_settings WHERE class_id=classroom), true)
$$;

CREATE FUNCTION feature_enabled(feature_key text, classroom uuid DEFAULT NULL)
RETURNS boolean LANGUAGE sql STABLE AS $$
    SELECT feature_setting_enabled(feature_key, classroom)
       AND CASE feature_key
           WHEN 'evaluation' THEN feature_setting_enabled('assessments', classroom)
           WHEN 'knowledge' THEN feature_setting_enabled('content', classroom)
           WHEN 'teaching' THEN feature_setting_enabled('content', classroom)
           ELSE true
       END
$$;
