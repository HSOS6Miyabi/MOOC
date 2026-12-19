-- Scoped invalidation for visible course access and shared compatibility video.
-- Only scope keys are exchanged, never result/trace/permission details.
CREATE FUNCTION smartcourse_signal_course_access() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND NOT EXISTS (
        SELECT 1 FROM unnest(TG_ARGV) AS fields(name)
        WHERE (to_jsonb(OLD)->fields.name) IS DISTINCT FROM (to_jsonb(NEW)->fields.name)
    ) THEN RETURN NULL; END IF;
    PERFORM pg_notify('smartcourse_job_event_v1', 'access_policy');
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_collection_access_events
AFTER DELETE OR UPDATE OF id, owner_id, published, deleted, purged_at, kind ON collections
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access(
    'id', 'owner_id', 'published', 'deleted', 'purged_at', 'kind'
);
CREATE TRIGGER smartcourse_class_collection_access_events
AFTER INSERT OR DELETE OR UPDATE OF class_id, collection_id, open_at, allow_download ON class_collections
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access(
    'class_id', 'collection_id', 'open_at', 'allow_download'
);
CREATE TRIGGER smartcourse_collaborator_access_events
AFTER INSERT OR DELETE OR UPDATE OF collection_id, user_id ON collaborators
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access('collection_id', 'user_id');
CREATE TRIGGER smartcourse_item_access_events
AFTER DELETE OR UPDATE OF id, collection_id, deleted, purged_at ON items
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access('id', 'collection_id', 'deleted', 'purged_at');
CREATE TRIGGER smartcourse_class_reader_access_events
AFTER DELETE OR UPDATE OF id, organization_id, deleted_at, owner_id ON classes
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access('id', 'organization_id', 'deleted_at', 'owner_id');
CREATE TRIGGER smartcourse_class_reader_feature_events
AFTER INSERT OR DELETE OR UPDATE OF class_id, features ON class_feature_settings
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_course_access('class_id', 'features');

CREATE FUNCTION smartcourse_signal_compatibility_source(metadata jsonb, from_job boolean) RETURNS void
LANGUAGE plpgsql AS $$
DECLARE source text;
BEGIN
    IF from_job THEN
        IF metadata->'options'->'compatibility' IS DISTINCT FROM 'true'::jsonb THEN RETURN; END IF;
    ELSE
        IF metadata->'compatibility' IS DISTINCT FROM 'true'::jsonb THEN RETURN; END IF;
    END IF;
    source := metadata->>'source_asset_id';
    -- A malformed historical payload must never abort a worker's transaction.
    IF source ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    THEN PERFORM smartcourse_signal_scope('asset', source::uuid); END IF;
END $$;

CREATE FUNCTION smartcourse_signal_compatibility_job() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND
       ROW(OLD.kind, OLD.status, OLD.payload) IS NOT DISTINCT FROM ROW(NEW.kind, NEW.status, NEW.payload)
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' AND OLD.kind='video' THEN
        PERFORM smartcourse_signal_compatibility_source(OLD.payload, true);
    END IF;
    IF TG_OP <> 'DELETE' AND NEW.kind='video' THEN
        PERFORM smartcourse_signal_compatibility_source(NEW.payload, true);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_compatibility_job_events
AFTER INSERT OR DELETE OR UPDATE OF kind, status, payload ON jobs
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_compatibility_job();

CREATE FUNCTION smartcourse_signal_compatibility_asset() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND
       ROW(OLD.id, OLD.owner_id, OLD.state, OLD.media_type, OLD.recycle_at, OLD.metadata->'compatibility',
           OLD.metadata->'source_asset_id', OLD.metadata->'compatibility_asset_id')
       IS NOT DISTINCT FROM
       ROW(NEW.id, NEW.owner_id, NEW.state, NEW.media_type, NEW.recycle_at, NEW.metadata->'compatibility',
           NEW.metadata->'source_asset_id', NEW.metadata->'compatibility_asset_id')
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('asset', OLD.id);
        PERFORM smartcourse_signal_compatibility_source(OLD.metadata, false);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        IF TG_OP = 'UPDATE' THEN PERFORM smartcourse_signal_scope('asset', NEW.id); END IF;
        PERFORM smartcourse_signal_compatibility_source(NEW.metadata, false);
    END IF;
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_compatibility_asset_events
AFTER INSERT OR DELETE OR UPDATE OF id, owner_id, state, media_type, recycle_at, metadata ON assets
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_compatibility_asset();

-- Removing a video reference is a permission change for that particular asset,
-- including a video nested inside a lesson. It is not an all-content broadcast.
CREATE FUNCTION smartcourse_signal_compatibility_reference() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    column_name text := TG_ARGV[0];
    previous_id uuid;
    current_id uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN previous_id := (to_jsonb(OLD)->>column_name)::uuid; END IF;
    IF TG_OP <> 'DELETE' THEN current_id := (to_jsonb(NEW)->>column_name)::uuid; END IF;
    IF TG_OP = 'UPDATE' AND previous_id IS NOT DISTINCT FROM current_id AND
       (to_jsonb(OLD)->'item_id') IS NOT DISTINCT FROM (to_jsonb(NEW)->'item_id')
    THEN RETURN NULL; END IF;
    PERFORM smartcourse_signal_scope('asset', previous_id);
    PERFORM smartcourse_signal_scope('asset', current_id);
    RETURN NULL;
END $$;
CREATE TRIGGER smartcourse_compatibility_item_asset_events
AFTER UPDATE OF asset_id ON items FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_compatibility_reference('asset_id');
CREATE TRIGGER smartcourse_compatibility_block_asset_events
AFTER INSERT OR DELETE OR UPDATE OF item_id, asset_id ON item_block_assets
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_compatibility_reference('asset_id');
