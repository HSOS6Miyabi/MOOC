WITH teachers AS (
 SELECT user_id FROM members WHERE class_id=$1 AND role='teacher' AND status='active'
 UNION SELECT owner_id FROM classes WHERE id=$1
), course_counts AS (
 SELECT c.owner_id,count(*) AS courses FROM collections c JOIN class_collections cc ON cc.collection_id=c.id
 WHERE cc.class_id=$1 AND NOT c.deleted GROUP BY c.owner_id
), discussion_counts AS (
 SELECT author_id,count(*) AS comments FROM comments WHERE class_id=$1 AND NOT deleted
 AND created_at>=now()-make_interval(days=>$2::int) GROUP BY author_id
), grading_counts AS (
 SELECT actor_id,count(*) AS grading_actions FROM audit_log WHERE class_id=$1 AND action='manual_grade'
 AND created_at>=now()-make_interval(days=>$2::int) GROUP BY actor_id
), intervention_counts AS (
 SELECT i.actor_id,count(*) AS interventions,count(DISTINCT a.student_id) AS supported_students,
 count(*) FILTER(WHERE i.action='resolve') AS resolved
 FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id
 WHERE a.class_id=$1 AND i.action IN ('start','record','resolve','dismiss')
 AND i.created_at>=now()-make_interval(days=>$2::int) GROUP BY i.actor_id
)
SELECT jsonb_build_object('id',u.id,'name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'courses',COALESCE(c.courses,0),'attendance_sessions',(SELECT count(*) FROM attendance_sessions a WHERE a.class_id=$1 AND a.created_by=u.id AND a.ends_at>=now()-make_interval(days=>$2::int) AND a.ends_at<=now()),
 'comments',COALESCE(d.comments,0),'grading_actions',COALESCE(g.grading_actions,0),
 'interventions',COALESCE(i.interventions,0),'supported_students',COALESCE(i.supported_students,0),'resolved',COALESCE(i.resolved,0))
FROM teachers t JOIN users u ON u.id=t.user_id LEFT JOIN course_counts c ON c.owner_id=t.user_id
LEFT JOIN discussion_counts d ON d.author_id=t.user_id LEFT JOIN grading_counts g ON g.actor_id=t.user_id
LEFT JOIN intervention_counts i ON i.actor_id=t.user_id ORDER BY u.display_name,u.id
