SELECT jsonb_build_object(
 'id',u.id,'name',u.display_name,'student_no',u.student_no,
 'activities',COALESCE((
   SELECT jsonb_agg(jsonb_build_object('mode',a.mode,
     'percentage',CASE WHEN t.status='graded' AND t.score IS NOT NULL AND t.maximum>0 THEN 100.0*t.score/t.maximum END,
     'absent',t.id IS NULL AND COALESCE(CASE WHEN a.config->'allow_late'='true'::jsonb THEN (a.config->>'late_until')::timestamptz END,(a.config->>'closes_at')::timestamptz)<=now()))
   FROM assessments a
   LEFT JOIN LATERAL (
     SELECT t.id,t.status,t.score,(SELECT sum((q->>'points')::double precision) FROM jsonb_array_elements(t.questions) q) AS maximum
     FROM attempts t
     WHERE t.assessment_id=a.id AND t.user_id=u.id
     ORDER BY (t.status='working'),CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN t.score END DESC NULLS LAST,
       t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id
     LIMIT 1
   ) t ON true
   WHERE a.class_id=$1 AND a.published AND NOT a.deleted
     AND (a.config->>'opens_at' IS NULL OR (a.config->>'opens_at')::timestamptz<=now())
 ),'[]'::jsonb)
) FROM members m JOIN users u ON u.id=m.user_id
WHERE m.class_id=$1 AND m.status='active' AND m.role='student'
ORDER BY u.student_no,u.display_name,u.id
