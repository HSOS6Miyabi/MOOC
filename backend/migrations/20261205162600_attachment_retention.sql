-- Recoverable business records retain their attachments until their recycle period ends.
ALTER TABLE collections ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE items ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE comments ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE assessments ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE assets ADD COLUMN retention_grace_at timestamptz;
ALTER TABLE question_bank ADD COLUMN deleted_at timestamptz;
ALTER TABLE class_faq ADD COLUMN deleted_at timestamptz;
ALTER TABLE teaching_drafts ADD COLUMN deleted_at timestamptz;
ALTER TABLE ai_conversations ADD COLUMN purged_at timestamptz;
-- Earlier conversation deletion already erased message contents.
UPDATE ai_conversations SET purged_at=deleted_at WHERE deleted_at IS NOT NULL;

UPDATE collections SET deleted_at=now() WHERE deleted;
UPDATE items SET deleted_at=now() WHERE deleted;
UPDATE comments SET deleted_at=now() WHERE deleted;
UPDATE assessments SET deleted_at=now() WHERE deleted;

CREATE FUNCTION content_deletion_state() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP='UPDATE' THEN
        IF OLD.purged_at IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Content has expired';
        END IF;
        IF NEW.deleted AND NOT OLD.deleted THEN
            NEW.deleted_at := now();
        END IF;
    END IF;
    IF NEW.deleted THEN
        NEW.deleted_at := COALESCE(NEW.deleted_at, now());
    ELSE
        NEW.deleted_at := NULL;
        IF NEW.purged_at IS NOT NULL THEN
            RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Content has expired';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER collection_deletion_state BEFORE INSERT OR UPDATE ON collections
    FOR EACH ROW EXECUTE FUNCTION content_deletion_state();
CREATE TRIGGER item_deletion_state BEFORE INSERT OR UPDATE ON items
    FOR EACH ROW EXECUTE FUNCTION content_deletion_state();
CREATE TRIGGER comment_deletion_state BEFORE INSERT OR UPDATE ON comments
    FOR EACH ROW EXECUTE FUNCTION content_deletion_state();
CREATE TRIGGER assessment_deletion_state BEFORE INSERT OR UPDATE ON assessments
    FOR EACH ROW EXECUTE FUNCTION content_deletion_state();

CREATE FUNCTION check_content_parent() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_TABLE_NAME='items' THEN
        IF EXISTS (SELECT 1 FROM collections WHERE id=NEW.collection_id AND purged_at IS NOT NULL)
           AND NEW.purged_at IS NULL THEN
            RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Collection has expired';
        END IF;
    ELSIF NEW.item_id IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM items WHERE id=NEW.item_id AND purged_at IS NOT NULL)
           AND NEW.purged_at IS NULL THEN
            RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='Item has expired';
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER item_content_parent BEFORE INSERT OR UPDATE ON items
    FOR EACH ROW EXECUTE FUNCTION check_content_parent();
CREATE TRIGGER comment_content_parent BEFORE INSERT OR UPDATE ON comments
    FOR EACH ROW EXECUTE FUNCTION check_content_parent();

CREATE INDEX collections_retention_due ON collections(deleted_at) WHERE deleted AND purged_at IS NULL;
CREATE INDEX items_retention_due ON items(deleted_at) WHERE deleted AND purged_at IS NULL;
CREATE INDEX comments_retention_due ON comments(deleted_at) WHERE deleted AND purged_at IS NULL;
CREATE INDEX assessments_retention_due ON assessments(deleted_at) WHERE deleted AND purged_at IS NULL;
CREATE INDEX bank_retention_due ON question_bank(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX faq_retention_due ON class_faq(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX drafts_retention_due ON teaching_drafts(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX conversations_retention_due ON ai_conversations(deleted_at) WHERE deleted_at IS NOT NULL AND purged_at IS NULL;

CREATE FUNCTION retention_uuid(value text) RETURNS uuid LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT CASE WHEN value ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN value::uuid END
$$;

CREATE FUNCTION retention_question_assets(questions jsonb) RETURNS SETOF uuid LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT DISTINCT retention_uuid(j.value #>> '{}')
    FROM jsonb_path_query(questions, '$[*].attachments[*].id') AS j(value)
    WHERE retention_uuid(j.value #>> '{}') IS NOT NULL
$$;

CREATE FUNCTION retention_link_assets(body text) RETURNS SETOF uuid LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT DISTINCT m.parts[1]::uuid
    FROM regexp_matches(body, '/api/v1/assets/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?![0-9a-f-])', 'gi') AS m(parts)
$$;

CREATE FUNCTION retention_asset_dependencies(metadata jsonb) RETURNS SETOF uuid LANGUAGE sql IMMUTABLE STRICT AS $$
    SELECT retention_uuid(d.value) FROM (VALUES
        (metadata->>'original_asset_id'),
        (metadata->>'source_asset_id'),
        (metadata->>'compatibility_asset_id')
    ) AS d(value) WHERE retention_uuid(d.value) IS NOT NULL
$$;

-- JSON question attachments have no foreign key. Validate newly introduced references
-- within the same write transaction so a concurrent collection cannot leave a dangling ID.
CREATE FUNCTION check_question_asset_references() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous jsonb := '[]';
    current_questions jsonb;
BEGIN
    IF TG_TABLE_NAME='question_bank' THEN
        current_questions := jsonb_build_array(NEW.spec);
        IF TG_OP='UPDATE' THEN previous := jsonb_build_array(OLD.spec); END IF;
    ELSE
        current_questions := NEW.questions;
        IF TG_OP='UPDATE' THEN previous := OLD.questions; END IF;
    END IF;
    IF EXISTS (
        SELECT ref.id FROM retention_question_assets(current_questions) AS ref(id)
        WHERE NOT EXISTS (SELECT 1 FROM retention_question_assets(previous) AS old_ref(id) WHERE old_ref.id=ref.id)
          AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.id=ref.id AND a.recycle_at IS NULL)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='MO002', MESSAGE='Attachment no longer available';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER bank_asset_references BEFORE INSERT OR UPDATE OF spec ON question_bank
    FOR EACH ROW EXECUTE FUNCTION check_question_asset_references();
CREATE TRIGGER assessment_asset_references BEFORE INSERT OR UPDATE OF questions ON assessments
    FOR EACH ROW EXECUTE FUNCTION check_question_asset_references();
CREATE TRIGGER attempt_asset_references BEFORE INSERT OR UPDATE OF questions ON attempts
    FOR EACH ROW EXECUTE FUNCTION check_question_asset_references();

-- Recheck newly attached foreign-key resources after acquiring the write lock.
CREATE FUNCTION check_file_asset_references() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous jsonb := '{}';
    current_row jsonb := to_jsonb(NEW);
    field_name text;
    asset uuid;
BEGIN
    IF TG_OP='UPDATE' THEN previous := to_jsonb(OLD); END IF;
    FOREACH field_name IN ARRAY ARRAY['asset_id','subtitle_asset_id'] LOOP
        asset := retention_uuid(current_row->>field_name);
        IF asset IS NOT NULL AND current_row->>field_name IS DISTINCT FROM previous->>field_name
            AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.id=asset AND a.recycle_at IS NULL)
        THEN
            RAISE EXCEPTION USING ERRCODE='MO002', MESSAGE='Attachment no longer available';
        END IF;
    END LOOP;
    RETURN NEW;
END;
$$;
CREATE TRIGGER item_asset_references BEFORE INSERT OR UPDATE OF asset_id,subtitle_asset_id ON items
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();
CREATE TRIGGER item_image_asset_references BEFORE INSERT OR UPDATE OF asset_id ON item_images
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();
CREATE TRIGGER revision_asset_references BEFORE INSERT OR UPDATE OF asset_id ON item_revisions
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();
CREATE TRIGGER revision_image_asset_references BEFORE INSERT OR UPDATE OF asset_id ON item_revision_images
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();
CREATE TRIGGER comment_image_asset_references BEFORE INSERT OR UPDATE OF asset_id ON comment_images
    FOR EACH ROW EXECUTE FUNCTION check_file_asset_references();

CREATE FUNCTION check_asset_dependencies() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous jsonb := '{}';
BEGIN
    IF TG_OP='UPDATE' THEN previous := OLD.metadata; END IF;
    IF EXISTS (
        SELECT ref.id FROM retention_asset_dependencies(NEW.metadata) AS ref(id)
        WHERE NOT EXISTS (SELECT 1 FROM retention_asset_dependencies(previous) AS old_ref(id) WHERE old_ref.id=ref.id)
          AND NOT EXISTS (SELECT 1 FROM assets a WHERE a.id=ref.id AND a.recycle_at IS NULL)
    ) THEN
        RAISE EXCEPTION USING ERRCODE='MO002', MESSAGE='Related asset no longer available';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER asset_dependency_references BEFORE INSERT OR UPDATE OF metadata ON assets
    FOR EACH ROW EXECUTE FUNCTION check_asset_dependencies();

-- Reference roots include recoverable records, historical revisions and attempts.
-- Only paths served by this application's resource API are extracted from text.
CREATE VIEW asset_retention_roots AS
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
    UNION ALL SELECT asset_id FROM uploads WHERE asset_id IS NOT NULL
    UNION ALL SELECT asset_id FROM storage_uploads WHERE asset_id IS NOT NULL
    UNION ALL SELECT retention_uuid(payload->>'asset_id') FROM jobs WHERE status IN ('queued','running') AND payload ? 'asset_id'
    UNION ALL SELECT retention_uuid(payload->>'source_asset_id') FROM jobs WHERE status IN ('queued','running') AND payload ? 'source_asset_id'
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

-- Each row is one independently recoverable record. Descendants of a deleted
-- collection are recovered with their parent; independently deleted items are listed separately.
CREATE VIEW content_recycle_entries AS
    SELECT 'collection'::text AS kind,c.id,c.name AS title,NULL::uuid AS class_id,c.id AS collection_id,
        c.owner_id,c.deleted_at,true AS restorable FROM collections c WHERE c.deleted AND c.purged_at IS NULL
    UNION ALL SELECT 'item',i.id,i.title,NULL,i.collection_id,c.owner_id,i.deleted_at,NOT c.deleted
        FROM items i JOIN collections c ON c.id=i.collection_id WHERE i.deleted AND i.purged_at IS NULL AND c.purged_at IS NULL
    UNION ALL SELECT 'comment',m.id,COALESCE(NULLIF(left(m.body,120),''),'图片评论'),m.class_id,NULL,m.author_id,m.deleted_at,
        (m.item_id IS NULL OR EXISTS(SELECT 1 FROM items i JOIN collections c ON c.id=i.collection_id
            JOIN class_collections cc ON cc.collection_id=c.id AND cc.class_id=m.class_id
            WHERE i.id=m.item_id AND NOT i.deleted AND NOT c.deleted))
        FROM comments m WHERE m.deleted AND m.purged_at IS NULL
    UNION ALL SELECT 'assessment',e.id,e.title,e.class_id,NULL,NULL,e.deleted_at,true
        FROM assessments e WHERE e.deleted AND e.purged_at IS NULL
    UNION ALL SELECT 'question',b.id,COALESCE(NULLIF(left(b.spec->>'prompt',120),''),'题库题目'),b.class_id,NULL,NULL,b.deleted_at,true
        FROM question_bank b WHERE b.deleted_at IS NOT NULL
    UNION ALL SELECT 'faq',f.id,f.question,f.class_id,NULL,NULL,f.deleted_at,true FROM class_faq f WHERE f.deleted_at IS NOT NULL
    UNION ALL SELECT 'draft',d.id,d.title,d.class_id,NULL,d.author_id,d.deleted_at,true FROM teaching_drafts d WHERE d.deleted_at IS NOT NULL
    UNION ALL SELECT 'conversation',c.id,COALESCE(NULLIF(c.title,''),'未命名会话'),c.class_id,NULL,c.user_id,c.deleted_at,true
        FROM ai_conversations c WHERE c.deleted_at IS NOT NULL AND c.purged_at IS NULL
    UNION ALL SELECT 'asset',a.id,a.name,NULL,NULL,a.owner_id,a.recycle_at,true
        FROM assets a WHERE a.recycle_at IS NOT NULL;

CREATE FUNCTION restore_asset_tree(root uuid, requester uuid, administrator boolean) RETURNS boolean LANGUAGE sql AS $$
    WITH RECURSIVE related(id) AS (
        SELECT id FROM assets WHERE id=root AND recycle_at IS NOT NULL AND (owner_id=requester OR administrator)
        UNION
        SELECT dep.id FROM related r JOIN assets a ON a.id=r.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), restored AS (
        UPDATE assets a SET recycle_at=NULL,purge_after=NULL,retention_grace_at=now(),
            metadata=metadata-'retention'
        WHERE a.id IN (SELECT id FROM related) RETURNING a.id
    )
    SELECT EXISTS(SELECT 1 FROM restored WHERE id=root)
$$;

CREATE FUNCTION maintain_asset_retention(grace_hours bigint, recycle_days bigint) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    cutoff timestamptz := now()-make_interval(days=>recycle_days::integer);
    previous_roots uuid[];
BEGIN
    -- Serialize expiry with business reference writes. Do not wait for active requests.
    LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
        comments, comment_images, question_bank, assessments, attempts, uploads,
        storage_uploads, jobs, assets, teaching_drafts, class_faq,
        ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE NOWAIT;

    SELECT ARRAY(SELECT DISTINCT id FROM asset_retention_roots WHERE id IS NOT NULL) INTO previous_roots;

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
    )
    UPDATE assets a SET
        recycle_at=CASE WHEN a.id IN (SELECT id FROM live) THEN NULL
                        WHEN a.id IN (SELECT id FROM expired) THEN LEAST(COALESCE(a.recycle_at,cutoff),cutoff)
                        ELSE COALESCE(a.recycle_at,now()) END,
        purge_after=CASE WHEN a.id IN (SELECT id FROM live) THEN NULL
                         WHEN a.id IN (SELECT id FROM expired) THEN now()
                         ELSE COALESCE(a.recycle_at,now())+make_interval(days=>recycle_days::integer) END,
        metadata=CASE WHEN a.id IN (SELECT id FROM live) THEN metadata-'retention'
                      ELSE metadata||jsonb_build_object('retention','unlinked') END
    WHERE (a.recycle_at IS NULL AND a.id NOT IN (SELECT id FROM live))
       OR (a.recycle_at IS NOT NULL AND (
            a.id IN (SELECT id FROM live)
            OR a.id IN (SELECT id FROM expired)
            OR a.purge_after IS DISTINCT FROM a.recycle_at+make_interval(days=>recycle_days::integer)
       ));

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
