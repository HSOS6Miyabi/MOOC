WITH enabled_rosters AS MATERIALIZED (
 SELECT s.id,s.assessment_id,s.ends_at FROM secure_exams s
 JOIN assessments a ON a.id=s.assessment_id
 WHERE a.class_id=$1 AND a.published AND NOT a.deleted AND a.mode='exam' AND s.enabled
), roster_windows AS (
 SELECT assessment_id,max(ends_at) AS ends_at FROM enabled_rosters GROUP BY assessment_id
), roster_students AS (
 SELECT DISTINCT r.assessment_id,p.user_id FROM enabled_rosters r
 JOIN secure_exam_participants p ON p.policy_id=r.id
), class_assessments AS MATERIALIZED (
 SELECT a.id,a.mode,a.config,
   LEAST(COALESCE(CASE WHEN a.config->'allow_late'='true'::jsonb THEN (a.config->>'late_until')::timestamptz END,
     (a.config->>'closes_at')::timestamptz),r.ends_at) AS closes_at,
   r.assessment_id IS NOT NULL AS roster_restricted
 FROM assessments a LEFT JOIN roster_windows r ON r.assessment_id=a.id
 WHERE a.class_id=$1 AND a.published AND NOT a.deleted
), matching_students AS MATERIALIZED (
 SELECT u.id,u.display_name,u.username,u.student_no,u.avatar_asset_id
 FROM members m JOIN users u ON u.id=m.user_id
 WHERE m.class_id=$1 AND m.status='active' AND m.role='student'
   AND strpos(lower(concat_ws(' ',u.display_name,u.username,u.student_no)),lower($2))>0
), students AS MATERIALIZED (
 SELECT * FROM matching_students ORDER BY student_no,display_name,id LIMIT $4 OFFSET $3
), ranked AS (
 SELECT t.id,t.assessment_id,t.user_id,t.status,
   CASE WHEN t.status='graded' THEN 100*assessment_score_fraction(t.score,t.questions) END AS percentage,
   bool_or(t.status IN ('working','submitted')) OVER(PARTITION BY t.assessment_id,t.user_id) AS awaiting_grade,
   row_number() OVER(PARTITION BY t.assessment_id,t.user_id
     ORDER BY (t.status='working'),
       CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN assessment_score_fraction(t.score,t.questions) END DESC NULLS LAST,
       t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id DESC) AS rank
 FROM attempts t JOIN class_assessments a ON a.id=t.assessment_id
 JOIN students u ON u.id=t.user_id
), chosen AS MATERIALIZED (
 SELECT * FROM ranked WHERE rank=1
), categories AS (
 SELECT u.id AS user_id,a.mode,
   COALESCE(sum(t.percentage),0) AS total,
   count(t.percentage) AS graded,
   count(*) FILTER(WHERE t.id IS NULL AND a.closes_at<=now()) AS absent,
   count(*) FILTER(WHERE t.percentage IS NULL AND NOT (t.id IS NULL AND COALESCE(a.closes_at<=now(),false))) AS pending,
   bool_or(a.closes_at IS NULL OR a.closes_at>now() OR COALESCE(t.awaiting_grade,false)) AS provisional
 FROM students u CROSS JOIN class_assessments a
 LEFT JOIN chosen t ON t.assessment_id=a.id AND t.user_id=u.id
 LEFT JOIN roster_students r ON r.assessment_id=a.id AND r.user_id=u.id
 WHERE NOT a.roster_restricted OR r.user_id IS NOT NULL OR t.id IS NOT NULL
 GROUP BY u.id,a.mode
), attendance AS (
 SELECT r.user_id,count(*) AS expected,count(*) FILTER(WHERE r.present) AS present
 FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id
 JOIN students u ON u.id=r.user_id
 WHERE a.class_id=$1 AND a.ends_at<=now() GROUP BY r.user_id
), summaries AS (
 SELECT user_id,jsonb_agg(jsonb_build_object('mode',mode,'total',total,'graded',graded,
    'absent',absent,'pending',pending,'provisional',provisional)) AS items
 FROM categories GROUP BY user_id
)
SELECT jsonb_build_object(
 'total',(SELECT count(*) FROM matching_students),
 'items',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',u.id,'name',u.display_name,
  'username',u.username,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,
  'attendance_expected',COALESCE(at.expected,0),'attendance_present',COALESCE(at.present,0),
  'attendance_absent',COALESCE(at.expected,0)-COALESCE(at.present,0),
  'attendance_pct',100.0*at.present/NULLIF(at.expected,0),
  'activities',COALESCE(s.items,'[]'::jsonb)) ORDER BY u.student_no,u.display_name,u.id)
  FROM students u LEFT JOIN summaries s ON s.user_id=u.id LEFT JOIN attendance at ON at.user_id=u.id),'[]'::jsonb))
