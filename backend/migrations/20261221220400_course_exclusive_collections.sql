-- Course-exclusive collections deliberately leave all existing shared collections unchanged.
ALTER TABLE collections ADD COLUMN exclusive_class_id uuid REFERENCES classes(id);
ALTER TABLE collections ADD COLUMN class_recycled boolean NOT NULL DEFAULT false;
ALTER TABLE collections ADD CONSTRAINT collection_class_recycle_check
    CHECK (NOT class_recycled OR (exclusive_class_id IS NOT NULL AND deleted));
CREATE INDEX collections_exclusive_class_idx ON collections(exclusive_class_id)
    WHERE exclusive_class_id IS NOT NULL;

-- A permanent owner class id survives the class's existing purge tombstone.
CREATE FUNCTION guard_exclusive_collection() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent classes%ROWTYPE;
BEGIN
    IF TG_OP='UPDATE' AND NEW.exclusive_class_id IS DISTINCT FROM OLD.exclusive_class_id THEN
        RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='专属集合的所属教学班不可修改';
    END IF;
    IF NEW.exclusive_class_id IS NULL THEN RETURN NEW; END IF;
    SELECT * INTO parent FROM classes WHERE id=NEW.exclusive_class_id;
    IF NOT FOUND OR NEW.owner_id<>parent.owner_id THEN
        RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='专属集合管理权随教学班归属';
    END IF;
    IF NOT NEW.deleted AND parent.deleted_at IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='请先恢复所属教学班';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER exclusive_collection_guard BEFORE INSERT OR UPDATE OF exclusive_class_id,owner_id,deleted ON collections
    FOR EACH ROW EXECUTE FUNCTION guard_exclusive_collection();

CREATE FUNCTION guard_exclusive_collection_link() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_class uuid;
BEGIN
    SELECT exclusive_class_id INTO owner_class FROM collections WHERE id=NEW.collection_id FOR SHARE;
    IF owner_class IS NOT NULL AND owner_class<>NEW.class_id THEN
        RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='课程专属集合不能关联其他教学班；请创建独立集合或使用私有模板复制';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER exclusive_collection_link_guard BEFORE INSERT OR UPDATE OF class_id,collection_id ON class_collections
    FOR EACH ROW EXECUTE FUNCTION guard_exclusive_collection_link();

CREATE FUNCTION guard_exclusive_collection_collaborator() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF EXISTS (SELECT 1 FROM collections WHERE id=NEW.collection_id AND exclusive_class_id IS NOT NULL) THEN
        RAISE EXCEPTION USING ERRCODE='MO003', MESSAGE='课程专属集合由所属教学班协作教师管理';
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER exclusive_collection_collaborator_guard BEFORE INSERT OR UPDATE OF collection_id ON collaborators
    FOR EACH ROW EXECUTE FUNCTION guard_exclusive_collection_collaborator();

-- Existing class recycle/restore and expiry workflows update the class row.
-- Mark only collections recycled by the parent; do not resurrect an earlier independent deletion.
CREATE FUNCTION synchronize_exclusive_collections() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW.owner_id IS DISTINCT FROM OLD.owner_id THEN
        UPDATE collections SET owner_id=NEW.owner_id
            WHERE exclusive_class_id=NEW.id AND purged_at IS NULL;
    END IF;
    IF OLD.deleted_at IS NULL AND NEW.deleted_at IS NOT NULL THEN
        UPDATE collections SET deleted=true,class_recycled=true,deleted_at=NEW.deleted_at
            WHERE exclusive_class_id=NEW.id AND NOT deleted AND purged_at IS NULL;
    ELSIF OLD.deleted_at IS NOT NULL AND NEW.deleted_at IS NULL THEN
        UPDATE collections SET deleted=false,class_recycled=false
            WHERE exclusive_class_id=NEW.id AND class_recycled AND purged_at IS NULL;
    ELSIF NEW.deleted_at IS NOT NULL AND NEW.deleted_at IS DISTINCT FROM OLD.deleted_at THEN
        -- Explicit administrator expiry can advance the parent's existing recycle clock.
        UPDATE collections SET deleted_at=LEAST(deleted_at,NEW.deleted_at)
            WHERE exclusive_class_id=NEW.id AND class_recycled AND purged_at IS NULL;
    END IF;
    IF OLD.purged_at IS NULL AND NEW.purged_at IS NOT NULL THEN
        -- On actual class expiry (including explicit permanent cleanup), every
        -- remaining exclusive collection follows the parent's cutoff. An
        -- independent earlier deletion never gets restored with the class.
        UPDATE collections SET deleted=true,class_recycled=true
            WHERE exclusive_class_id=NEW.id AND NOT deleted AND purged_at IS NULL;
        UPDATE collections SET deleted_at=LEAST(deleted_at,NEW.deleted_at)
            WHERE exclusive_class_id=NEW.id AND deleted AND purged_at IS NULL;
    END IF;
    RETURN NEW;
END;
$$;
CREATE TRIGGER class_exclusive_collection_lifecycle AFTER UPDATE OF owner_id,deleted_at,purged_at ON classes
    FOR EACH ROW EXECUTE FUNCTION synchronize_exclusive_collections();

-- A recycled class represents its exclusive descendants in the existing recycle bin.
-- When restored, independently deleted collections/items resume their own normal entries.
CREATE OR REPLACE VIEW content_recycle_entries AS
    SELECT r.kind,r.id,r.title,COALESCE(r.class_id,k.exclusive_class_id) AS class_id,r.collection_id,r.owner_id,r.deleted_at,r.restorable FROM content_recycle_entries_content r
    LEFT JOIN classes c ON c.id=r.class_id
    LEFT JOIN collections k ON k.id=r.collection_id
    LEFT JOIN classes parent ON parent.id=k.exclusive_class_id
    WHERE (r.class_id IS NULL OR c.deleted_at IS NULL)
      AND (k.exclusive_class_id IS NULL OR parent.deleted_at IS NULL)
    UNION ALL
    SELECT 'class'::text,c.id,c.name,c.id,NULL::uuid,c.owner_id,c.deleted_at,true
    FROM classes c WHERE c.deleted_at IS NOT NULL AND c.purged_at IS NULL;

-- Private template instantiation may copy a new exclusive collection, never publish
-- the class-specific snapshot into the shared template catalogue.
ALTER TABLE course_templates ADD CONSTRAINT course_template_exclusive_not_shared
    CHECK (NOT shared OR NOT jsonb_path_exists(snapshot,'$.collections[*] ? (@.exclusive == true)'));
