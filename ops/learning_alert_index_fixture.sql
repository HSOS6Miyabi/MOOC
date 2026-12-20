\set ON_ERROR_STOP on
CREATE EXTENSION timescaledb;
CREATE TABLE users(id uuid PRIMARY KEY);
CREATE TABLE classes(id uuid PRIMARY KEY);
CREATE TABLE learning_alerts (
 id uuid PRIMARY KEY,
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('inactivity','completion','activity','grade','missed','topic')),
 severity text NOT NULL CHECK(severity IN ('moderate','high')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved','dismissed')),
 reason jsonb NOT NULL,
 initial_profile jsonb NOT NULL,
 latest_profile jsonb NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz NOT NULL,
 responded_at timestamptz,
 cleared_at timestamptz,
 acknowledged_at timestamptz,
 closed_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX learning_alert_active_condition ON learning_alerts(class_id,student_id,kind) WHERE cleared_at IS NULL;
CREATE INDEX learning_alert_class ON learning_alerts(class_id,status,opened_at DESC);
CREATE TABLE learning_interventions (
 id uuid PRIMARY KEY,
 alert_id uuid NOT NULL REFERENCES learning_alerts(id) ON DELETE CASCADE,
 actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
 action text NOT NULL CHECK(action IN ('opened','recovered','start','record','resolve','dismiss','acknowledge')),
 note text NOT NULL DEFAULT '',
 student_message text NOT NULL DEFAULT '',
 profile jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_intervention_history ON learning_interventions(alert_id,created_at);
CREATE INDEX learning_interventions_student_message_idx
    ON learning_interventions(alert_id,created_at DESC,id DESC) WHERE student_message<>'';
INSERT INTO users SELECT md5('user:'||i)::uuid FROM generate_series(1,5000) i;
INSERT INTO classes SELECT md5('class:'||i)::uuid FROM generate_series(1,5) i;
INSERT INTO learning_alerts(id,class_id,student_id,kind,severity,status,reason,initial_profile,latest_profile,opened_at,due_at,cleared_at)
SELECT md5(c||':'||u||':'||n)::uuid, md5('class:'||c)::uuid,md5('user:'||u)::uuid,'inactivity','moderate','resolved','{}','{}','{}',
       timestamptz '2026-01-01' + n*interval '1 day', '2026-12-01','2026-12-01'
FROM generate_series(1,5) c CROSS JOIN generate_series(1,5000) u CROSS JOIN generate_series(1,10) n;
INSERT INTO learning_interventions(id,alert_id,action,student_message,created_at) VALUES
 ('00000000-0000-0000-0000-000000000001',md5('1:1:1')::uuid,'record','old public','2026-01-20'),
 ('00000000-0000-0000-0000-000000000002',md5('1:1:1')::uuid,'record','latest public','2026-01-21'),
 ('00000000-0000-0000-0000-000000000003',md5('1:1:1')::uuid,'record','','2026-01-22'),
 ('00000000-0000-0000-0000-000000000004',md5('1:2:1')::uuid,'record','wrong student','2026-01-23'),
 ('00000000-0000-0000-0000-000000000005',md5('2:1:1')::uuid,'record','wrong class','2026-01-24'),
 ('00000000-0000-0000-0000-000000000006',md5('1:1:2')::uuid,'record','own newer alert','2026-01-25'),
 ('00000000-0000-0000-0000-000000000007',md5('1:1:3')::uuid,'record','','2026-01-26');
ANALYZE learning_alerts;
ANALYZE learning_interventions;
CREATE TEMP TABLE observations(phase text,p jsonb);
CREATE TEMP TABLE current_phase(phase text);
INSERT INTO current_phase VALUES ('before');
CREATE TEMP TABLE reference AS SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'opened_at',a.opened_at,'message',i.student_message) FROM learning_alerts a JOIN LATERAL (SELECT student_message FROM learning_interventions WHERE alert_id=a.id AND student_message<>'' ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE a.class_id=md5('class:1')::uuid AND a.student_id=md5('user:1')::uuid ORDER BY a.opened_at DESC;
DO $measure$
DECLARE p jsonb; i integer;
BEGIN
 FOR i IN 1..11 LOOP
   EXECUTE $query$EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'opened_at',a.opened_at,'message',i.student_message) FROM learning_alerts a JOIN LATERAL (SELECT student_message FROM learning_interventions WHERE alert_id=a.id AND student_message<>'' ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE a.class_id=md5('class:1')::uuid AND a.student_id=md5('user:1')::uuid ORDER BY a.opened_at DESC$query$ INTO p;
   IF i>=2 THEN INSERT INTO observations(phase,p) VALUES ((SELECT phase FROM current_phase),p); END IF;
 END LOOP;
END $measure$;
\ir ../backend/migrations/20261220204601_learning_alerts_student_history.sql
ANALYZE learning_alerts;
UPDATE current_phase SET phase='after';
CREATE TEMP TABLE indexed AS SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'opened_at',a.opened_at,'message',i.student_message) FROM learning_alerts a JOIN LATERAL (SELECT student_message FROM learning_interventions WHERE alert_id=a.id AND student_message<>'' ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE a.class_id=md5('class:1')::uuid AND a.student_id=md5('user:1')::uuid ORDER BY a.opened_at DESC;
DO $measure$
DECLARE p jsonb; i integer;
BEGIN
 FOR i IN 1..11 LOOP
   EXECUTE $query$EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) SELECT jsonb_build_object('id',a.id,'status',a.status,'acknowledged_at',a.acknowledged_at,'opened_at',a.opened_at,'message',i.student_message) FROM learning_alerts a JOIN LATERAL (SELECT student_message FROM learning_interventions WHERE alert_id=a.id AND student_message<>'' ORDER BY created_at DESC,id DESC LIMIT 1) i ON true WHERE a.class_id=md5('class:1')::uuid AND a.student_id=md5('user:1')::uuid ORDER BY a.opened_at DESC$query$ INTO p;
   IF i>=2 THEN INSERT INTO observations(phase,p) VALUES ((SELECT phase FROM current_phase),p); END IF;
 END LOOP;
END $measure$;
DO $test$
BEGIN
 IF (SELECT array_agg(jsonb_build_object->>'message') FROM indexed)
    IS DISTINCT FROM ARRAY['own newer alert','latest public']::text[] THEN
   RAISE EXCEPTION 'wrong student, private, duplicate or out-of-order response';
 END IF;
 IF EXISTS ((SELECT * FROM indexed EXCEPT ALL SELECT * FROM reference)
       UNION ALL (SELECT * FROM reference EXCEPT ALL SELECT * FROM indexed)) THEN
   RAISE EXCEPTION 'student list response changed';
 END IF;
 IF (SELECT count(*) FROM pg_indexes WHERE schemaname='public' AND tablename='learning_alerts')<>4 THEN
   RAISE EXCEPTION 'expected exactly one new learning alert index';
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_index WHERE indexrelid='learning_alerts_student_history_idx'::regclass
                 AND indisvalid AND indisready AND NOT indisunique) THEN
   RAISE EXCEPTION 'expected valid nonunique index';
 END IF;
 IF EXISTS (SELECT 1 FROM observations WHERE phase='after' AND p::text NOT LIKE '%learning_alerts_student_history_idx%') THEN
   RAISE EXCEPTION 'new index was not used';
 END IF;
END $test$;
SELECT phase, percentile_cont(0.5) WITHIN GROUP (ORDER BY (p->0->>'Execution Time')::numeric) AS median_ms,
   percentile_cont(0.5) WITHIN GROUP (ORDER BY (p->0->'Plan'->>'Shared Hit Blocks')::bigint) AS median_hit_blocks
FROM observations GROUP BY phase ORDER BY phase;
SELECT current_setting('server_version'),extversion FROM pg_extension WHERE extname='timescaledb';
