SELECT jsonb_build_object(
 'target_id',p.attempt_id,'user_id',p.user_id,'name',u.display_name,'username',u.username,'avatar_asset_id',u.avatar_asset_id,'student_no',u.student_no,
 'automatic',p.automatic_score,'result',p.result,
 'teacher',(SELECT avg(r.score) FROM evaluation_reviews r WHERE r.assessment_id=p.assessment_id AND r.target_id=p.attempt_id AND r.kind='teacher'),
 'self',(SELECT avg(r.score) FROM evaluation_reviews r WHERE r.assessment_id=p.assessment_id AND r.target_id=p.attempt_id AND r.kind='self'),
 'peer',(SELECT avg(r.score) FROM evaluation_reviews r WHERE r.assessment_id=p.assessment_id AND r.target_id=p.attempt_id AND r.kind='peer'),
 'peer_expected',(SELECT count(*) FROM evaluation_assignments a WHERE a.assessment_id=p.assessment_id AND a.target_id=p.attempt_id),
 'peer_received',(SELECT count(*) FROM evaluation_reviews r WHERE r.assessment_id=p.assessment_id AND r.target_id=p.attempt_id AND r.kind='peer')
)
FROM evaluation_participants p JOIN users u ON u.id=p.user_id
WHERE p.assessment_id=$1 ORDER BY u.display_name,u.id
