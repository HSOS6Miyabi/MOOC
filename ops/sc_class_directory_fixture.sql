\set ON_ERROR_STOP on
CREATE EXTENSION timescaledb;
CREATE TABLE users(id uuid PRIMARY KEY, display_name text NOT NULL, username text NOT NULL,avatar_asset_id uuid);
CREATE TABLE organization_units(id uuid PRIMARY KEY,name text NOT NULL);
CREATE TABLE academic_periods(id uuid PRIMARY KEY,parent_id uuid REFERENCES academic_periods(id),name text NOT NULL);
CREATE TABLE classes(id uuid PRIMARY KEY, owner_id uuid NOT NULL REFERENCES users(id),name text NOT NULL,created_at timestamptz NOT NULL,
deleted_at timestamptz,archived boolean NOT NULL,organization_id uuid REFERENCES organization_units(id),period_id uuid REFERENCES academic_periods(id));
CREATE TABLE members(class_id uuid NOT NULL REFERENCES classes(id),user_id uuid NOT NULL REFERENCES users(id),role text NOT NULL,status text NOT NULL, PRIMARY KEY(class_id,user_id));
CREATE INDEX class_recycle_due ON classes(deleted_at) WHERE deleted_at IS NOT NULL;
CREATE INDEX classes_period ON classes(period_id);
CREATE INDEX classes_organization ON classes(organization_id);
INSERT INTO users SELECT md5('user:'||g)::uuid, 'Person '||g,'usr'||g,NULL FROM generate_series(1,10000) g;
INSERT INTO organization_units SELECT md5('org:'||g)::uuid,'Org '||g FROM generate_series(1,100) g;
INSERT INTO academic_periods SELECT md5('year:'||g)::uuid,NULL,'Year '||g FROM generate_series(1,10) g;
INSERT INTO academic_periods SELECT md5('period:'||g)::uuid,md5('year:'||(g%10+1))::uuid,'Term '||g FROM generate_series(1,100) g;
INSERT INTO classes SELECT md5('class:'||g)::uuid,md5('user:'||(g%10000+1))::uuid,'Class '||g,'2026-01-01'::timestamptz + (g/10)*interval '5 seconds',
 CASE WHEN g%7=0 THEN '2026-12-01'::timestamptz END, g%2=0,
 CASE WHEN g%5<>0 THEN md5('org:'||(g%100+1))::uuid END,
 CASE WHEN g%4<>0 THEN md5('period:'||(g%100+1))::uuid END
 FROM generate_series(1,120000) g;
INSERT INTO members SELECT md5('class:'||g)::uuid,md5('user:'||(g%10000+1))::uuid,'student','active' FROM generate_series(1,120000) g WHERE g%2=0;
-- Authorization canary only; production scoped SQL remains byte-for-byte
-- unchanged. Global-admin queries must bypass this stub just as in the app.
CREATE FUNCTION authorization_class(requester uuid,permission text,class uuid) RETURNS boolean LANGUAGE sql STABLE STRICT AS $$
 SELECT requester=md5('staff')::uuid AND permission='class.directory' AND class=md5('class:1')::uuid
$$;
VACUUM ANALYZE classes; VACUUM ANALYZE users; VACUUM ANALYZE members;
ANALYZE organization_units; ANALYZE academic_periods;
CREATE TEMP TABLE page_before AS SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'students',(SELECT count(*) FROM members m WHERE m.class_id=c.id AND m.role='student' AND m.status='active')) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0) ORDER BY c.created_at DESC,c.id LIMIT 50 OFFSET 0;
CREATE TEMP TABLE observations(phase text,p jsonb);
CREATE TEMP TABLE benchmark_input(phase text,sql text);
INSERT INTO benchmark_input VALUES
 ('old_count',$q$SELECT count(*) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0)$q$),
 ('fast_count',$q$SELECT count(*) FROM classes WHERE deleted_at IS NULL$q$),
 ('old_page',$q$SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'students',(SELECT count(*) FROM members m WHERE m.class_id=c.id AND m.role='student' AND m.status='active')) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0) ORDER BY c.created_at DESC,c.id LIMIT 50 OFFSET 0$q$);
CREATE FUNCTION pg_temp.bench() RETURNS void LANGUAGE plpgsql AS $f$
DECLARE r record; p jsonb; i integer;
BEGIN
 FOR r IN SELECT * FROM benchmark_input LOOP
  FOR i IN 1..11 LOOP
   EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' || r.sql INTO p;
   IF i>=2 THEN INSERT INTO observations VALUES(r.phase,p); END IF;
  END LOOP;
 END LOOP;
END
$f$;
SELECT pg_temp.bench();
TRUNCATE benchmark_input;
\ir ../backend/migrations/20261220204701_class_directory_order.sql
ANALYZE classes;
INSERT INTO benchmark_input VALUES ('indexed_page',$q$SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'students',(SELECT count(*) FROM members m WHERE m.class_id=c.id AND m.role='student' AND m.status='active')) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0) ORDER BY c.created_at DESC,c.id LIMIT 50 OFFSET 0$q$);
SELECT pg_temp.bench();
CREATE TEMP TABLE page_after AS SELECT to_jsonb(c)||jsonb_build_object('owner',u.display_name,'owner_username',u.username,'owner_avatar_asset_id',u.avatar_asset_id,'organization_name',o.name,'period_name',concat_ws(' / ',y.name,t.name),'students',(SELECT count(*) FROM members m WHERE m.class_id=c.id AND m.role='student' AND m.status='active')) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0) ORDER BY c.created_at DESC,c.id LIMIT 50 OFFSET 0;
DO $guard$
BEGIN
 IF (SELECT count(*) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0)) <> (SELECT count(*) FROM classes WHERE deleted_at IS NULL) THEN RAISE EXCEPTION 'default count mismatch'; END IF;
 IF (SELECT count(*) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (false OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND (''='' OR c.archived=(''='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0))<>1 OR (SELECT count(*) FROM classes c JOIN users u ON u.id=c.owner_id LEFT JOIN organization_units o ON o.id=c.organization_id LEFT JOIN academic_periods t ON t.id=c.period_id LEFT JOIN academic_periods y ON y.id=t.parent_id WHERE c.deleted_at IS NULL AND (true OR authorization_class(md5('staff')::uuid,'class.directory',c.id)) AND ('archived'='' OR c.archived=('archived'='archived')) AND strpos(lower(concat_ws(' ',c.name,u.display_name,o.name,t.name,y.name)),lower(''))>0 AND (''='' OR strpos(lower(concat_ws(' ',o.name,t.name,y.name)),lower(''))>0)) >= (SELECT count(*) FROM classes WHERE deleted_at IS NULL) THEN
   RAISE EXCEPTION 'scoped/filtered canaries failed to differ from global default';
 END IF;
 IF (SELECT array_agg("?column?"::text) FROM page_before) IS DISTINCT FROM (SELECT array_agg("?column?"::text) FROM page_after) THEN
   RAISE EXCEPTION 'page ordering/projection changed';
 END IF;
END
$guard$;
SELECT phase, percentile_cont(0.5) WITHIN GROUP (ORDER BY (p->0->>'Execution Time')::numeric) AS median_ms,
 percentile_cont(0.5) WITHIN GROUP (ORDER BY (p->0->'Plan'->>'Shared Hit Blocks')::bigint) AS median_hit_blocks,
 bool_or(p::text LIKE '%classes_directory_created_id_idx%') AS ordered_index
FROM observations GROUP BY phase ORDER BY phase;
SELECT current_setting('server_version'),extversion FROM pg_extension WHERE extname='timescaledb';
