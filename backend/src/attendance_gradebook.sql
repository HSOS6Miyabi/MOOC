WITH base AS MATERIALIZED (
    SELECT class_gradebook($1,$2,$3,$4) AS data
), page_students AS MATERIALIZED (
    SELECT s.value,s.ordinality,(s.value->>'id')::uuid AS user_id
    FROM base CROSS JOIN LATERAL jsonb_array_elements(base.data->'students')
        WITH ORDINALITY AS s(value,ordinality)
), attendance AS (
    SELECT r.user_id,count(*) AS expected,count(*) FILTER(WHERE r.present) AS present
    FROM page_students s JOIN attendance_records r ON r.user_id=s.user_id
    JOIN attendance_sessions a ON a.id=r.attendance_id
    WHERE a.class_id=$1 AND a.ends_at<=now() GROUP BY r.user_id
)
SELECT jsonb_set(base.data,'{students}',COALESCE((
    SELECT jsonb_agg(s.value||jsonb_build_object(
        'attendance_expected',COALESCE(a.expected,0),
        'attendance_present',COALESCE(a.present,0),
        'attendance_absent',COALESCE(a.expected,0)-COALESCE(a.present,0),
        'attendance_pct',100.0*a.present/NULLIF(a.expected,0)
    ) ORDER BY s.ordinality)
    FROM page_students s
    LEFT JOIN attendance a ON a.user_id=s.user_id
),'[]'::jsonb)) FROM base
