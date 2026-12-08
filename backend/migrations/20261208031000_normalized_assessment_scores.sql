CREATE FUNCTION assessment_max_points(snapshot jsonb) RETURNS double precision
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT COALESCE(sum(CASE WHEN jsonb_typeof(q->'points')='number'
        THEN (q->>'points')::double precision ELSE 1.0 END),0)
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(snapshot)='array'
        THEN snapshot ELSE '[]'::jsonb END) q
$$;

CREATE FUNCTION assessment_score_fraction(score double precision, snapshot jsonb) RETURNS double precision
LANGUAGE sql IMMUTABLE PARALLEL SAFE AS $$
    SELECT score / NULLIF(assessment_max_points(snapshot),0)
$$;

CREATE FUNCTION class_gradebook(class_uuid uuid, search_text text, row_offset bigint, row_limit bigint)
RETURNS jsonb LANGUAGE sql STABLE AS $$
WITH activities AS (
    SELECT id,title,mode,config,created_at,
        assessment_max_points(questions) AS max_score
    FROM assessments WHERE class_id=class_uuid AND NOT deleted AND published
), matching_students AS MATERIALIZED (
    SELECT u.id,u.username,u.display_name,u.student_no,u.avatar_asset_id
    FROM members m JOIN users u ON u.id=m.user_id
    WHERE m.class_id=class_uuid AND m.role='student' AND m.status='active'
      AND strpos(lower(concat_ws(' ',u.display_name,u.username,u.student_no)),lower(search_text))>0
), students AS MATERIALIZED (
    SELECT * FROM matching_students ORDER BY student_no,display_name,id LIMIT row_limit OFFSET row_offset
), ranked AS (
    SELECT t.assessment_id,t.user_id,t.id,t.score,t.status,
        assessment_max_points(t.questions) AS max_score,
        row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY
            CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN assessment_score_fraction(t.score,t.questions) END DESC NULLS LAST,
            t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id DESC) AS rank
    FROM attempts t JOIN activities a ON a.id=t.assessment_id JOIN students s ON s.id=t.user_id
    WHERE t.status IN ('submitted','graded')
), scores AS (
    SELECT r.user_id,jsonb_object_agg(r.assessment_id,jsonb_build_object('score',r.score,'max_score',r.max_score,'status',r.status,'attempt_id',r.id,
        'evaluation_score',CASE WHEN ep.state='published' THEN p.result->'final_score' END)) AS grades,
        sum(r.score) FILTER(WHERE r.status='graded') AS total_score,
        sum(r.max_score) FILTER(WHERE r.status='graded') AS graded_max_score,
        count(*) FILTER(WHERE r.status='graded') AS graded_count
    FROM ranked r LEFT JOIN evaluation_policies ep ON ep.assessment_id=r.assessment_id
    LEFT JOIN evaluation_participants p ON p.assessment_id=r.assessment_id AND p.user_id=r.user_id
    WHERE r.rank=1 GROUP BY r.user_id
), learning_items AS (
    SELECT i.id,i.revision FROM items i JOIN collections c ON c.id=i.collection_id
    JOIN class_collections cc ON cc.collection_id=c.id
    WHERE cc.class_id=class_uuid AND c.kind='course' AND c.published AND NOT c.deleted AND NOT i.deleted
        AND (cc.open_at IS NULL OR cc.open_at<=now())
), learning AS (
    SELECT p.user_id,count(*) FILTER(WHERE p.completed) AS completed
    FROM progress p JOIN learning_items i ON i.id=p.item_id AND i.revision=p.revision
    JOIN students s ON s.id=p.user_id
    WHERE p.class_id=class_uuid GROUP BY p.user_id
)
SELECT jsonb_build_object(
    'activities',COALESCE((SELECT jsonb_agg(to_jsonb(a)-'config'-'created_at' ORDER BY a.created_at,a.id) FROM activities a),'[]'),
    'learning_total',(SELECT count(*) FROM learning_items),
    'total',(SELECT count(*) FROM matching_students),
    'students',COALESCE((SELECT jsonb_agg(to_jsonb(s)||jsonb_build_object(
        'grades',COALESCE(g.grades,'{}'),'total_score',g.total_score,'graded_max_score',g.graded_max_score,
        'graded_count',COALESCE(g.graded_count,0),'learning_completed',COALESCE(l.completed,0)
    ) ORDER BY s.student_no,s.display_name,s.id) FROM students s LEFT JOIN scores g ON g.user_id=s.id LEFT JOIN learning l ON l.user_id=s.id),'[]')
)
$$;

CREATE OR REPLACE FUNCTION class_gradebook(class_uuid uuid) RETURNS jsonb LANGUAGE sql STABLE AS $$
    SELECT class_gradebook(class_uuid,'',0,NULL)
$$;
