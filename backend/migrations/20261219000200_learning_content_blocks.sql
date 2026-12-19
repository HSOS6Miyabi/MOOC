-- NULL keeps untouched legacy items and historical snapshots readable as before.
ALTER TABLE items ADD COLUMN blocks jsonb;
ALTER TABLE items ADD CONSTRAINT item_blocks_nonempty_array CHECK (
    blocks IS NULL OR CASE WHEN jsonb_typeof(blocks)='array'
        THEN jsonb_array_length(blocks) BETWEEN 1 AND 64 ELSE false END);

CREATE TABLE item_block_assets (
    item_id uuid NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    asset_id uuid NOT NULL REFERENCES assets(id),
    PRIMARY KEY(item_id,asset_id)
);
CREATE TABLE item_revision_block_assets (
    item_id uuid NOT NULL,
    revision integer NOT NULL,
    asset_id uuid NOT NULL REFERENCES assets(id),
    FOREIGN KEY(item_id,revision) REFERENCES item_revisions(item_id,revision) ON DELETE CASCADE,
    PRIMARY KEY(item_id,revision,asset_id)
);
CREATE INDEX item_block_assets_by_asset ON item_block_assets(asset_id);
CREATE INDEX item_revision_block_assets_by_asset ON item_revision_block_assets(asset_id);

CREATE TRIGGER item_block_asset_references BEFORE INSERT OR UPDATE OF asset_id ON item_block_assets
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();
CREATE TRIGGER item_revision_block_asset_references BEFORE INSERT OR UPDATE OF asset_id ON item_revision_block_assets
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();

-- Only named fields of typed, server-normalized blocks retain assets. Arbitrary
-- Markdown, pasted code and external video links never become download grants.
CREATE FUNCTION learning_block_asset_ids(doc jsonb) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
    SELECT DISTINCT id FROM (
        SELECT retention_uuid(b->>'asset_id') AS id
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(doc)='array' THEN doc ELSE '[]' END) b
        WHERE b->>'kind' IN ('document','video')
        UNION ALL
        SELECT retention_uuid(b->>'subtitle_asset_id')
        FROM jsonb_array_elements(CASE WHEN jsonb_typeof(doc)='array' THEN doc ELSE '[]' END) b
        WHERE b->>'kind'='video'
    ) r WHERE id IS NOT NULL ORDER BY id
$$;

CREATE FUNCTION synchronize_item_block_assets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' THEN
        IF NEW.blocks IS NOT DISTINCT FROM OLD.blocks THEN RETURN NEW; END IF;
        DELETE FROM item_block_assets WHERE item_id=NEW.id
            AND asset_id NOT IN (SELECT learning_block_asset_ids(NEW.blocks));
    END IF;
    INSERT INTO item_block_assets(item_id,asset_id)
        SELECT NEW.id,r.id FROM learning_block_asset_ids(NEW.blocks) r(id)
        WHERE NOT EXISTS(SELECT 1 FROM item_block_assets e WHERE e.item_id=NEW.id AND e.asset_id=r.id)
        ORDER BY r.id;
    RETURN NEW;
END;
$$;
CREATE TRIGGER synchronize_item_block_assets AFTER INSERT OR UPDATE OF blocks ON items
    FOR EACH ROW EXECUTE FUNCTION synchronize_item_block_assets();

CREATE FUNCTION synchronize_item_revision_block_assets() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' THEN
        IF NEW.snapshot->'blocks' IS NOT DISTINCT FROM OLD.snapshot->'blocks' THEN RETURN NEW; END IF;
        DELETE FROM item_revision_block_assets WHERE item_id=NEW.item_id AND revision=NEW.revision
            AND asset_id NOT IN (SELECT learning_block_asset_ids(NEW.snapshot->'blocks'));
    END IF;
    INSERT INTO item_revision_block_assets(item_id,revision,asset_id)
        SELECT NEW.item_id,NEW.revision,r.id FROM learning_block_asset_ids(NEW.snapshot->'blocks') r(id)
        WHERE NOT EXISTS(SELECT 1 FROM item_revision_block_assets e
            WHERE e.item_id=NEW.item_id AND e.revision=NEW.revision AND e.asset_id=r.id)
        ORDER BY r.id;
    RETURN NEW;
END;
$$;
CREATE TRIGGER synchronize_item_revision_block_assets AFTER INSERT OR UPDATE OF snapshot ON item_revisions
    FOR EACH ROW EXECUTE FUNCTION synchronize_item_revision_block_assets();

CREATE OR REPLACE VIEW asset_retention_content_roots AS
    SELECT asset_id AS id FROM items WHERE asset_id IS NOT NULL
    UNION ALL SELECT subtitle_asset_id FROM items WHERE subtitle_asset_id IS NOT NULL
    UNION ALL SELECT asset_id FROM item_images
    UNION ALL SELECT r.asset_id FROM item_block_assets r JOIN items i ON i.id=r.item_id WHERE i.purged_at IS NULL
    UNION ALL SELECT asset_id FROM item_revision_block_assets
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

CREATE OR REPLACE FUNCTION maintain_asset_retention(grace_hours bigint, recycle_days bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := now()-make_interval(days=>recycle_days::integer);
    previous_roots uuid[];
BEGIN
    -- Serialize expiry with business reference writes. Do not wait for active requests.
    LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
        item_block_assets, item_revision_block_assets,
        comments, comment_images, question_bank, assessments, attempts, uploads,
        storage_uploads, jobs, assets, teaching_drafts, class_faq,
        ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE NOWAIT;

    SELECT ARRAY(SELECT DISTINCT id FROM asset_retention_content_roots WHERE id IS NOT NULL) INTO previous_roots;

    UPDATE collections SET purged_at=now()
        WHERE deleted AND purged_at IS NULL AND deleted_at<=cutoff;
    UPDATE items i SET deleted=true,purged_at=now(),asset_id=NULL,subtitle_asset_id=NULL,body_markdown='',blocks=NULL
        WHERE i.purged_at IS NULL AND ((i.deleted AND i.deleted_at<=cutoff)
            OR EXISTS (SELECT 1 FROM collections c WHERE c.id=i.collection_id AND c.purged_at IS NOT NULL));
    DELETE FROM item_images x USING items i WHERE x.item_id=i.id AND i.purged_at IS NOT NULL;
    DELETE FROM item_revisions r USING items i WHERE r.item_id=i.id AND i.purged_at IS NOT NULL;

    UPDATE comments c SET deleted=true,purged_at=now(),body=''
        WHERE c.purged_at IS NULL AND ((c.deleted AND c.deleted_at<=cutoff)
            OR EXISTS (SELECT 1 FROM items i WHERE i.id=c.item_id AND i.purged_at IS NOT NULL));
    DELETE FROM comment_images x USING comments c WHERE x.comment_id=c.id AND c.purged_at IS NOT NULL;
    DELETE FROM comments c WHERE c.purged_at IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM comments child WHERE child.parent_id=c.id);

    UPDATE assessments e SET purged_at=now(),questions='[]'
        WHERE e.deleted AND e.purged_at IS NULL AND e.deleted_at<=cutoff
            AND NOT EXISTS (SELECT 1 FROM attempts t WHERE t.assessment_id=e.id AND t.status='working');

    DELETE FROM question_bank WHERE deleted_at<=cutoff;
    DELETE FROM class_faq WHERE deleted_at<=cutoff;
    DELETE FROM teaching_drafts WHERE deleted_at<=cutoff AND applied IS NULL;
    UPDATE ai_conversations SET purged_at=now(),title=''
        WHERE deleted_at<=cutoff AND purged_at IS NULL;
    -- Preserve aggregate request statistics while erasing expired message contents.
    UPDATE ai_messages m SET content='',reasoning='',sources='[]',context='{}',
        response_status=CASE WHEN response_status='pending' THEN 'failed' ELSE response_status END
        FROM ai_conversations c WHERE m.conversation_id=c.id AND c.purged_at IS NOT NULL
            AND (m.content<>'' OR m.reasoning<>'' OR m.sources<>'[]' OR m.context<>'{}' OR m.response_status='pending');

    -- Trace from business references and temporary upload/restore protection.
    -- UNION terminates even when an original and its compatibility version refer to one another.
    WITH RECURSIVE roots(id) AS (
        SELECT id FROM asset_retention_roots WHERE id IS NOT NULL
        UNION
        SELECT id FROM assets WHERE recycle_at IS NULL
            AND GREATEST(created_at,retention_grace_at)>now()-make_interval(hours=>grace_hours::integer)
    ), live(id) AS (
        SELECT id FROM roots
        UNION
        SELECT dep.id FROM live l JOIN assets a ON a.id=l.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), expired(id) AS (
        SELECT unnest(previous_roots)
        UNION
        SELECT dep.id FROM expired e JOIN assets a ON a.id=e.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), content_live(id) AS (
        SELECT id FROM asset_retention_content_roots WHERE id IS NOT NULL
        UNION
        SELECT dep.id FROM content_live c JOIN assets a ON a.id=c.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), disposition AS (
        SELECT a.id, a.id IN (SELECT id FROM live) AS live,
            (a.retention_content_expired OR a.id IN (SELECT id FROM expired))
                AND a.id NOT IN (SELECT id FROM content_live) AS expired
        FROM assets a
    )
    UPDATE assets a SET
        retention_content_expired=d.expired,
        recycle_at=CASE WHEN d.live THEN NULL
                        WHEN d.expired THEN LEAST(COALESCE(a.recycle_at,cutoff),cutoff)
                        ELSE COALESCE(a.recycle_at,now()) END,
        purge_after=CASE WHEN d.live THEN NULL
                         WHEN d.expired THEN now()
                         ELSE COALESCE(a.recycle_at,now())+make_interval(days=>recycle_days::integer) END,
        metadata=CASE WHEN d.live THEN metadata-'retention'
                      ELSE metadata||jsonb_build_object('retention','unlinked') END
    FROM disposition d WHERE a.id=d.id AND (
        a.retention_content_expired IS DISTINCT FROM d.expired
        OR (a.recycle_at IS NULL AND NOT d.live)
        OR (a.recycle_at IS NOT NULL AND (
            d.live OR d.expired
            OR a.purge_after IS DISTINCT FROM a.recycle_at+make_interval(days=>recycle_days::integer)
        ))
    );

    -- Other recoverable assets can still depend on a due asset. Preserve their
    -- dependencies until the final recoverable reference expires.
    WITH RECURSIVE protected(id) AS (
        SELECT id FROM assets WHERE purge_after IS NULL OR purge_after>now()
        UNION
        SELECT dep.id FROM protected p JOIN assets a ON a.id=p.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), removed AS (
        DELETE FROM assets a WHERE a.purge_after<=now()
            AND a.id NOT IN (SELECT id FROM protected)
        RETURNING a.id,a.path,a.preview_path
    ), removed_paths(path) AS (
        SELECT path FROM removed UNION SELECT preview_path FROM removed WHERE preview_path IS NOT NULL
    )
    INSERT INTO storage_deletions(path)
    SELECT p.path FROM removed_paths p WHERE NOT EXISTS (
        SELECT 1 FROM assets a WHERE (a.path=p.path OR a.preview_path=p.path)
            AND a.id NOT IN (SELECT id FROM removed)
    ) ON CONFLICT DO NOTHING;
END;
$$;
