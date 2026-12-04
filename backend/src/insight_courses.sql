WITH students AS (
 SELECT user_id FROM members WHERE class_id=$1 AND role='student' AND status='active'
), visible AS (
 SELECT i.id,i.revision,i.collection_id FROM items i JOIN collections c ON c.id=i.collection_id
 JOIN class_collections cc ON cc.collection_id=c.id
 WHERE cc.class_id=$1 AND c.published AND NOT c.deleted AND NOT i.deleted AND (cc.open_at IS NULL OR cc.open_at<=now())
), course_items AS (
 SELECT collection_id,count(*) AS items FROM visible GROUP BY collection_id
), completed AS (
 SELECT v.collection_id,count(*) FILTER (WHERE p.completed) AS finished,count(DISTINCT p.user_id) AS learners
 FROM visible v JOIN progress p ON p.item_id=v.id AND p.revision=v.revision AND p.class_id=$1
 JOIN students s ON s.user_id=p.user_id GROUP BY v.collection_id
), learning AS (
 SELECT v.collection_id,COALESCE(sum((e.payload->>'active_seconds')::double precision),0)/60.0 AS minutes
 FROM visible v JOIN learning_events e ON e.item_id=v.id AND e.revision=v.revision AND e.class_id=$1
 JOIN students s ON s.user_id=e.user_id
 WHERE e.created_at>=now()-make_interval(days=>$2::int) GROUP BY v.collection_id
)
SELECT jsonb_build_object('id',c.id,'name',c.name,'kind',c.kind,'items',ci.items,'students',(SELECT count(*) FROM students),
 'learners',COALESCE(p.learners,0),'completed',COALESCE(p.finished,0),'activity_minutes',COALESCE(l.minutes,0),
 'completion_pct',CASE WHEN ci.items*(SELECT count(*) FROM students)>0 THEN 100.0*COALESCE(p.finished,0)/(ci.items*(SELECT count(*) FROM students)) END)
FROM course_items ci JOIN collections c ON c.id=ci.collection_id LEFT JOIN completed p ON p.collection_id=c.id LEFT JOIN learning l ON l.collection_id=c.id
ORDER BY c.name,c.id
