WITH class_assessments AS MATERIALIZED (
 SELECT id,mode,config,
   COALESCE(CASE WHEN config->'allow_late'='true'::jsonb THEN (config->>'late_until')::timestamptz END,
     (config->>'closes_at')::timestamptz) AS closes_at
 FROM assessments WHERE class_id=$1 AND published AND NOT deleted
), students AS MATERIALIZED (
 SELECT u.id,u.display_name,u.student_no,u.avatar_asset_id
 FROM members m JOIN users u ON u.id=m.user_id
 WHERE m.class_id=$1 AND m.status='active' AND m.role='student'
), ranked AS (
 SELECT t.id,t.assessment_id,t.user_id,t.status,t.score,t.questions,
   row_number() OVER(PARTITION BY t.assessment_id,t.user_id
     ORDER BY (t.status='working'),
       CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN t.score END DESC NULLS LAST,
       t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id) AS rank
 FROM attempts t JOIN class_assessments a ON a.id=t.assessment_id
 JOIN students u ON u.id=t.user_id
), chosen AS MATERIALIZED (
 SELECT id,assessment_id,user_id,status,score,
   (SELECT sum((q->>'points')::double precision) FROM jsonb_array_elements(questions) q) AS maximum
 FROM ranked WHERE rank=1
), activities AS (
 SELECT u.id AS user_id,
   jsonb_agg(jsonb_build_object('mode',a.mode,
     'percentage',CASE WHEN t.status='graded' AND t.score IS NOT NULL AND t.maximum>0 THEN 100.0*t.score/t.maximum END,
     'absent',t.id IS NULL AND a.closes_at<=now(),
     'open',a.closes_at IS NULL OR a.closes_at>now())) AS items
 FROM students u CROSS JOIN class_assessments a
 LEFT JOIN chosen t ON t.assessment_id=a.id AND t.user_id=u.id
 GROUP BY u.id
)
SELECT jsonb_build_object('id',u.id,'name',u.display_name,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,
 'activities',COALESCE(a.items,'[]'::jsonb))
FROM students u LEFT JOIN activities a ON a.user_id=u.id
ORDER BY u.student_no,u.display_name,u.id
