WITH sessions AS (
    SELECT a.id,a.title,a.starts_at,a.ends_at,a.ends_at<=now() AS closed FROM attendance_sessions a
    WHERE a.class_id=$1 AND a.starts_at<=now()
), visible AS (
    SELECT r.attendance_id,r.user_id,r.present,r.source
    FROM attendance_records r JOIN sessions a ON a.id=r.attendance_id
    WHERE $2::uuid IS NULL OR r.user_id=$2
), closed AS (
    SELECT r.* FROM visible r JOIN sessions a ON a.id=r.attendance_id WHERE a.closed
), events AS (
    SELECT a.id,a.title,a.starts_at,a.ends_at,a.closed,count(r.user_id) AS expected,
        count(r.user_id) FILTER(WHERE r.present) AS present,
        count(r.user_id) FILTER(WHERE NOT r.present AND (a.closed OR r.source='manual')) AS absent,
        count(r.user_id) FILTER(WHERE NOT r.present AND NOT a.closed AND r.source IS DISTINCT FROM 'manual') AS pending,
        round(100.0*count(r.user_id) FILTER(WHERE r.present)/NULLIF(count(r.user_id),0),2) AS attendance_pct
    FROM sessions a LEFT JOIN visible r ON r.attendance_id=a.id
    WHERE $2::uuid IS NULL OR r.user_id IS NOT NULL
    GROUP BY a.id,a.title,a.starts_at,a.ends_at,a.closed
), students AS (
    SELECT u.id,u.display_name,u.username,u.student_no,count(*) AS expected,
        count(*) FILTER(WHERE r.present) AS present,count(*) FILTER(WHERE NOT r.present) AS absent,
        round(100.0*count(*) FILTER(WHERE r.present)/NULLIF(count(*),0),2) AS attendance_pct
    FROM closed r JOIN users u ON u.id=r.user_id GROUP BY u.id
)
SELECT jsonb_build_object(
    'expected',(SELECT count(*) FROM closed),
    'present',(SELECT count(*) FROM closed WHERE present),
    'absent',(SELECT count(*) FROM closed WHERE NOT present),
    'attendance_pct',(SELECT round(100.0*count(*) FILTER(WHERE present)/NULLIF(count(*),0),2) FROM closed),
    'events',COALESCE((SELECT jsonb_agg(to_jsonb(e) ORDER BY starts_at,id) FROM events e),'[]'::jsonb),
    'students',COALESCE((SELECT jsonb_agg(to_jsonb(s) ORDER BY student_no,username,id) FROM students s),'[]'::jsonb)
)
