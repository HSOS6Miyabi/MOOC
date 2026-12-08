WITH visible_classes AS (
    SELECT c.id, c.owner_id, c.name, c.description, c.archived,
           CASE WHEN $2 THEN 'admin' ELSE m.role END AS my_role
    FROM classes c
    LEFT JOIN members m ON m.class_id=c.id AND m.user_id=$1 AND m.status='active'
    WHERE c.deleted_at IS NULL AND NOT c.archived AND ($2 OR m.user_id IS NOT NULL)
), visible_assessments AS (
    SELECT a.id, a.class_id, a.title, a.mode, a.published, a.config, v.my_role,
           s.starts_at AS secure_starts_at, s.ends_at AS secure_ends_at,
           (s.id IS NULL OR v.my_role <> 'student' OR EXISTS(
               SELECT 1 FROM secure_exam_participants p WHERE p.policy_id=s.id AND p.user_id=$1
           )) AS roster_eligible
    FROM assessments a
    JOIN visible_classes v ON v.id=a.class_id
    LEFT JOIN LATERAL (
        SELECT id, starts_at, ends_at FROM secure_exams
        WHERE assessment_id=a.id AND enabled
        ORDER BY starts_at,id LIMIT 1
    ) s ON a.mode='exam'
    WHERE NOT a.deleted AND feature_enabled('assessments',a.class_id) AND (v.my_role <> 'student' OR a.published)
), attempt_summary AS (
    SELECT t.assessment_id,
           count(*) AS attempt_count,
           count(*) FILTER (WHERE t.status='submitted') AS pending_grading,
           count(*) FILTER (WHERE t.status='graded') AS graded_count,
           count(*) FILTER (WHERE t.status IN ('submitted','graded')) AS submitted_count,
           count(*) FILTER (WHERE t.status='working') AS working_count,
           count(DISTINCT t.user_id) FILTER (WHERE t.status IN ('submitted','graded')) AS submitted_students,
           max(t.deadline) FILTER (WHERE t.status='working') AS working_deadline
    FROM attempts t
    JOIN visible_assessments a ON a.id=t.assessment_id
    WHERE a.my_role <> 'student' OR t.user_id=$1
    GROUP BY t.assessment_id
)
SELECT jsonb_build_object(
    'server_time', now(),
    'classes', COALESCE((
        SELECT jsonb_agg(to_jsonb(v) || jsonb_build_object(
            'pending_members', CASE WHEN v.my_role <> 'student' THEN
                (SELECT count(*) FROM members m WHERE m.class_id=v.id AND m.status='pending') ELSE 0 END,
            'pending_alerts', (
                SELECT count(*) FROM learning_alerts l
                WHERE l.class_id=v.id AND feature_enabled('insights',v.id) AND (
                    (v.my_role <> 'student' AND l.status IN ('open','in_progress'))
                    OR (v.my_role='student' AND l.student_id=$1 AND l.acknowledged_at IS NULL
                        AND EXISTS(SELECT 1 FROM learning_interventions i
                                   WHERE i.alert_id=l.id AND i.student_message<>''))
                )
            )
        ) ORDER BY v.name,v.id) FROM visible_classes v
    ), '[]'::jsonb),
    'items', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
            'id', a.id, 'class_id', a.class_id, 'title', a.title,
            'mode', a.mode, 'published', a.published, 'my_role', a.my_role,
            'opens_at', a.config->'opens_at', 'closes_at', a.config->'closes_at',
            'allow_late', COALESCE(NULLIF(a.config->'allow_late','null'::jsonb),'false'::jsonb),
            'late_until', a.config->'late_until',
            'roster_eligible', a.roster_eligible,
            'secure_starts_at', CASE WHEN a.roster_eligible THEN a.secure_starts_at END,
            'secure_ends_at', CASE WHEN a.roster_eligible THEN a.secure_ends_at END,
            'max_attempts', COALESCE(NULLIF(a.config->'max_attempts','null'::jsonb),to_jsonb(CASE WHEN a.mode='exam' THEN 1 ELSE 100 END)),
            'evaluation_started', EXISTS(SELECT 1 FROM evaluation_policies e WHERE e.assessment_id=a.id AND e.state<>'draft'),
            'attempt_count', COALESCE(t.attempt_count,0),
            'pending_grading', COALESCE(t.pending_grading,0),
            'graded_count', COALESCE(t.graded_count,0),
            'submitted_count', COALESCE(t.submitted_count,0),
            'working_count', COALESCE(t.working_count,0),
            'submitted_students', COALESCE(t.submitted_students,0),
            'working_deadline', CASE WHEN a.my_role='student' THEN t.working_deadline ELSE NULL END
        ) ORDER BY a.title,a.id)
        FROM visible_assessments a LEFT JOIN attempt_summary t ON t.assessment_id=a.id
        WHERE a.roster_eligible OR COALESCE(t.attempt_count,0)>0
    ), '[]'::jsonb)
)
