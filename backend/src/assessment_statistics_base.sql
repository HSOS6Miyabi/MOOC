WITH students AS (
    SELECT u.id,u.display_name AS name,u.username,u.student_no,u.avatar_asset_id
    FROM members m JOIN users u ON u.id=m.user_id
    WHERE m.class_id=$1 AND m.status='active' AND m.role='student'
), activities AS (
    SELECT id,title,mode,config,created_at
    FROM assessments WHERE class_id=$1 AND published AND NOT deleted
), selected_students AS (
    SELECT * FROM students WHERE ($3::uuid IS NULL OR id=$3)
        AND strpos(lower(name||' '||student_no),lower($6::text))>0
), selected_activities AS (
    SELECT * FROM activities WHERE ($2::uuid IS NULL OR id=$2)
), ranked AS (
    SELECT t.id,t.assessment_id,t.user_id AS student_id,s.name,s.username,s.student_no,s.avatar_asset_id,
        a.title,a.mode,t.status,t.score,t.started_at,t.submitted_at,t.questions,t.grading,
        CASE WHEN a.config->>'closes_at' IS NULL THEN false ELSE t.submitted_at>(a.config->>'closes_at')::timestamptz END AS late,
        row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY
            CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN t.score END DESC NULLS LAST,
            t.submitted_at DESC,t.started_at DESC,t.id DESC) AS rank
    FROM attempts t JOIN selected_activities a ON a.id=t.assessment_id
    JOIN selected_students s ON s.id=t.user_id
    WHERE t.status<>'working' AND t.submitted_at IS NOT NULL
        AND ($4::timestamptz IS NULL OR t.submitted_at>=$4)
        AND ($5::timestamptz IS NULL OR t.submitted_at<=$5)
), chosen AS (
    SELECT * FROM ranked WHERE NOT $7::boolean OR rank=1
), attempt_rows AS (
    SELECT t.id,t.assessment_id,t.title,t.mode,t.student_id,t.name,t.username,t.student_no,t.avatar_asset_id,t.status,t.late,t.score,
        q.max_score,t.rank=1 AS selected,t.started_at,t.submitted_at,
        EXTRACT(EPOCH FROM t.submitted_at-t.started_at)::double precision AS duration_seconds,
        CASE WHEN q.max_score>0 THEN t.score/q.max_score*100 END AS percent
    FROM chosen t
    CROSS JOIN LATERAL (
        SELECT COALESCE(sum((q->>'points')::double precision),0) AS max_score
        FROM jsonb_array_elements(t.questions) q
    ) q
)
