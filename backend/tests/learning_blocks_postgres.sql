-- Run only against a disposable database with the deployed migration chain applied.
BEGIN;
INSERT INTO users(id,username,display_name,platform_role)
  VALUES('00000000-0000-0000-0000-000000000b01','blocks-fixture','Blocks fixture','teacher');
INSERT INTO collections(id,owner_id,kind,name)
  VALUES('00000000-0000-0000-0000-000000000b02','00000000-0000-0000-0000-000000000b01','course','Blocks fixture');
INSERT INTO assets(id,owner_id,name,path,media_type) SELECT
  id::uuid,'00000000-0000-0000-0000-000000000b01',f,'blocks-fixture/'||f,mime
  FROM (VALUES
    ('00000000-0000-0000-0000-000000000b03','legacy.pdf','application/pdf'),
    ('00000000-0000-0000-0000-000000000b04','appendix.zip','application/zip'),
    ('00000000-0000-0000-0000-000000000b05','lesson.mp4','video/mp4'),
    ('00000000-0000-0000-0000-000000000b06','lesson.vtt','text/vtt')
  ) AS x(id,f,mime);
INSERT INTO items(id,collection_id,title,kind,asset_id,body_markdown) VALUES(
  '00000000-0000-0000-0000-000000000b07','00000000-0000-0000-0000-000000000b02',
  'Legacy resource','document','00000000-0000-0000-0000-000000000b03','Legacy introduction'
);
INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot)
  SELECT id,content_revision,asset_id,body_markdown,to_jsonb(i) FROM items i
  WHERE i.id='00000000-0000-0000-0000-000000000b07';
DO $$
DECLARE
    i uuid := '00000000-0000-0000-0000-000000000b07';
    current_blocks jsonb := '[
      {"id":"00000000-0000-0000-0000-000000000b10","kind":"markdown","markdown":"Intro"},
      {"id":"00000000-0000-0000-0000-000000000b11","kind":"document","asset_id":"00000000-0000-0000-0000-000000000b03"},
      {"id":"00000000-0000-0000-0000-000000000b12","kind":"document","asset_id":"00000000-0000-0000-0000-000000000b04"},
      {"id":"00000000-0000-0000-0000-000000000b13","kind":"video","asset_id":"00000000-0000-0000-0000-000000000b05","subtitle_asset_id":"00000000-0000-0000-0000-000000000b06"},
      {"id":"00000000-0000-0000-0000-000000000b14","kind":"code","files":[{"name":"main.py","content":"literal text not evaluated"}]}
    ]';
    historical_attachments uuid[] := ARRAY[
      '00000000-0000-0000-0000-000000000b03','00000000-0000-0000-0000-000000000b04',
      '00000000-0000-0000-0000-000000000b05','00000000-0000-0000-0000-000000000b06'
    ]::uuid[];
BEGIN
    IF NOT EXISTS (SELECT FROM items WHERE id=i AND blocks IS NULL AND body_markdown='Legacy introduction') OR
       EXISTS (SELECT FROM item_block_assets WHERE item_id=i) THEN
        RAISE EXCEPTION 'legacy content changed or was given structured attachments';
    END IF;
    UPDATE items SET blocks=current_blocks,content_revision=2 WHERE id=i;
    INSERT INTO item_revisions(item_id,revision,asset_id,body_markdown,snapshot)
      SELECT id,content_revision,asset_id,body_markdown,to_jsonb(src) FROM items src WHERE id=i;
    IF (SELECT array_agg(asset_id ORDER BY asset_id) FROM item_block_assets WHERE item_id=i)
          IS DISTINCT FROM historical_attachments OR
       (SELECT array_agg(asset_id ORDER BY asset_id) FROM item_revision_block_assets WHERE item_id=i AND revision=2)
          IS DISTINCT FROM historical_attachments THEN
        RAISE EXCEPTION 'not all attachments incl. secondary doc/video subtitle survived';
    END IF;
    UPDATE items SET blocks=blocks - 2,content_revision=3 WHERE id=i;
    IF (SELECT count(*) FROM item_block_assets WHERE item_id=i)<>3 OR
       (SELECT snapshot->'blocks' FROM item_revisions WHERE item_id=i AND revision=2) IS DISTINCT FROM current_blocks OR
       NOT EXISTS (SELECT FROM asset_retention_content_roots WHERE id='00000000-0000-0000-0000-000000000b04') THEN
        RAISE EXCEPTION 'removed live attachment must remain retained exactly in history';
    END IF;
    BEGIN
        UPDATE items SET blocks='{}' WHERE id=i;
        RAISE EXCEPTION 'invalid blocks passed the shape guard';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
    BEGIN
        UPDATE items SET blocks='[{"kind":"video","asset_id":"00000000-0000-0000-0000-000000000bad"}]' WHERE id=i;
        RAISE EXCEPTION 'unavailable asset passed';
    EXCEPTION WHEN SQLSTATE 'MO002' THEN NULL;
    END;
    IF (SELECT count(*) FROM item_block_assets WHERE item_id=i)<>3 THEN
        RAISE EXCEPTION 'failing write did not roll back its child relationships';
    END IF;
    UPDATE items SET deleted=true WHERE id=i;
    UPDATE items SET deleted_at=now()-interval '100 days' WHERE id=i;
    PERFORM maintain_asset_retention(48,30);
    IF NOT EXISTS(SELECT FROM items WHERE id=i AND purged_at IS NOT NULL AND blocks IS NULL) OR
       EXISTS(SELECT FROM item_block_assets WHERE item_id=i) OR
       EXISTS(SELECT FROM item_revision_block_assets WHERE item_id=i) THEN
        RAISE EXCEPTION 'expiry did not clear protected content or relationship rows';
    END IF;
END;
$$;
ROLLBACK;
