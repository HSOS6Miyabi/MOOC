, participation AS (
    SELECT assessment_id,count(DISTINCT student_id) AS submitted,
        avg(percent) AS average,
        100.0*count(*) FILTER(WHERE percent>=60)/NULLIF(count(percent),0) AS pass_rate
    FROM attempt_rows GROUP BY assessment_id
), enabled_rosters AS (
    SELECT s.id,s.assessment_id FROM secure_exams s
    JOIN selected_activities a ON a.id=s.assessment_id
    WHERE s.enabled AND a.mode='exam'
), restricted_activities AS (
    SELECT DISTINCT assessment_id FROM enabled_rosters
), roster_eligible AS (
    SELECT r.assessment_id,p.user_id
    FROM enabled_rosters r JOIN secure_exam_participants p ON p.policy_id=r.id
    JOIN selected_students s ON s.id=p.user_id
    UNION
    SELECT t.assessment_id,t.user_id
    FROM attempts t JOIN restricted_activities r ON r.assessment_id=t.assessment_id
    JOIN selected_students s ON s.id=t.user_id
), roster_counts AS (
    SELECT assessment_id,count(*) AS expected FROM roster_eligible GROUP BY assessment_id
), assessment_rows AS (
    SELECT a.id,a.title,a.mode,a.created_at,
        CASE WHEN r.assessment_id IS NULL THEN (SELECT count(*) FROM selected_students)
            ELSE COALESCE(c.expected,0) END AS expected_students,
        COALESCE(p.submitted,0) AS submitted,p.average,p.pass_rate
    FROM selected_activities a
    LEFT JOIN participation p ON p.assessment_id=a.id
    LEFT JOIN restricted_activities r ON r.assessment_id=a.id
    LEFT JOIN roster_counts c ON c.assessment_id=a.id
), score_summary AS (
    SELECT count(percent) AS scored_count,avg(percent) AS average,
        100.0*count(*) FILTER(WHERE percent>=60)/NULLIF(count(percent),0) AS pass_rate,
        jsonb_build_array(
            count(*) FILTER(WHERE percent<60),
            count(*) FILTER(WHERE percent>=60 AND percent<70),
            count(*) FILTER(WHERE percent>=70 AND percent<80),
            count(*) FILTER(WHERE percent>=80 AND percent<90),
            count(*) FILTER(WHERE percent>=90)
        ) AS distribution
    FROM attempt_rows
), question_samples AS (
    SELECT t.assessment_id,t.title AS assessment_title,q->>'id' AS id,q->>'type' AS type,
        q->>'prompt' AS prompt,CASE WHEN jsonb_typeof(q->'topics')='array' THEN q->'topics' ELSE '[]'::jsonb END AS topics,
        (g.grade->>'score')::double precision/
            COALESCE(NULLIF((g.grade->>'max_score')::double precision,0),NULLIF((q->>'points')::double precision,0),1)*100 AS rate,
        g.grade->>'verdict'='accepted' AS accepted
    FROM chosen t CROSS JOIN LATERAL jsonb_array_elements(t.questions) q
    CROSS JOIN LATERAL (SELECT t.grading->(q->>'id') AS grade) g
    WHERE g.grade->>'status'='graded' AND jsonb_typeof(g.grade->'score')='number'
), question_rows AS (
    SELECT assessment_id,assessment_title,id,type,prompt,topics,count(*) AS count,avg(rate) AS rate,
        CASE WHEN type='java' THEN 100.0*count(*) FILTER(WHERE accepted)/count(*) END AS pass_rate
    FROM question_samples GROUP BY assessment_id,assessment_title,id,type,prompt,topics
), topic_rows AS (
    SELECT topic.value AS topic,count(*) AS count,avg(rate) AS rate
    FROM question_samples q
    CROSS JOIN LATERAL (SELECT DISTINCT value FROM jsonb_array_elements_text(q.topics)) topic
    GROUP BY topic.value
), events AS (
    SELECT e.kind,count(*) AS count,count(DISTINCT t.user_id) AS students
    FROM exam_events e JOIN attempts t ON t.id=e.attempt_id
    JOIN selected_activities a ON a.id=t.assessment_id JOIN selected_students s ON s.id=t.user_id
    WHERE ($4::timestamptz IS NULL OR e.created_at>=$4)
        AND ($5::timestamptz IS NULL OR e.created_at<=$5)
    GROUP BY e.kind
), scatter_rows AS (
    SELECT duration_seconds,percent,row_number() OVER(ORDER BY submitted_at DESC,id DESC) AS rn,
        count(*) OVER() AS total
    FROM attempt_rows WHERE percent IS NOT NULL
)
SELECT jsonb_build_object(
    'summary',true,
    'assessments',COALESCE((SELECT jsonb_agg(to_jsonb(a)-'created_at' ORDER BY a.created_at,a.id) FROM assessment_rows a),'[]'::jsonb),
    'assessment_choices',COALESCE((SELECT jsonb_agg(jsonb_build_object('id',id,'title',title) ORDER BY created_at,id) FROM activities),'[]'::jsonb),
    'student_choices',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.name,s.id) FROM students s),'[]'::jsonb),
    'scores',(SELECT to_jsonb(s) FROM score_summary s),
    'questions',COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.assessment_title,q.assessment_id,q.id,q.prompt,q.type,q.topics) FROM question_rows q),'[]'::jsonb),
    'topics',COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.topic) FROM topic_rows t),'[]'::jsonb),
    'events',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY e.kind) FROM events e),'[]'::jsonb),
    'scatter',COALESCE((SELECT jsonb_agg(jsonb_build_array(round((duration_seconds/60)::numeric,1),round(percent::numeric,1)) ORDER BY rn)
        FROM scatter_rows WHERE (rn-1)%GREATEST(ceil(total/2000.0)::bigint,1)=0),'[]'::jsonb),
    'attempt_count',(SELECT count(*) FROM attempt_rows),
    'attempts',COALESCE((SELECT jsonb_agg(to_jsonb(p)-'percent' ORDER BY p.submitted_at DESC,p.id DESC)
        FROM (SELECT * FROM attempt_rows ORDER BY submitted_at DESC,id DESC LIMIT $9 OFFSET $8) p),'[]'::jsonb)
)
