WITH
class_scope AS MATERIALIZED (
    SELECT c.id,c.name,c.owner_id,c.archived,c.created_at FROM classes c
    WHERE ($3::uuid IS NULL OR c.id=$3) AND c.created_at<$2 AND c.deleted_at IS NULL
),
attendance_period AS MATERIALIZED (
    SELECT a.id,a.class_id,a.title,a.starts_at,a.ends_at,a.created_by
    FROM attendance_sessions a JOIN class_scope c ON c.id=a.class_id
    WHERE a.ends_at>=$1 AND a.ends_at<$2 AND a.ends_at<=now()
),
attendance_period_records AS MATERIALIZED (
    SELECT a.id AS attendance_id,a.class_id,a.ends_at,r.user_id,r.present
    FROM attendance_period a JOIN attendance_records r ON r.attendance_id=a.id
),
attendance_by_class AS (
    SELECT class_id,count(*) AS expected,count(*) FILTER(WHERE present) AS present
    FROM attendance_period_records GROUP BY class_id
),
attendance_by_student AS (
    SELECT user_id,count(*) AS expected,count(*) FILTER(WHERE present) AS present
    FROM attendance_period_records GROUP BY user_id
),
attendance_rows AS (
    SELECT a.id,a.class_id,a.title,a.starts_at,a.ends_at,count(r.user_id) AS attendance_expected,
        count(r.user_id) FILTER(WHERE r.present) AS attendance_present,
        count(r.user_id) FILTER(WHERE NOT r.present) AS attendance_absent,
        round(100.0*count(r.user_id) FILTER(WHERE r.present)/NULLIF(count(r.user_id),0),2) AS attendance_pct
    FROM attendance_period a LEFT JOIN attendance_period_records r ON r.attendance_id=a.id
    GROUP BY a.id,a.class_id,a.title,a.starts_at,a.ends_at
),
roster AS MATERIALIZED (
    SELECT m.class_id,m.user_id,m.role,m.joined_at,u.display_name,u.department,u.student_no
    FROM members m JOIN class_scope c ON c.id=m.class_id JOIN users u ON u.id=m.user_id
    WHERE m.status='active' AND m.joined_at<$2
),
learning AS MATERIALIZED (
    SELECT e.class_id,e.user_id,e.item_id,e.revision,e.created_at,
        COALESCE((e.payload->>'active_seconds')::double precision,0) AS seconds,
        e.payload->'completed'='true'::jsonb AS completed
    FROM learning_events e JOIN class_scope c ON c.id=e.class_id
    JOIN roster r ON r.class_id=e.class_id AND r.user_id=e.user_id AND r.role='student'
    WHERE e.created_at>=$1 AND e.created_at<$2
),
learning_by_class AS (
    SELECT class_id,count(DISTINCT user_id) AS active_students,count(*) AS events,
        COALESCE(sum(seconds),0) AS active_seconds,
        count(DISTINCT (user_id,item_id,revision)) FILTER(WHERE completed) AS completed_items
    FROM learning GROUP BY class_id
),
ranked AS MATERIALIZED (
    SELECT t.id,t.assessment_id,t.user_id,t.status,t.score,t.questions,t.grading,t.started_at,t.submitted_at,
        a.class_id,a.title,a.mode,a.config,
        assessment_max_points(t.questions) AS max_score,
        row_number() OVER(PARTITION BY t.assessment_id,t.user_id ORDER BY
            CASE WHEN COALESCE(a.config->>'score_policy','highest')='highest' THEN assessment_score_fraction(t.score,t.questions) END DESC NULLS LAST,
            t.submitted_at DESC NULLS LAST,t.started_at DESC,t.id DESC) AS rank
    FROM attempts t JOIN assessments a ON a.id=t.assessment_id JOIN class_scope c ON c.id=a.class_id
    JOIN roster r ON r.class_id=a.class_id AND r.user_id=t.user_id AND r.role='student'
    WHERE a.published AND NOT a.deleted AND t.status<>'working' AND t.submitted_at>=$1 AND t.submitted_at<$2
),
chosen AS MATERIALIZED (
    SELECT *,CASE WHEN status='graded' THEN 100*score/NULLIF(max_score,0) END AS score_pct FROM ranked WHERE rank=1
),
assessment_set AS MATERIALIZED (
    SELECT a.id,a.class_id,a.title,a.mode,a.published,a.created_at,a.config
    FROM assessments a JOIN class_scope c ON c.id=a.class_id
    WHERE NOT a.deleted AND a.created_at<$2 AND
    (a.created_at>=$1 OR EXISTS(SELECT 1 FROM chosen t WHERE t.assessment_id=a.id)
       OR (a.config->>'closes_at' IS NOT NULL AND NULLIF(a.config->>'closes_at','')::timestamptz>=$1 AND NULLIF(a.config->>'closes_at','')::timestamptz<$2))
),
assessment_rows AS (
    SELECT a.id,a.class_id,a.title,a.mode,a.published,
        (SELECT count(*) FROM roster r WHERE r.class_id=a.class_id AND r.role='student') AS roster_students,
        count(t.id) AS submitting_students,count(t.score_pct) AS graded_students,
        round(avg(t.score_pct)::numeric,2) AS average_score_pct,
        round(min(t.score_pct)::numeric,2) AS minimum_score_pct,
        round(max(t.score_pct)::numeric,2) AS maximum_score_pct,
        round(100.0*count(t.id)/NULLIF((SELECT count(*) FROM roster r WHERE r.class_id=a.class_id AND r.role='student'),0),2) AS period_submission_pct,
        count(*) FILTER(WHERE t.score_pct>=60) AS passed,
        round(100.0*count(*) FILTER(WHERE t.score_pct>=60)/NULLIF(count(t.score_pct),0),2) AS pass_pct,
        round(avg(EXTRACT(EPOCH FROM t.submitted_at-t.started_at))::numeric,1) AS average_duration_seconds
    FROM assessment_set a LEFT JOIN chosen t ON t.assessment_id=a.id
    GROUP BY a.id,a.class_id,a.title,a.mode,a.published
),
assessments_by_class AS (
    SELECT class_id,count(*) AS activities,sum(submitting_students) AS submissions,
        sum(graded_students) AS graded, sum(passed) AS passed
    FROM assessment_rows GROUP BY class_id
),
question_samples AS MATERIALIZED (
    SELECT t.assessment_id,t.title,t.class_id,q.value->>'id' AS question_id,
        COALESCE(q.value->>'type','unknown') AS question_type,
        COALESCE((q.value->>'points')::double precision,1) AS possible,
        (t.grading->(q.value->>'id')->>'score')::double precision AS earned
    FROM chosen t CROSS JOIN LATERAL jsonb_array_elements(t.questions) q(value)
    WHERE jsonb_typeof(t.grading->(q.value->>'id')->'score')='number'
),
question_rows AS (
    SELECT assessment_id,title,class_id,question_id,question_type,count(*) AS samples,
        round(avg(earned)::numeric,2) AS average_score,
        round(avg(100*earned/NULLIF(possible,0))::numeric,2) AS average_score_pct,
        count(*) FILTER(WHERE earned>=possible) AS full_scores,
        round(100.0*count(*) FILTER(WHERE earned>=possible)/NULLIF(count(*),0),2) AS full_score_pct
    FROM question_samples
    GROUP BY assessment_id,title,class_id,question_id,question_type
),
topics AS (
    SELECT topic.value AS topic,count(*) AS samples,
        sum((t.grading->(q.value->>'id')->>'score')::double precision) AS earned,
        sum((q.value->>'points')::double precision) AS possible
    FROM chosen t CROSS JOIN LATERAL jsonb_array_elements(t.questions) q(value)
    CROSS JOIN LATERAL (SELECT DISTINCT value FROM jsonb_array_elements_text(COALESCE(q.value->'topics','[]'::jsonb))) topic
    WHERE jsonb_typeof(t.grading->(q.value->>'id')->'score')='number'
    GROUP BY topic.value
),
ai AS MATERIALIZED (
    SELECT c.class_id,c.user_id,c.id AS conversation_id,m.created_at,
        COALESCE(m.response_status,'failed') AS outcome,m.context_count,c.item_id,c.assessment_id
    FROM ai_messages m JOIN ai_conversations c ON c.id=m.conversation_id JOIN class_scope cl ON cl.id=c.class_id
    WHERE m.role='user' AND m.created_at>=$1 AND m.created_at<$2
),
model_requests AS MATERIALIZED (
    SELECT user_id,class_id,course_ids,platform_role,feature,provider_name,model,status,input_tokens,output_tokens,total_tokens,created_at
    FROM ai_model_usage WHERE created_at>=$1 AND created_at<$2 AND ($3::uuid IS NULL OR class_id=$3)
),
model_summary AS (
    SELECT count(*) AS requests,count(*) FILTER(WHERE status='success') AS succeeded,
        count(*) FILTER(WHERE status='failed' OR status='pending' AND created_at<now()-interval '15 minutes') AS failed,
        count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens,
        COALESCE(sum(input_tokens),0) AS input_tokens,COALESCE(sum(output_tokens),0) AS output_tokens,
        COALESCE(sum(total_tokens),0) AS total_tokens
    FROM model_requests
),
ai_by_class AS (
    SELECT class_id,count(*) AS questions,count(DISTINCT user_id) AS ai_users,count(*) FILTER(WHERE outcome='answered') AS answered
    FROM ai GROUP BY class_id
),
discussion AS MATERIALIZED (
    SELECT m.class_id,m.author_id,m.created_at FROM comments m JOIN class_scope c ON c.id=m.class_id
    WHERE m.created_at>=$1 AND m.created_at<$2 AND NOT m.deleted
),
discussion_by_class AS (
    SELECT class_id,count(*) AS comments,count(DISTINCT author_id) AS participants FROM discussion GROUP BY class_id
),
alerts AS MATERIALIZED (
    SELECT a.id,a.class_id,a.student_id,a.kind,a.severity,a.status,a.opened_at,a.responded_at,a.closed_at
    FROM learning_alerts a JOIN class_scope c ON c.id=a.class_id
    WHERE a.opened_at>=$1 AND a.opened_at<$2
),
interventions AS MATERIALIZED (
    SELECT a.class_id,a.student_id,i.actor_id,i.action,i.created_at
    FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id JOIN class_scope c ON c.id=a.class_id
    WHERE i.created_at>=$1 AND i.created_at<$2
),
alerts_by_class AS (
    SELECT class_id,count(*) AS alerts,count(DISTINCT student_id) AS alerted_students,
        count(*) FILTER(WHERE status='resolved') AS resolved_alerts FROM alerts GROUP BY class_id
),
class_resources AS MATERIALIZED (
    SELECT cc.class_id,c.id AS collection_id,c.name AS collection_name,c.kind AS collection_kind,
        i.id AS item_id,i.title,i.kind,i.created_at,i.revision,c.published,cc.open_at
    FROM class_collections cc JOIN class_scope cl ON cl.id=cc.class_id
    JOIN collections c ON c.id=cc.collection_id JOIN items i ON i.collection_id=c.id
    WHERE NOT c.deleted AND NOT i.deleted AND i.created_at<$2 AND cc.linked_at<$2
),
resources_by_class AS (
    SELECT class_id,count(DISTINCT collection_id) AS collections,count(*) AS resources,
        count(*) FILTER(WHERE created_at>=$1) AS new_resources FROM class_resources GROUP BY class_id
),
roster_by_class AS (
    SELECT class_id,count(*) FILTER(WHERE role='student') AS students,count(*) FILTER(WHERE role='teacher') AS teachers,
        count(*) FILTER(WHERE role='student' AND joined_at>=$1) AS new_students FROM roster GROUP BY class_id
),
class_rows AS (
    SELECT c.id,c.name,c.archived,c.owner_id,u.display_name AS owner,
        COALESCE(r.students,0) AS students,COALESCE(r.teachers,0) AS teachers,
        COALESCE(r.new_students,0) AS new_students,COALESCE(re.collections,0) AS collections,
        COALESCE(re.resources,0) AS resources,COALESCE(re.new_resources,0) AS new_resources,
        COALESCE(l.active_students,0) AS active_students,COALESCE(l.active_seconds,0) AS active_seconds,
        COALESCE(l.completed_items,0) AS completed_items,COALESCE(a.activities,0) AS assessments,
        COALESCE(a.submissions,0) AS submissions,COALESCE(a.graded,0) AS graded,
        COALESCE(a.passed,0) AS passed,COALESCE(ai.questions,0) AS ai_questions,
        COALESCE(d.comments,0) AS comments,COALESCE(al.alerts,0) AS alerts,
        COALESCE(al.resolved_alerts,0) AS resolved_alerts,
        COALESCE(at.expected,0) AS attendance_expected,COALESCE(at.present,0) AS attendance_present,
        COALESCE(at.expected,0)-COALESCE(at.present,0) AS attendance_absent,
        round(100.0*at.present/NULLIF(at.expected,0),2) AS attendance_pct
    FROM class_scope c JOIN users u ON u.id=c.owner_id
    LEFT JOIN roster_by_class r ON r.class_id=c.id
    LEFT JOIN resources_by_class re ON re.class_id=c.id
    LEFT JOIN learning_by_class l ON l.class_id=c.id
    LEFT JOIN assessments_by_class a ON a.class_id=c.id
    LEFT JOIN ai_by_class ai ON ai.class_id=c.id
    LEFT JOIN discussion_by_class d ON d.class_id=c.id
    LEFT JOIN alerts_by_class al ON al.class_id=c.id
    LEFT JOIN attendance_by_class at ON at.class_id=c.id
),
students AS (
    SELECT user_id,display_name,student_no,department,count(DISTINCT class_id) AS classes
    FROM roster WHERE role='student' GROUP BY user_id,display_name,student_no,department
),
student_learning AS (
    SELECT user_id,sum(seconds) AS active_seconds,count(DISTINCT (class_id,item_id,revision)) FILTER(WHERE completed) AS completed_items,
        count(DISTINCT (created_at AT TIME ZONE $4::text)::date) AS active_days FROM learning GROUP BY user_id
),
student_assessments AS (
    SELECT user_id,count(*) AS submissions,count(score_pct) AS graded,round(avg(score_pct)::numeric,2) AS average_score_pct
    FROM chosen GROUP BY user_id
),
student_ai AS (SELECT user_id,count(*) AS ai_questions FROM ai GROUP BY user_id),
student_alerts AS (SELECT student_id,count(*) AS alerts FROM alerts GROUP BY student_id),
student_rows AS (
    SELECT s.user_id,s.display_name,s.student_no,s.department,s.classes,
        COALESCE(l.active_seconds,0) AS active_seconds,COALESCE(l.active_days,0) AS active_days,
        COALESCE(l.completed_items,0) AS completed_items,COALESCE(a.submissions,0) AS submissions,
        COALESCE(a.graded,0) AS graded,a.average_score_pct,COALESCE(ai.ai_questions,0) AS ai_questions,
        COALESCE(al.alerts,0) AS alerts,
        COALESCE(at.expected,0) AS attendance_expected,COALESCE(at.present,0) AS attendance_present,
        COALESCE(at.expected,0)-COALESCE(at.present,0) AS attendance_absent,
        round(100.0*at.present/NULLIF(at.expected,0),2) AS attendance_pct
    FROM students s LEFT JOIN student_learning l ON l.user_id=s.user_id
    LEFT JOIN student_assessments a ON a.user_id=s.user_id LEFT JOIN student_ai ai ON ai.user_id=s.user_id
    LEFT JOIN student_alerts al ON al.student_id=s.user_id
    LEFT JOIN attendance_by_student at ON at.user_id=s.user_id
),
teachers AS (
    SELECT user_id,count(DISTINCT class_id) AS classes FROM (
        SELECT class_id,user_id FROM roster WHERE role='teacher'
        UNION SELECT id,owner_id FROM class_scope
    ) t GROUP BY user_id
),
teacher_rows AS (
    SELECT u.id,u.display_name,u.department,t.classes,
        (SELECT count(*) FROM discussion d WHERE d.author_id=u.id) AS comments,
        (SELECT count(*) FROM audit_log a JOIN class_scope c ON c.id=a.class_id WHERE a.actor_id=u.id AND a.action='manual_grade' AND a.created_at>=$1 AND a.created_at<$2) AS grading_actions,
        (SELECT count(*) FROM interventions i WHERE i.actor_id=u.id AND i.action IN ('start','record','resolve','dismiss')) AS interventions,
        (SELECT count(*) FROM teaching_drafts d JOIN class_scope c ON c.id=d.class_id WHERE d.author_id=u.id AND d.created_at>=$1 AND d.created_at<$2) AS teaching_drafts,
        (SELECT count(*) FROM attendance_period a WHERE a.created_by=u.id) AS attendance_sessions
    FROM teachers t JOIN users u ON u.id=t.user_id
),
resource_learning AS (
    SELECT class_id,item_id,count(DISTINCT user_id) AS learners,sum(seconds) AS active_seconds,
        count(DISTINCT user_id) FILTER(WHERE completed) AS completions FROM learning GROUP BY class_id,item_id
),
completed_progress AS (
    SELECT p.class_id,p.item_id,p.revision,count(*) AS completions
    FROM progress p JOIN roster ro ON ro.class_id=p.class_id AND ro.user_id=p.user_id AND ro.role='student'
    JOIN class_resources r ON r.class_id=p.class_id AND r.item_id=p.item_id AND r.revision=p.revision
    WHERE p.completed AND r.published AND (r.open_at IS NULL OR r.open_at<=now())
    GROUP BY p.class_id,p.item_id,p.revision
),
resource_progress AS (
    SELECT r.class_id,r.item_id,ro.students AS expected_students,COALESCE(p.completions,0) AS current_completions
    FROM class_resources r JOIN roster_by_class ro ON ro.class_id=r.class_id AND ro.students>0
    LEFT JOIN completed_progress p ON p.class_id=r.class_id AND p.item_id=r.item_id AND p.revision=r.revision
    WHERE r.published AND (r.open_at IS NULL OR r.open_at<=now())
),
resource_rows AS (
    SELECT r.class_id,r.collection_id,r.collection_name,r.collection_kind,r.item_id,r.title,r.kind,
        COALESCE(l.learners,0) AS learners,COALESCE(l.active_seconds,0) AS active_seconds,COALESCE(l.completions,0) AS completions,
        p.expected_students,p.current_completions,round(100.0*p.current_completions/NULLIF(p.expected_students,0),2) AS current_completion_pct
    FROM class_resources r LEFT JOIN resource_learning l ON l.class_id=r.class_id AND l.item_id=r.item_id
    LEFT JOIN resource_progress p ON p.class_id=r.class_id AND p.item_id=r.item_id
),
days AS (
    SELECT day::date AS day FROM generate_series(($1::timestamptz AT TIME ZONE $4::text)::date::timestamp,(($2::timestamptz AT TIME ZONE $4::text)::date-1)::timestamp,interval '1 day') day
),
daily_learning AS (SELECT (created_at AT TIME ZONE $4::text)::date AS day,count(DISTINCT user_id) AS active_students,sum(seconds) AS active_seconds FROM learning GROUP BY 1),
daily_submissions AS (SELECT (submitted_at AT TIME ZONE $4::text)::date AS day,count(*) AS submissions FROM ranked GROUP BY 1),
daily_ai AS (SELECT (created_at AT TIME ZONE $4::text)::date AS day,count(*) AS questions FROM ai GROUP BY 1),
daily_alerts AS (SELECT (opened_at AT TIME ZONE $4::text)::date AS day,count(*) AS alerts FROM alerts GROUP BY 1),
daily_attendance AS (
    SELECT (ends_at AT TIME ZONE $4::text)::date AS day,
        count(*) AS expected,count(*) FILTER(WHERE present) AS present
    FROM attendance_period_records GROUP BY 1
),
daily_rows AS (
    SELECT d.day,COALESCE(l.active_students,0) AS active_students,COALESCE(l.active_seconds,0) AS active_seconds,
        COALESCE(s.submissions,0) AS submissions,COALESCE(a.questions,0) AS ai_questions,COALESCE(al.alerts,0) AS alerts,
        COALESCE(at.expected,0) AS attendance_expected,COALESCE(at.present,0) AS attendance_present,
        COALESCE(at.expected,0)-COALESCE(at.present,0) AS attendance_absent,
        round(100.0*at.present/NULLIF(at.expected,0),2) AS attendance_pct
    FROM days d LEFT JOIN daily_learning l USING(day) LEFT JOIN daily_submissions s USING(day) LEFT JOIN daily_ai a USING(day) LEFT JOIN daily_alerts al USING(day) LEFT JOIN daily_attendance at USING(day)
)
SELECT jsonb_build_object(
    'scope_class_id',$3::uuid,
    'scope_name',CASE WHEN $3::uuid IS NULL THEN '全校' ELSE (SELECT name FROM classes WHERE id=$3) END,
    'overview',jsonb_build_object(
        'classes',(SELECT count(*) FROM class_scope),'active_classes',(SELECT count(*) FROM class_scope WHERE NOT archived),
        'students',(SELECT count(*) FROM students),'teachers',(SELECT count(*) FROM teachers),
        'new_enrollments',(SELECT count(*) FROM roster WHERE role='student' AND joined_at>=$1),
        'active_students',(SELECT count(DISTINCT user_id) FROM learning),
        'attendance_sessions',(SELECT count(*) FROM attendance_period),
        'attendance_expected',(SELECT count(*) FROM attendance_period_records),
        'attendance_present',(SELECT count(*) FROM attendance_period_records WHERE present),
        'attendance_absent',(SELECT count(*) FROM attendance_period_records WHERE NOT present),
        'attendance_pct',(SELECT round(100.0*count(*) FILTER(WHERE present)/NULLIF(count(*),0),2) FROM attendance_period_records),
        'active_seconds',(SELECT COALESCE(sum(seconds),0) FROM learning),
        'learning_events',(SELECT count(*) FROM learning),
        'completed_items',(SELECT count(DISTINCT (class_id,user_id,item_id,revision)) FROM learning WHERE completed),
        'collections',(SELECT count(DISTINCT collection_id) FROM class_resources),
        'resources',(SELECT count(DISTINCT item_id) FROM class_resources),
        'assessments',(SELECT count(*) FROM assessment_set),
        'attempts',(SELECT count(*) FROM ranked),'submissions',(SELECT count(*) FROM chosen),
        'graded',(SELECT count(score_pct) FROM chosen),'passed',(SELECT count(*) FROM chosen WHERE score_pct>=60),
        'average_score_pct',(SELECT round(avg(score_pct)::numeric,2) FROM chosen),
        'comments',(SELECT count(*) FROM discussion),
        'ai_questions',(SELECT count(*) FROM ai),'ai_users',(SELECT count(DISTINCT user_id) FROM ai),
        'alerts',(SELECT count(*) FROM alerts),'interventions',(SELECT count(*) FROM interventions WHERE action IN ('start','record','resolve','dismiss'))
    ),
    'classes',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY c.name,c.id) FROM class_rows c),'[]'::jsonb),
    'students',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY s.display_name,s.user_id) FROM student_rows s),'[]'::jsonb),
    'teachers',COALESCE((SELECT jsonb_agg(to_jsonb(t) ORDER BY t.display_name,t.id) FROM teacher_rows t),'[]'::jsonb),
    'departments',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY department) FROM (
        SELECT COALESCE(NULLIF(department,''),'未设置') AS department,count(*) AS students,
            count(*) FILTER(WHERE active_days>0) AS active_students,sum(active_seconds) AS active_seconds,
            sum(submissions) AS submissions,round(avg(average_score_pct),2) AS average_student_score_pct,sum(alerts) AS alerts,
            sum(attendance_expected) AS attendance_expected,sum(attendance_present) AS attendance_present,
            sum(attendance_absent) AS attendance_absent,
            round(100.0*sum(attendance_present)/NULLIF(sum(attendance_expected),0),2) AS attendance_pct
        FROM student_rows GROUP BY COALESCE(NULLIF(department,''),'未设置')
    ) d),'[]'::jsonb),
    'attendance',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.ends_at,a.id) FROM attendance_rows a),'[]'::jsonb),
    'attendance_students',COALESCE((SELECT jsonb_agg(jsonb_build_object(
        'user_id',u.id,'display_name',u.display_name,'student_no',u.student_no,'department',u.department,
        'attendance_expected',a.expected,'attendance_present',a.present,'attendance_absent',a.expected-a.present,
        'attendance_pct',round(100.0*a.present/NULLIF(a.expected,0),2)) ORDER BY u.display_name,u.id)
        FROM attendance_by_student a JOIN users u ON u.id=a.user_id),'[]'::jsonb),
    'resources',COALESCE((SELECT jsonb_agg(to_jsonb(r) ORDER BY r.collection_name,r.title,r.class_id,r.item_id) FROM resource_rows r),'[]'::jsonb),
    'assessments',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY a.mode,a.title,a.id) FROM assessment_rows a),'[]'::jsonb),
    'question_statistics',COALESCE((SELECT jsonb_agg(to_jsonb(q) ORDER BY q.title,q.question_id) FROM question_rows q),'[]'::jsonb),
    'collection_statistics',COALESCE((SELECT jsonb_agg(to_jsonb(c) ORDER BY collection_name,class_id) FROM (
        SELECT class_id,collection_id,collection_name,collection_kind,count(*) AS resources,sum(active_seconds) AS active_seconds,sum(completions) AS completions,
            round(100.0*sum(current_completions)/NULLIF(sum(expected_students),0),2) AS current_completion_pct
        FROM resource_rows GROUP BY class_id,collection_id,collection_name,collection_kind
    ) c),'[]'::jsonb),
    'assessment_types',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY mode) FROM (
        SELECT mode,count(*) AS assessments,sum(submitting_students) AS submissions,sum(graded_students) AS graded,sum(passed) AS passed FROM assessment_rows GROUP BY mode
    ) m),'[]'::jsonb),
    'scores',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY lower_bound) FROM (
        SELECT v.lower_bound,count(t.id) AS count FROM (VALUES(0),(60),(70),(80),(90)) v(lower_bound)
        LEFT JOIN chosen t ON t.score_pct>=v.lower_bound AND t.score_pct<CASE WHEN v.lower_bound=0 THEN 60 WHEN v.lower_bound=90 THEN 101 ELSE v.lower_bound+10 END
        GROUP BY v.lower_bound
    ) s),'[]'::jsonb),
    'topics',COALESCE((SELECT jsonb_agg(to_jsonb(t)||jsonb_build_object('rate',100*t.earned/NULLIF(t.possible,0)) ORDER BY t.topic) FROM topics t),'[]'::jsonb),
    'daily',COALESCE((SELECT jsonb_agg(to_jsonb(d) ORDER BY day) FROM daily_rows d),'[]'::jsonb),
    'model_usage',(SELECT to_jsonb(m) FROM model_summary m),
    'model_features',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.feature,m.provider_name,m.model) FROM (
        SELECT feature,provider_name,model,count(*) AS requests,COALESCE(sum(total_tokens),0) AS total_tokens,
            count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
        FROM model_requests GROUP BY feature,provider_name,model
    ) m),'[]'::jsonb),
    'model_roles',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.platform_role) FROM (
        SELECT platform_role,count(*) AS requests,COALESCE(sum(total_tokens),0) AS total_tokens,
            count(*) FILTER(WHERE total_tokens IS NULL) AS unknown_tokens
        FROM model_requests GROUP BY platform_role
    ) m),'[]'::jsonb),
    'model_courses',COALESCE((SELECT jsonb_agg(to_jsonb(m) ORDER BY m.name,m.collection_id) FROM (
        SELECT c.id AS collection_id,c.name,count(*) AS requests,COALESCE(sum(r.total_tokens),0) AS total_tokens,
            count(*) FILTER(WHERE r.total_tokens IS NULL) AS unknown_tokens
        FROM model_requests r CROSS JOIN LATERAL (SELECT DISTINCT cid FROM unnest(r.course_ids) cid) x
        JOIN collections c ON c.id=x.cid GROUP BY c.id,c.name
    ) m),'[]'::jsonb),
    'notifications',COALESCE((SELECT jsonb_agg(to_jsonb(n) ORDER BY n.kind,n.email_status) FROM (
        SELECT kind,email_status,count(*) AS count,count(*) FILTER(WHERE read_at IS NOT NULL) AS read_count
        FROM user_notifications WHERE created_at>=$1 AND created_at<$2 AND ($3::uuid IS NULL OR class_id=$3)
        GROUP BY kind,email_status
    ) n),'[]'::jsonb),
    'ai_outcomes',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY outcome) FROM (SELECT outcome,count(*) AS count,count(DISTINCT user_id) AS users FROM ai GROUP BY outcome) a),'[]'::jsonb),
    'ai_contexts',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY context) FROM (SELECT CASE WHEN assessment_id IS NOT NULL THEN 'assessment' WHEN item_id IS NOT NULL THEN 'resource' ELSE 'class' END AS context,count(*) AS count FROM ai GROUP BY 1) a),'[]'::jsonb),
    'alert_types',COALESCE((SELECT jsonb_agg(to_jsonb(a) ORDER BY kind,severity) FROM (SELECT kind,severity,count(*) AS count,count(*) FILTER(WHERE status='resolved') AS resolved,count(*) FILTER(WHERE responded_at IS NOT NULL) AS responded FROM alerts GROUP BY kind,severity) a),'[]'::jsonb),
    'intervention_types',COALESCE((SELECT jsonb_agg(to_jsonb(i) ORDER BY action) FROM (SELECT action,count(*) AS count,count(DISTINCT student_id) AS students FROM interventions GROUP BY action) i),'[]'::jsonb),
    'exam_events',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY kind) FROM (
        SELECT e.kind,count(*) AS count,count(DISTINCT t.user_id) AS students FROM exam_events e JOIN attempts t ON t.id=e.attempt_id JOIN assessments a ON a.id=t.assessment_id JOIN class_scope c ON c.id=a.class_id
        WHERE e.created_at>=$1 AND e.created_at<$2 GROUP BY e.kind
    ) e),'[]'::jsonb),
    'evaluations',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY kind) FROM (
        SELECT r.kind,count(*) AS count,round(avg(r.score)::numeric,2) AS average_score FROM evaluation_reviews r JOIN assessments a ON a.id=r.assessment_id JOIN class_scope c ON c.id=a.class_id
        WHERE r.updated_at>=$1 AND r.updated_at<$2 GROUP BY r.kind
    ) e),'[]'::jsonb),
    'quality',jsonb_build_object('reports',(SELECT count(*) FROM quality_reports q JOIN attempts t ON t.id=q.attempt_id JOIN assessments a ON a.id=t.assessment_id JOIN class_scope c ON c.id=a.class_id WHERE q.created_at>=$1 AND q.created_at<$2)),
    'jobs',COALESCE((SELECT jsonb_agg(to_jsonb(j) ORDER BY kind,status) FROM (
        SELECT j.kind,j.status,count(*) AS count FROM jobs j WHERE ($3::uuid IS NULL OR j.class_id=$3) AND j.created_at>=$1 AND j.created_at<$2 GROUP BY j.kind,j.status
    ) j),'[]'::jsonb),
    'storage',CASE WHEN $3::uuid IS NULL THEN jsonb_build_object(
        'files',(SELECT count(*) FROM assets WHERE recycle_at IS NULL AND created_at<$2),
        'bytes',(SELECT COALESCE(sum(size),0) FROM assets WHERE recycle_at IS NULL AND created_at<$2),
        'new_files',(SELECT count(*) FROM assets WHERE created_at>=$1 AND created_at<$2),
        'new_bytes',(SELECT COALESCE(sum(size),0) FROM assets WHERE created_at>=$1 AND created_at<$2)
    ) ELSE NULL END,
    'construction',COALESCE((SELECT jsonb_agg(jsonb_build_object('class_id',p.class_id,'class_name',c.name,'credits',p.credits,'strict',p.strict,'records',jsonb_array_length(p.records)) ORDER BY c.name) FROM construction_profiles p JOIN class_scope c ON c.id=p.class_id),'[]'::jsonb),
    'notes',jsonb_build_array(
        '日期范围按所选时区计算，包含开始日，不包含结束日。',
        '成员、资源、建设记录及任务状态依据报表生成时仍保留的数据，历史删除或变更可能影响补生成的报表。',
        '学习时长来自已接受的学习事件；完成数按学生、内容及修订去重。当前完成率采用报表生成时的学习进度，仅统计已发布且已开放的资源。',
        '区间提交率以报表中的在册学生为分母；历史成员变化可能影响此比例。题目满分率依据已评分作答计算。',
        '成绩按考核的最高分或最近提交策略选取区间内有效提交，并按该次试卷满分换算百分制，60 分为统计及格标准。',
        '考勤按结束时间归入报告区间，应到人数采用考勤创建时的学生名单；当前在册学生表与历史考勤名单可能不同，无应到记录时出勤率为空。',
        'AI 会话和实际模型请求分别统计。Token 用量采用模型实际返回值，单独列出用量未知的请求。'
    )
);
