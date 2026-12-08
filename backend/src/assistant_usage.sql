WITH bounds AS (
 SELECT (now() AT TIME ZONE 'UTC')::date-($2::int-1) AS start_day, (now() AT TIME ZONE 'UTC')::date AS end_day
), requests AS (
 SELECT c.id AS conversation_id,c.user_id,c.item_id,c.assessment_id,m.context_count,
        (m.created_at AT TIME ZONE 'UTC')::date AS day,
        CASE WHEN m.response_status='pending' AND m.created_at<now()-interval '5 minutes' THEN 'failed'
        ELSE COALESCE(m.response_status,'failed') END AS outcome
 FROM ai_conversations c JOIN ai_messages m ON m.conversation_id=c.id
 WHERE c.class_id=$1 AND m.role='user' AND m.created_at >= ((SELECT start_day FROM bounds)::timestamp AT TIME ZONE 'UTC')
), daily AS (
 SELECT b.start_day+i AS day FROM bounds b CROSS JOIN generate_series(0,$2::int-1) AS i
), users AS (
 SELECT r.user_id,u.display_name,u.username,u.avatar_asset_id,count(*) AS questions,count(DISTINCT r.conversation_id) AS conversations,
 count(*) FILTER(WHERE r.outcome='answered') AS answered
 FROM requests r JOIN public.users u ON u.id=r.user_id GROUP BY r.user_id,u.display_name,u.username,u.avatar_asset_id
)
SELECT jsonb_build_object(
 'days',$2::int,'timezone','UTC',
 'questions',(SELECT count(*) FROM requests),
 'users',(SELECT count(DISTINCT user_id) FROM requests),
 'conversations',(SELECT count(DISTINCT conversation_id) FROM requests),
 'answered',(SELECT count(*) FROM requests WHERE outcome='answered'),
 'refused',(SELECT count(*) FROM requests WHERE outcome='refused'),
 'failed',(SELECT count(*) FROM requests WHERE outcome='failed'),
 'pending',(SELECT count(*) FROM requests WHERE outcome='pending'),
 'with_context',(SELECT count(*) FROM requests WHERE context_count>0 OR item_id IS NOT NULL OR assessment_id IS NOT NULL),
 'daily',COALESCE((SELECT jsonb_agg(jsonb_build_object('date',d.day,'questions',(SELECT count(*) FROM requests r WHERE r.day=d.day),'users',(SELECT count(DISTINCT r.user_id) FROM requests r WHERE r.day=d.day)) ORDER BY d.day) FROM daily d),'[]'::jsonb),
 'contexts',jsonb_build_object('course',(SELECT count(*) FROM requests WHERE item_id IS NOT NULL AND assessment_id IS NULL),'assessment',(SELECT count(*) FROM requests WHERE assessment_id IS NOT NULL),'class',(SELECT count(*) FROM requests WHERE item_id IS NULL AND assessment_id IS NULL)),
 'members',COALESCE((SELECT jsonb_agg(to_jsonb(u) ORDER BY questions DESC,user_id) FROM users u),'[]'::jsonb)
)
