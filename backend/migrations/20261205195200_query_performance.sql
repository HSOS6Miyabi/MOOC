-- Shared account-level exam restriction for HTTP authorization and SSE.
CREATE FUNCTION active_restricted_exam(requester uuid) RETURNS uuid
LANGUAGE sql STABLE AS $$
    SELECT COALESCE(
            (SELECT s.assessment_id FROM secure_exams s JOIN secure_exam_participants p ON p.policy_id=s.id JOIN assessments a ON a.id=s.assessment_id JOIN members m ON m.class_id=a.class_id AND m.user_id=p.user_id AND m.status='active' WHERE p.user_id=requester AND a.mode='exam' AND a.published AND NOT a.deleted AND s.enabled AND now()>=s.starts_at AND now()<s.ends_at ORDER BY s.starts_at LIMIT 1),
            (SELECT t.assessment_id FROM attempts t JOIN assessments a ON a.id=t.assessment_id WHERE t.user_id=requester AND (EXISTS(SELECT 1 FROM members m WHERE m.class_id=a.class_id AND m.user_id=t.user_id AND m.status='active') OR EXISTS(SELECT 1 FROM users u WHERE u.id=t.user_id AND u.platform_role='admin')) AND t.status='working' AND t.deadline>now() AND a.mode='exam' AND NOT a.deleted AND a.config->'restrict_browser' IS DISTINCT FROM 'false'::jsonb ORDER BY t.started_at LIMIT 1)
        )
$$;

-- Index reverse foreign-key lookups and frequently queried active records.
CREATE INDEX IF NOT EXISTS members_active_user_class_idx ON members(user_id,class_id) INCLUDE(role) WHERE status='active';
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS class_collections_collection_idx ON class_collections(collection_id,class_id);
CREATE INDEX IF NOT EXISTS collaborators_user_collection_idx ON collaborators(user_id,collection_id);
CREATE INDEX IF NOT EXISTS assessments_class_created_idx ON assessments(class_id,created_at DESC);
CREATE INDEX IF NOT EXISTS secure_exams_enabled_assessment_idx ON secure_exams(assessment_id) WHERE enabled;
CREATE INDEX IF NOT EXISTS attempts_working_deadline_idx ON attempts(deadline,id) WHERE status='working';
CREATE INDEX IF NOT EXISTS jobs_running_kind_idx ON jobs(kind) WHERE status='running';
CREATE INDEX IF NOT EXISTS jobs_running_heartbeat_idx ON jobs((COALESCE(heartbeat_at,locked_at))) WHERE status='running';
CREATE INDEX IF NOT EXISTS items_live_asset_idx ON items(asset_id) WHERE NOT deleted AND asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS items_live_subtitle_idx ON items(subtitle_asset_id) WHERE NOT deleted AND subtitle_asset_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS item_images_asset_idx ON item_images(asset_id,item_id);
CREATE INDEX IF NOT EXISTS comment_images_asset_idx ON comment_images(asset_id,comment_id);
CREATE INDEX IF NOT EXISTS comments_discussion_idx ON comments(class_id,target_kind,item_id,created_at,id);
CREATE INDEX IF NOT EXISTS comments_parent_idx ON comments(parent_id) WHERE parent_id IS NOT NULL;
