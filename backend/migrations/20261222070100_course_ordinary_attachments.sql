-- The existing typed current/revision triggers and retention view share this
-- extractor. Add the ordinary download block without changing past references.
CREATE OR REPLACE FUNCTION learning_block_asset_ids(doc jsonb) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    SELECT DISTINCT id FROM (
        SELECT retention_uuid(b->>'asset_id') AS id
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(doc)='array' THEN doc ELSE '[]' END) b
        WHERE b->>'kind' IN ('document','video','attachment')
        UNION ALL
        SELECT retention_uuid(b->>'subtitle_asset_id')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(doc)='array' THEN doc ELSE '[]' END) b
        WHERE b->>'kind'='video'
    ) r WHERE id IS NOT NULL ORDER BY id
$$;
