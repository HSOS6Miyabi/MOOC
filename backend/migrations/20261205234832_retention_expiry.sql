-- Preserve expired content attachment eligibility while temporary references remain.
ALTER TABLE assets ADD COLUMN retention_content_expired boolean NOT NULL DEFAULT false;

CREATE VIEW asset_retention_content_roots AS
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
    UNION ALL SELECT ref.id FROM system_settings s CROSS JOIN LATERAL retention_link_assets(s.value::text) AS ref(id);

CREATE OR REPLACE VIEW asset_retention_roots AS
    SELECT id FROM asset_retention_content_roots
    UNION ALL SELECT asset_id FROM uploads WHERE asset_id IS NOT NULL
    UNION ALL SELECT asset_id FROM storage_uploads WHERE asset_id IS NOT NULL
    UNION ALL SELECT retention_uuid(payload->>'asset_id') FROM jobs WHERE status IN ('queued','running') AND payload ? 'asset_id'
    UNION ALL SELECT retention_uuid(payload->>'source_asset_id') FROM jobs WHERE status IN ('queued','running') AND payload ? 'source_asset_id';

CREATE OR REPLACE FUNCTION restore_asset_tree(root uuid, requester uuid, administrator boolean) RETURNS boolean LANGUAGE sql AS $$
    WITH RECURSIVE related(id) AS (
        SELECT id FROM assets WHERE id=root AND recycle_at IS NOT NULL AND (owner_id=requester OR administrator)
        UNION
        SELECT dep.id FROM related r JOIN assets a ON a.id=r.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), restored AS (
        UPDATE assets a SET recycle_at=NULL,purge_after=NULL,retention_grace_at=now(),retention_content_expired=false,
            metadata=metadata-'retention'
        WHERE a.id IN (SELECT id FROM related) RETURNING a.id
    )
    SELECT EXISTS(SELECT 1 FROM restored WHERE id=root)
$$;

CREATE OR REPLACE FUNCTION maintain_asset_retention(grace_hours bigint, recycle_days bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := now()-make_interval(days=>recycle_days::integer);
    previous_roots uuid[];
BEGIN
    -- Serialize expiry with business reference writes. Do not wait for active requests.
    LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
        comments, comment_images, question_bank, assessments, attempts, uploads,
        storage_uploads, jobs, assets, teaching_drafts, class_faq,
        ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE NOWAIT;

    SELECT ARRAY(SELECT DISTINCT id FROM asset_retention_content_roots WHERE id IS NOT NULL) INTO previous_roots;

    UPDATE collections SET purged_at=now()
        WHERE deleted AND purged_at IS NULL AND deleted_at<=cutoff;
    UPDATE items i SET deleted=true,purged_at=now(),asset_id=NULL,subtitle_asset_id=NULL,body_markdown=''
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
    UPDATE ai_messages m SET content='',sources='[]',context='{}',
        response_status=CASE WHEN response_status='pending' THEN 'failed' ELSE response_status END
        FROM ai_conversations c WHERE m.conversation_id=c.id AND c.purged_at IS NOT NULL
            AND (m.content<>'' OR m.sources<>'[]' OR m.context<>'{}' OR m.response_status='pending');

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
