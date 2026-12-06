ALTER TABLE users ADD COLUMN avatar_asset_id uuid REFERENCES assets(id) ON DELETE SET NULL;
CREATE UNIQUE INDEX users_avatar_asset ON users(avatar_asset_id) WHERE avatar_asset_id IS NOT NULL;

CREATE OR REPLACE VIEW asset_retention_content_roots AS
    SELECT asset_id AS id FROM items WHERE asset_id IS NOT NULL
    UNION ALL SELECT subtitle_asset_id FROM items WHERE subtitle_asset_id IS NOT NULL
    UNION ALL SELECT asset_id FROM item_images
    UNION ALL SELECT asset_id FROM item_revisions WHERE asset_id IS NOT NULL
    UNION ALL SELECT retention_uuid(snapshot->>'asset_id') FROM item_revisions WHERE snapshot->>'asset_id' IS NOT NULL
    UNION ALL SELECT retention_uuid(snapshot->>'subtitle_asset_id') FROM item_revisions WHERE snapshot->>'subtitle_asset_id' IS NOT NULL
    UNION ALL SELECT asset_id FROM item_revision_images
    UNION ALL SELECT asset_id FROM comment_images
    UNION ALL SELECT ref.id FROM question_bank b CROSS JOIN LATERAL retention_question_assets(jsonb_build_array(b.spec)) AS ref(id)
    UNION ALL SELECT ref.id FROM assessments e CROSS JOIN LATERAL retention_question_assets(e.questions) AS ref(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT ref.id FROM attempts t CROSS JOIN LATERAL retention_question_assets(t.questions) AS ref(id)
    UNION ALL SELECT ref.id FROM items i CROSS JOIN LATERAL retention_link_assets(i.body_markdown) AS ref(id) WHERE i.purged_at IS NULL
    UNION ALL SELECT ref.id FROM item_revisions r CROSS JOIN LATERAL retention_link_assets(r.body_markdown) AS ref(id)
    UNION ALL SELECT ref.id FROM comments c CROSS JOIN LATERAL retention_link_assets(c.body) AS ref(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT ref.id FROM question_bank b CROSS JOIN LATERAL retention_link_assets(b.spec::text) AS ref(id)
    UNION ALL SELECT ref.id FROM assessments e CROSS JOIN LATERAL retention_link_assets(e.questions::text) AS ref(id) WHERE e.purged_at IS NULL
    UNION ALL SELECT ref.id FROM attempts t CROSS JOIN LATERAL retention_link_assets(t.questions::text) AS ref(id)
    UNION ALL SELECT ref.id FROM teaching_drafts d CROSS JOIN LATERAL retention_link_assets(d.body) AS ref(id)
    UNION ALL SELECT ref.id FROM class_faq f CROSS JOIN LATERAL retention_link_assets(f.answer) AS ref(id)
    UNION ALL SELECT ref.id FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id
        CROSS JOIN LATERAL retention_link_assets(m.content) AS ref(id) WHERE c.purged_at IS NULL
    UNION ALL SELECT ref.id FROM system_settings s CROSS JOIN LATERAL retention_link_assets(s.value::text) AS ref(id)
    UNION ALL SELECT asset_id FROM course_template_assets
    UNION ALL SELECT avatar_asset_id FROM users WHERE avatar_asset_id IS NOT NULL;
