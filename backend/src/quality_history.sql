SELECT
    COALESCE((
        SELECT jsonb_agg(to_jsonb(r) ORDER BY r.created_at DESC,r.id DESC)
        FROM quality_reports r
        WHERE r.attempt_id=$1 AND ($2::text IS NULL OR r.question_id=$2)
    ),'[]'::jsonb),
    COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id',j.id,'status',j.status,'error',j.error,'progress',j.progress,
            'question_id',j.question_id
        ) ORDER BY j.priority,j.created_at DESC,j.id DESC)
        FROM (
            SELECT id,status,error,progress,payload->'question_id' AS question_id,created_at,
                   CASE WHEN $2::text IS NOT NULL AND status IN ('queued','running')
                        THEN 0 ELSE 1 END AS priority
            FROM jobs
            WHERE kind='quality' AND payload->>'attempt_id'=$1::uuid::text
              AND ($2::text IS NULL OR payload->>'question_id'=$2)
            ORDER BY priority,created_at DESC,id DESC
            LIMIT 50
        ) j
    ),'[]'::jsonb)
