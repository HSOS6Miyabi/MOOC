CREATE TABLE class_dify_settings (
 class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 base_url text NOT NULL,
 mode text NOT NULL CHECK(mode IN ('dataset','chat')),
 dataset_id uuid,
 api_key text NOT NULL,
 inputs jsonb NOT NULL DEFAULT '{}',
 updated_at timestamptz NOT NULL DEFAULT now()
);
