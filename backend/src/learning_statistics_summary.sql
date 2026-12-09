WITH students AS (
    SELECT u.id,u.display_name AS name,u.username,u.student_no,u.avatar_asset_id
    FROM members m JOIN users u ON u.id=m.user_id
    WHERE m.class_id=$1 AND m.role='student' AND m.status='active' AND ($2 OR u.id=$3)
), courses AS (
    SELECT i.id,i.revision,i.title,i.kind,i.chapter,c.id AS collection_id,c.name AS collection_name,
           cc.position AS collection_position,i.position
    FROM items i JOIN collections c ON c.id=i.collection_id
    JOIN class_collections cc ON cc.collection_id=c.id
    WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published
        AND (cc.open_at IS NULL OR cc.open_at<=now())
), selected_students AS (
    SELECT * FROM students
    WHERE ($6::uuid IS NULL OR id=$6)
        AND strpos(lower(name||' '||student_no),lower($8::text))>0
), selected_courses AS (
    SELECT * FROM courses
    WHERE ($4::uuid IS NULL OR collection_id=$4) AND ($5::uuid IS NULL OR id=$5)
        AND ($7::text IS NULL OR chapter=$7)
), completion AS (
    SELECT p.user_id,p.item_id,count(*) AS started,count(*) FILTER(WHERE p.completed) AS completed
    FROM progress p JOIN selected_students s ON s.id=p.user_id
    JOIN selected_courses c ON c.id=p.item_id AND c.revision=p.revision
    WHERE p.class_id=$1
    GROUP BY GROUPING SETS ((p.user_id),(p.item_id))
), activity AS (
    SELECT le.user_id,le.item_id,(le.created_at AT TIME ZONE COALESCE($11,current_setting('TimeZone')))::date AS day,
        sum(COALESCE((le.payload->>'active_seconds')::double precision,0)) AS seconds,
        max(le.created_at) AS last_active,
        sum(COALESCE((le.payload->>'active_seconds')::double precision,0))
            FILTER (WHERE $9::timestamptz IS NOT NULL OR $10::timestamptz IS NOT NULL OR le.created_at>=now()-interval '30 days') AS daily_seconds,
        count(DISTINCT le.user_id)
            FILTER (WHERE $9::timestamptz IS NOT NULL OR $10::timestamptz IS NOT NULL OR le.created_at>=now()-interval '30 days') AS daily_students
    FROM learning_events le JOIN selected_students s ON s.id=le.user_id
    JOIN selected_courses c ON c.id=le.item_id
    WHERE le.class_id=$1 AND ($9::timestamptz IS NULL OR le.created_at>=$9)
        AND ($10::timestamptz IS NULL OR le.created_at<=$10)
    GROUP BY GROUPING SETS ((le.user_id),(le.item_id),((le.created_at AT TIME ZONE COALESCE($11,current_setting('TimeZone')))::date))
), student_rows AS (
    SELECT s.id,s.name,s.username,s.student_no,s.avatar_asset_id,COALESCE(c.started,0) AS started,
           COALESCE(c.completed,0) AS completed,COALESCE(a.seconds,0) AS active_seconds,a.last_active
    FROM selected_students s
    LEFT JOIN completion c ON c.user_id=s.id
    LEFT JOIN activity a ON a.user_id=s.id
), course_rows AS (
    SELECT c.id,c.title,c.kind,c.chapter,c.collection_id,c.collection_name,c.collection_position,c.position,
           COALESCE(p.started,0) AS started,COALESCE(p.completed,0) AS completed,
           COALESCE(a.seconds,0) AS active_seconds
    FROM selected_courses c
    LEFT JOIN completion p ON p.item_id=c.id
    LEFT JOIN activity a ON a.item_id=c.id
)
SELECT jsonb_build_object(
    'summary',true,'can_manage',$2,
    'total_courses',(SELECT count(*) FROM selected_courses),
    'students',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name,s.id) FROM student_rows s),'[]'::jsonb),
    'courses',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.collection_position,c.position,c.title,c.id) FROM course_rows c),'[]'::jsonb),
    'student_choices',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name,s.id) FROM students s),'[]'::jsonb),
    'course_choices',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',c.id,'title',c.title,'chapter',c.chapter,'collection_id',c.collection_id,'collection_name',c.collection_name) ORDER BY c.collection_position,c.position,c.title,c.id) FROM courses c),'[]'::jsonb),
    'daily',COALESCE((SELECT jsonb_agg(jsonb_build_object('date',day,'active_seconds',daily_seconds,'students',daily_students) ORDER BY day) FROM activity WHERE day IS NOT NULL AND daily_students>0),'[]'::jsonb)
)
