ALTER TABLE jobs ADD COLUMN priority integer NOT NULL DEFAULT 0 CHECK (priority BETWEEN -10 AND 10);
CREATE INDEX jobs_dispatch_priority ON jobs(priority DESC,created_at,id) WHERE status='queued';
CREATE TABLE job_scheduling (
    kind text PRIMARY KEY CHECK (kind IN ('*','video','document','probe','judge','java_run','quality','similarity')),
    paused boolean NOT NULL DEFAULT false
);

CREATE FUNCTION storage_provider_key(path text) RETURNS text LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE AS $$
    SELECT CASE WHEN path LIKE 's3/%' THEN split_part(path,'/',2) ELSE 'local' END
$$;

CREATE VIEW storage_usage_current AS
WITH providers AS (
    SELECT 'local'::text AS provider_key
    UNION SELECT id::text FROM storage_providers
), objects AS (
    SELECT storage_provider_key(path) AS provider_key,path,max(size) AS bytes,
        sum(size)::bigint AS logical_bytes,count(*) AS asset_count,
        COALESCE(sum(size) FILTER (WHERE recycle_at IS NOT NULL),0)::bigint AS recycled_bytes
    FROM assets GROUP BY 1,2
), totals AS (
    SELECT provider_key,sum(asset_count)::bigint AS asset_count,
        sum(logical_bytes)::bigint AS logical_bytes,sum(bytes)::bigint AS stored_bytes,
        sum(recycled_bytes)::bigint AS recycled_bytes
    FROM objects GROUP BY provider_key
)
SELECT p.provider_key,COALESCE(t.asset_count,0) AS asset_count,
    COALESCE(t.logical_bytes,0) AS logical_bytes,COALESCE(t.stored_bytes,0) AS stored_bytes,
    COALESCE(t.recycled_bytes,0) AS recycled_bytes
FROM providers p LEFT JOIN totals t USING(provider_key);

CREATE TABLE storage_usage_history (
    day date NOT NULL,
    provider_key text NOT NULL,
    asset_count bigint NOT NULL,
    logical_bytes bigint NOT NULL,
    stored_bytes bigint NOT NULL,
    recycled_bytes bigint NOT NULL,
    PRIMARY KEY(day,provider_key)
);
INSERT INTO storage_usage_history
SELECT (now() AT TIME ZONE 'UTC')::date,* FROM storage_usage_current;

CREATE TABLE asset_dedup_checks (
    asset_id uuid PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    path text NOT NULL,
    size bigint NOT NULL,
    digest bytea CHECK (digest IS NULL OR octet_length(digest)=32),
    checked_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX asset_dedup_candidates ON assets(owner_id,storage_provider_key(path),media_type,size)
    WHERE state='ready' AND size>0;
CREATE INDEX asset_dedup_digest ON asset_dedup_checks(digest) WHERE digest IS NOT NULL;

-- Use the same expiry routines as periodic maintenance. The caller locks
-- system settings and template references before entering this function.
CREATE FUNCTION admin_clean_recycle(requester uuid, entries jsonb, grace_hours bigint, recycle_days bigint)
RETURNS void LANGUAGE plpgsql AS $$
DECLARE
    entry jsonb;
    entry_kind text;
    entry_id uuid;
    target_table text;
    deleted_column text;
    cutoff timestamptz := now()-make_interval(days=>recycle_days::integer);
    retained boolean;
BEGIN
    IF NOT EXISTS (SELECT 1 FROM users WHERE id=requester AND platform_role='admin') THEN
        RAISE EXCEPTION USING ERRCODE='MO004', MESSAGE='没有访问权限';
    END IF;
    LOCK TABLE classes, members, class_collections, invites, assessments, comments,
        question_bank, class_faq, teaching_drafts, ai_conversations, attempts,
        collections, items, item_revisions, item_images, item_revision_images,
        comment_images, uploads, storage_uploads, jobs, assets, ai_messages
        IN EXCLUSIVE MODE NOWAIT;
    FOR entry IN SELECT DISTINCT value FROM jsonb_array_elements(entries) LOOP
        entry_kind := entry->>'kind';
        entry_id := (entry->>'id')::uuid;
        IF NOT EXISTS (SELECT 1 FROM content_recycle_entries r
            WHERE r.kind=entry_kind AND r.id=entry_id
            AND (r.kind<>'conversation' OR r.owner_id=requester)) THEN
            RAISE EXCEPTION USING ERRCODE='MO001', MESSAGE='回收站记录不存在';
        END IF;
        target_table := CASE entry_kind
            WHEN 'class' THEN 'classes' WHEN 'collection' THEN 'collections'
            WHEN 'item' THEN 'items' WHEN 'comment' THEN 'comments'
            WHEN 'assessment' THEN 'assessments' WHEN 'question' THEN 'question_bank'
            WHEN 'faq' THEN 'class_faq' WHEN 'draft' THEN 'teaching_drafts'
            WHEN 'conversation' THEN 'ai_conversations' WHEN 'asset' THEN 'assets' END;
        IF target_table IS NULL THEN
            RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='回收站内容类型无效';
        END IF;
        deleted_column := CASE WHEN entry_kind='asset' THEN 'recycle_at' ELSE 'deleted_at' END;
        EXECUTE format('UPDATE %I SET %I=LEAST(%I,$1) WHERE id=$2 AND %I IS NOT NULL',
            target_table,deleted_column,deleted_column,deleted_column) USING cutoff,entry_id;
    END LOOP;
    PERFORM maintain_class_retention(recycle_days);
    PERFORM maintain_asset_retention(grace_hours,recycle_days);
    FOR entry IN SELECT DISTINCT value FROM jsonb_array_elements(entries) LOOP
        entry_kind := entry->>'kind';
        entry_id := (entry->>'id')::uuid;
        target_table := CASE entry_kind
            WHEN 'class' THEN 'classes' WHEN 'collection' THEN 'collections'
            WHEN 'item' THEN 'items' WHEN 'comment' THEN 'comments'
            WHEN 'assessment' THEN 'assessments' WHEN 'question' THEN 'question_bank'
            WHEN 'faq' THEN 'class_faq' WHEN 'draft' THEN 'teaching_drafts'
            WHEN 'conversation' THEN 'ai_conversations' WHEN 'asset' THEN 'assets' END;
        IF entry_kind IN ('question','faq','draft','asset') THEN
            EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I WHERE id=$1)',target_table)
                INTO retained USING entry_id;
        ELSE
            EXECUTE format('SELECT EXISTS(SELECT 1 FROM %I WHERE id=$1 AND purged_at IS NULL)',target_table)
                INTO retained USING entry_id;
        END IF;
        IF retained THEN
            RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='所选内容仍有引用或正在使用，无法永久清理';
        END IF;
    END LOOP;
END;
$$;
