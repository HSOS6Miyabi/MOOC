, detailed_attempts AS (
    SELECT r.id,r.assessment_id,r.title,r.mode,r.student_id,r.name,r.username,r.avatar_asset_id,r.student_no,
        r.status,r.late,r.score,assessment_max_points(r.questions) AS max_score,r.rank=1 AS selected,
        r.started_at,r.submitted_at,EXTRACT(EPOCH FROM r.submitted_at-r.started_at) AS duration_seconds,r.grading,
        (SELECT jsonb_agg(jsonb_build_object('id',q->'id','type',q->'type',
            'topics',q->'topics','points',q->'points','prompt',q->'prompt') ORDER BY position)
         FROM jsonb_array_elements(r.questions) WITH ORDINALITY AS questions(q,position)) AS questions
    FROM ranked r
)
SELECT jsonb_build_object(
    'assessments',COALESCE((SELECT jsonb_agg(to_jsonb(a)-'created_at' ORDER BY a.created_at,a.id)
        FROM assessment_roster a),'[]'::jsonb),
    'events',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.kind) FROM events e),'[]'::jsonb),
    'attempts',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY d.submitted_at DESC,d.id DESC)
        FROM detailed_attempts d),'[]'::jsonb)
)
