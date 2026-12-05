-- Recoverable business records retain their attachments until their recycle period ends.
ALTER TABLE collections ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE items ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE comments ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE assessments ADD COLUMN deleted_at timestamptz, ADD COLUMN purged_at timestamptz;
ALTER TABLE assets ADD COLUMN retention_grace_at timestamptz;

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
        CROSS JOIN LATERAL retention_link_assets(m.content) AS ref(id) WHERE c.deleted_at IS NULL
    UNION ALL SELECT ref.id FROM system_settings s CROSS JOIN LATERAL retention_link_assets(s.value::text) AS ref(id);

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
BEGIN
    -- Acquire all relevant write locks without waiting. Readers remain available;
    -- a busy worker retries on the next scheduled sweep.
    LOCK TABLE collections, items, item_revisions, item_images, item_revision_images,
        comments, comment_images, question_bank, assessments, attempts, uploads,
        storage_uploads, jobs, assets, teaching_drafts, class_faq,
        ai_conversations, ai_messages, system_settings IN EXCLUSIVE MODE NOWAIT;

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

    UPDATE assessments e SET purged_at=now(),questions=(
        SELECT COALESCE(jsonb_agg(q.value-'attachments' ORDER BY q.ordinality),'[]'::jsonb)
        FROM jsonb_array_elements(e.questions) WITH ORDINALITY AS q(value,ordinality)
    ) WHERE e.deleted AND e.purged_at IS NULL AND e.deleted_at<=cutoff
        AND NOT EXISTS (SELECT 1 FROM attempts t WHERE t.assessment_id=e.id AND t.status='working');

    -- Trace from business references and temporary upload/restore protection.
    -- UNION (not UNION ALL) terminates even for cyclic video dependencies.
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
    ), recoverable(id) AS (
        SELECT id FROM assets WHERE purge_after IS NULL OR purge_after>now()
        UNION
        SELECT dep.id FROM recoverable r JOIN assets a ON a.id=r.id
        CROSS JOIN LATERAL retention_asset_dependencies(a.metadata) AS dep(id)
    ), restored AS (
        UPDATE assets a SET recycle_at=NULL,purge_after=NULL,metadata=metadata-'retention'
        WHERE a.recycle_at IS NOT NULL AND a.id IN (SELECT id FROM live)
        RETURNING a.id
    ), recycled AS (
        UPDATE assets a SET recycle_at=now(),purge_after=now()+make_interval(days=>recycle_days::integer),
            metadata=metadata||jsonb_build_object('retention','unlinked')
        WHERE a.recycle_at IS NULL AND a.id NOT IN (SELECT id FROM live)
        RETURNING a.id
    ), removed AS (
        DELETE FROM assets a WHERE a.purge_after<=now()
            AND a.id NOT IN (SELECT id FROM live)
            AND a.id NOT IN (SELECT id FROM recoverable)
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
