
INSERT INTO users(id,username,display_name,platform_role) VALUES ('00000000-0000-0000-0000-000000000101','isolated-fixture','fixture','teacher');
INSERT INTO collections(id,owner_id,kind,name) VALUES ('00000000-0000-0000-0000-000000000102','00000000-0000-0000-0000-000000000101','course','fixture');
INSERT INTO assets(id,owner_id,name,path,media_type,created_at)
SELECT md5('fixture-'||i)::uuid,'00000000-0000-0000-0000-000000000101','fixture','fixture/'||i,'text/plain',now()-interval '60 days'
FROM generate_series(1,1250) i;
INSERT INTO items(id,collection_id,title,kind,asset_id)
SELECT md5('item-fixture-'||i)::uuid,'00000000-0000-0000-0000-000000000102','fixture','file',md5('fixture-'||i)::uuid
FROM generate_series(1,1200) i;
UPDATE items SET deleted=true WHERE id IN (SELECT md5('item-fixture-'||i)::uuid FROM generate_series(1171,1200) i);
UPDATE items SET deleted_at=now()-interval '45 days' WHERE deleted;
UPDATE assets SET recycle_at=now()-interval '50 days',purge_after=now()-interval '20 days' WHERE id IN (SELECT md5('fixture-'||i)::uuid FROM generate_series(1201,1220) i);
UPDATE assets SET created_at=now()-interval '1 day' WHERE id IN (SELECT md5('fixture-'||i)::uuid FROM generate_series(1241,1250) i);
ANALYZE;
