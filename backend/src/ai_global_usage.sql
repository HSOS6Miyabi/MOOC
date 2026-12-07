WITH requests AS (
 SELECT * FROM ai_model_usage WHERE created_at>=date_trunc('day',now(),'UTC')-make_interval(days=>$1-1)
), summary AS (
 SELECT count(*) AS requests,count(*) FILTER(WHERE status='success') AS succeeded,
 count(*) FILTER(WHERE status='failed' OR status='pending' AND created_at<now()-interval '15 minutes') AS failed,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens,
 COALESCE(sum(input_tokens),0) AS input_tokens,COALESCE(sum(output_tokens),0) AS output_tokens,
 COALESCE(sum(total_tokens),0) AS total_tokens,
 COALESCE(sum(COALESCE(total_tokens,reserved_tokens,0)),0) AS charged_tokens
 FROM requests
), daily AS (
 SELECT (created_at AT TIME ZONE 'UTC')::date AS day,count(*) AS requests,
 COALESCE(sum(total_tokens),0) AS tokens,count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
 FROM requests GROUP BY 1 ORDER BY 1
), features AS (
 SELECT feature,provider_name,model,count(*) AS requests,COALESCE(sum(total_tokens),0) AS tokens,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens FROM requests GROUP BY 1,2,3 ORDER BY requests DESC,feature
), roles AS (
 SELECT platform_role,count(*) AS requests,COALESCE(sum(total_tokens),0) AS tokens,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens FROM requests GROUP BY 1 ORDER BY requests DESC
), users AS (
 SELECT r.user_id,u.display_name,u.username,u.avatar_asset_id,count(*) AS requests,COALESCE(sum(total_tokens),0) AS tokens,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
 FROM requests r LEFT JOIN public.users u ON u.id=r.user_id GROUP BY 1,2,3,4 ORDER BY requests DESC
), classes AS (
 SELECT r.class_id,c.name,count(*) AS requests,COALESCE(sum(total_tokens),0) AS tokens,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
 FROM requests r JOIN public.classes c ON c.id=r.class_id GROUP BY 1,2 ORDER BY requests DESC
), courses AS (
 SELECT c.id,c.name,count(*) AS requests,COALESCE(sum(total_tokens),0) AS tokens,
 count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
 FROM requests r CROSS JOIN LATERAL unnest(r.course_ids) cid JOIN collections c ON c.id=cid GROUP BY 1,2 ORDER BY requests DESC
)
SELECT jsonb_build_object('timezone','UTC','days',$1,'summary',(SELECT to_jsonb(s) FROM summary s),
 'daily',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY day) FROM daily d),'[]'::jsonb),
 'features',COALESCE((SELECT jsonb_agg(to_jsonb(f) ORDER BY requests DESC,feature,provider_name,model) FROM features f),'[]'::jsonb),
 'roles',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY requests DESC,platform_role) FROM roles r),'[]'::jsonb),
 'users',COALESCE((SELECT jsonb_agg(to_jsonb(u) ORDER BY requests DESC,user_id) FROM users u),'[]'::jsonb),
 'classes',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY requests DESC,class_id) FROM classes c),'[]'::jsonb),
 'courses',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY requests DESC,id) FROM courses c),'[]'::jsonb))
