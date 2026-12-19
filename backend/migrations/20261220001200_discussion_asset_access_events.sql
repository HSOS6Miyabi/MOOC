-- Existing 00300 already notifies on real asset lifecycle changes. Also
-- wake the exact existing asset scope when a discussion reference changes.
CREATE FUNCTION smartcourse_signal_discussion_asset_reference() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    IF TG_OP = 'UPDATE' AND ROW(OLD.comment_id, OLD.asset_id)
        IS NOT DISTINCT FROM ROW(NEW.comment_id, NEW.asset_id)
    THEN RETURN NULL; END IF;
    IF TG_OP <> 'INSERT' THEN
        PERFORM smartcourse_signal_scope('asset', OLD.asset_id);
    END IF;
    IF TG_OP <> 'DELETE' THEN
        PERFORM smartcourse_signal_scope('asset', NEW.asset_id);
    END IF;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_discussion_asset_reference_events
AFTER INSERT OR DELETE OR UPDATE OF comment_id, asset_id ON comment_images
FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_discussion_asset_reference();

CREATE FUNCTION smartcourse_signal_discussion_asset_visibility() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM smartcourse_signal_scope('asset', i.asset_id)
    FROM comment_images i WHERE i.comment_id = NEW.id;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_discussion_asset_visibility_events
AFTER UPDATE OF class_id, item_id, target_kind, deleted ON comments
FOR EACH ROW
WHEN (ROW(OLD.class_id, OLD.item_id, OLD.target_kind, OLD.deleted)
   IS DISTINCT FROM ROW(NEW.class_id, NEW.item_id, NEW.target_kind, NEW.deleted))
EXECUTE FUNCTION smartcourse_signal_discussion_asset_visibility();
