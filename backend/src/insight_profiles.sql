WITH students AS (
 SELECT u.id,u.display_name,u.username,u.student_no,u.avatar_asset_id,m.joined_at
 FROM members m JOIN users u ON u.id=m.user_id
 WHERE m.class_id=$1 AND m.role='student' AND m.status='active' AND ($5::uuid IS NULL OR u.id=$5)
), visible_items AS (
 SELECT i.id,i.revision,c.kind,GREATEST(i.created_at,cc.linked_at,COALESCE(cc.open_at,c.created_at)) AS opened_at
 FROM items i JOIN collections c ON c.id=i.collection_id
 JOIN class_collections cc ON cc.collection_id=c.id
 WHERE cc.class_id=$1 AND NOT i.deleted AND NOT c.deleted AND c.published AND (cc.open_at IS NULL OR cc.open_at<=now())
), eligible AS (
 SELECT id,revision FROM visible_items WHERE kind='course' AND opened_at<=now()-make_interval(days=>$3::int)
), completion AS (
 SELECT p.user_id,count(*) FILTER(WHERE p.completed) AS completed
 FROM progress p JOIN eligible i ON i.id=p.item_id AND i.revision=p.revision
 JOIN students s ON s.id=p.user_id
 WHERE p.class_id=$1 GROUP BY p.user_id
), learning AS (
 SELECT le.user_id,max(le.created_at) AS last_seen,
 COALESCE(sum((le.payload->>'active_seconds')::double precision) FILTER(WHERE le.created_at>=now()-make_interval(days=>$2::int)),0) AS seconds,
 count(DISTINCT le.item_id) FILTER(WHERE le.created_at>=now()-make_interval(days=>$2::int)) AS resources
 FROM learning_events le JOIN visible_items i ON i.id=le.item_id AND i.revision=le.revision
 JOIN students s ON s.id=le.user_id
 WHERE le.class_id=$1 GROUP BY le.user_id
), interactions AS (
 SELECT author_id AS user_id,max(created_at) AS last_seen,
 count(*) FILTER(WHERE created_at>=now()-make_interval(days=>$2::int)) AS comments
 FROM comments c JOIN students s ON s.id=c.author_id WHERE c.class_id=$1 AND NOT c.deleted GROUP BY author_id
), submissions AS (
 SELECT t.user_id,max(t.submitted_at) AS last_seen,
 count(DISTINCT t.assessment_id) FILTER(WHERE t.submitted_at>=now()-make_interval(days=>$2::int)) AS submitted
 FROM attempts t JOIN assessments a ON a.id=t.assessment_id JOIN students s ON s.id=t.user_id
 WHERE a.class_id=$1 AND a.published AND NOT a.deleted AND t.submitted_at IS NOT NULL
 GROUP BY t.user_id
), ranked AS (
 SELECT t.user_id,t.score,t.questions,t.grading,row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY
 CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN assessment_score_fraction(t.score,t.questions) END DESC NULLS LAST,
 t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id DESC) AS rank
 FROM attempts t JOIN assessments a ON a.id=t.assessment_id JOIN students s ON s.id=t.user_id
 WHERE a.class_id=$1 AND a.published AND NOT a.deleted AND t.status<>'working' AND t.submitted_at>=now()-make_interval(days=>$2::int)
 AND ($4::boolean OR a.config->>'release_scores'='true')
), chosen AS (
 SELECT * FROM ranked WHERE rank=1 AND score IS NOT NULL
), scores AS (
 SELECT user_id,count(*) AS graded,sum(score) AS earned,
 sum(assessment_max_points(questions)) AS possible
 FROM chosen GROUP BY user_id
), topic_grades AS (
 SELECT t.user_id,topic.value AS topic,count(*) AS samples,
 sum((t.grading->(q.value->>'id')->>'score')::double precision) AS earned,
 sum((q.value->>'points')::double precision) AS possible
 FROM chosen t CROSS JOIN LATERAL jsonb_array_elements(t.questions) q(value)
 CROSS JOIN LATERAL (SELECT DISTINCT value FROM jsonb_array_elements_text(COALESCE(q.value->'topics','[]'::jsonb))) topic
 WHERE jsonb_typeof(t.grading->(q.value->>'id')->'score')='number'
 GROUP BY t.user_id,topic.value
), topic_summary AS (
 SELECT user_id,jsonb_agg(jsonb_build_object('topic',topic,'samples',samples,'earned',earned,'possible',possible,'rate',CASE WHEN possible>0 THEN 100*earned/possible END) ORDER BY topic) AS topics
 FROM topic_grades GROUP BY user_id
), deadlines AS (
 SELECT a.id,CASE WHEN a.config->>'allow_late'='true' THEN NULLIF(a.config->>'late_until','')::timestamptz ELSE NULLIF(a.config->>'closes_at','')::timestamptz END AS due_at
 FROM assessments a WHERE a.class_id=$1 AND a.published AND NOT a.deleted AND a.mode IN ('homework','lab')
), missed AS (
 SELECT s.id AS user_id,count(d.id) AS missed
 FROM students s JOIN deadlines d ON d.due_at>=GREATEST(s.joined_at,now()-make_interval(days=>$2::int)) AND d.due_at<=now()
 WHERE NOT EXISTS (SELECT 1 FROM attempts t WHERE t.assessment_id=d.id AND t.user_id=s.id AND t.submitted_at IS NOT NULL)
 GROUP BY s.id
), attendance AS (
 SELECT r.user_id,count(*) AS expected,count(*) FILTER(WHERE r.present) AS present
 FROM attendance_records r JOIN attendance_sessions a ON a.id=r.attendance_id
 JOIN students s ON s.id=r.user_id
 WHERE a.class_id=$1 AND a.starts_at>=now()-make_interval(days=>$2::int) AND a.ends_at<=now()
 GROUP BY r.user_id
), totals AS (
 SELECT count(*) AS expected FROM eligible
)
SELECT jsonb_build_object(
 'id',s.id,'name',s.display_name,'username',s.username,'avatar_asset_id',s.avatar_asset_id,'student_no',s.student_no,
 'joined_at',s.joined_at,'observed_days',EXTRACT(EPOCH FROM now()-s.joined_at)/86400.0,
 'expected',totals.expected,'completed',COALESCE(c.completed,0),
 'completion_pct',CASE WHEN totals.expected>0 THEN 100.0*COALESCE(c.completed,0)/totals.expected END,
 'activity_minutes',COALESCE(l.seconds,0)/60.0,'resources',COALESCE(l.resources,0),
 'comments',COALESCE(i.comments,0),'submitted',COALESCE(b.submitted,0),
 'last_activity',GREATEST(l.last_seen,i.last_seen,b.last_seen),
 'inactive_days',EXTRACT(EPOCH FROM now()-GREATEST(s.joined_at,l.last_seen,i.last_seen,b.last_seen))/86400.0,
 'graded',COALESCE(g.graded,0),'grade_pct',CASE WHEN g.possible>0 THEN 100*g.earned/g.possible END,
 'attendance_expected',COALESCE(at.expected,0),'attendance_present',COALESCE(at.present,0),
 'attendance_absent',COALESCE(at.expected,0)-COALESCE(at.present,0),
 'attendance_pct',100.0*at.present/NULLIF(at.expected,0),
 'missed',COALESCE(m.missed,0),'topics',COALESCE(t.topics,'[]'::jsonb))
FROM students s CROSS JOIN totals
LEFT JOIN completion c ON c.user_id=s.id
LEFT JOIN learning l ON l.user_id=s.id
LEFT JOIN interactions i ON i.user_id=s.id
LEFT JOIN submissions b ON b.user_id=s.id
LEFT JOIN scores g ON g.user_id=s.id
LEFT JOIN missed m ON m.user_id=s.id
LEFT JOIN topic_summary t ON t.user_id=s.id
LEFT JOIN attendance at ON at.user_id=s.id
ORDER BY s.display_name,s.id
