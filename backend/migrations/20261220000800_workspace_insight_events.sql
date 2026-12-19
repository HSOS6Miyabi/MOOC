-- Scoped invalidations for Workspace and Learning Insights. Only scope UUIDs
-- cross LISTEN/NOTIFY; the Rust handlers re-authorize and compare visible data.
CREATE FUNCTION smartcourse_workspace_class_change(p_class uuid, p_students boolean) RETURNS void
LANGUAGE plpgsql AS $$
BEGIN
    PERFORM smartcourse_signal_scope('workspace', recipient)
    FROM (
        SELECT m.user_id AS recipient FROM members m
         WHERE m.class_id=p_class AND m.status='active' AND (p_students OR m.role<>'student')
        UNION
        SELECT u.id FROM users u WHERE p_class IS NOT NULL AND u.platform_role='admin' AND u.enabled
    ) targets;
END $$;

-- Read only actual database UUID columns, not strings supplied by clients.
CREATE FUNCTION smartcourse_view_classes(data jsonb, reference text) RETURNS SETOF uuid
LANGUAGE plpgsql STABLE AS $$
BEGIN
    IF data IS NULL THEN RETURN; END IF;
    CASE reference
        WHEN 'class' THEN RETURN NEXT (data->>'class_id')::uuid;
        WHEN 'class_pk' THEN RETURN NEXT (data->>'id')::uuid;
        WHEN 'assessment' THEN
            RETURN QUERY SELECT a.class_id FROM assessments a WHERE a.id=(data->>'assessment_id')::uuid;
        WHEN 'secure_policy' THEN
            RETURN QUERY SELECT a.class_id
              FROM secure_exams s JOIN assessments a ON a.id=s.assessment_id
              WHERE s.id=(data->>'policy_id')::uuid;
        WHEN 'alert' THEN
            RETURN QUERY SELECT a.class_id FROM learning_alerts a WHERE a.id=(data->>'alert_id')::uuid;
        WHEN 'attendance' THEN
            RETURN QUERY SELECT a.class_id FROM attendance_sessions a WHERE a.id=(data->>'attendance_id')::uuid;
        WHEN 'collection' THEN
            RETURN QUERY SELECT c.class_id FROM class_collections c WHERE c.collection_id=(data->>'collection_id')::uuid;
        WHEN 'collection_pk' THEN
            RETURN QUERY SELECT c.class_id FROM class_collections c WHERE c.collection_id=(data->>'id')::uuid;
        WHEN 'member_profile' THEN
            RETURN QUERY SELECT m.class_id FROM members m WHERE m.user_id=(data->>'id')::uuid AND m.status='active';
        ELSE RAISE EXCEPTION 'Unexpected event scope reference: %', reference;
    END CASE;
    RETURN;
END $$;

-- TG_ARGV: reference; workspace fan-out; optional affected user field;
-- optional comma-separated update comparison fields. Always coalesce old/new
-- class IDs so a write does not send redundant notifications to the same class.
CREATE FUNCTION smartcourse_signal_workspace_insights() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
    previous_data jsonb;
    current_data jsonb;
    scope_class uuid;
    target_user uuid;
BEGIN
    IF TG_OP <> 'INSERT' THEN previous_data := to_jsonb(OLD); END IF;
    IF TG_OP <> 'DELETE' THEN current_data := to_jsonb(NEW); END IF;
    IF TG_OP='UPDATE' AND NULLIF(TG_ARGV[3],'') IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM unnest(string_to_array(TG_ARGV[3],',')) AS field(name)
         WHERE previous_data->field.name IS DISTINCT FROM current_data->field.name
    ) THEN
        RETURN NULL;
    END IF;
    IF TG_TABLE_NAME='audit_log'
       AND COALESCE(previous_data->>'action','') <> 'manual_grade'
       AND COALESCE(current_data->>'action','') <> 'manual_grade' THEN
        RETURN NULL;
    END IF;
    IF NULLIF(TG_ARGV[2],'') IS NOT NULL THEN
        FOR target_user IN
            SELECT DISTINCT id FROM (
                VALUES ((previous_data->>TG_ARGV[2])::uuid), ((current_data->>TG_ARGV[2])::uuid)
            ) AS affected(id) WHERE id IS NOT NULL
        LOOP
            PERFORM smartcourse_signal_scope('workspace', target_user);
        END LOOP;
    END IF;
    FOR scope_class IN
        SELECT id FROM smartcourse_view_classes(previous_data,TG_ARGV[0]) AS old_scope(id) WHERE id IS NOT NULL
        UNION
        SELECT id FROM smartcourse_view_classes(current_data,TG_ARGV[0]) AS new_scope(id) WHERE id IS NOT NULL
    LOOP
        PERFORM smartcourse_signal_scope('insights', scope_class);
        IF TG_ARGV[1]='all' THEN
            PERFORM smartcourse_workspace_class_change(scope_class,TRUE);
        ELSIF TG_ARGV[1]='staff' THEN
            PERFORM smartcourse_workspace_class_change(scope_class,FALSE);
        END IF;
    END LOOP;
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_views_class AFTER INSERT OR DELETE OR UPDATE OF id,owner_id,name,description,archived,deleted_at
ON classes FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class_pk','all','','id,owner_id,name,description,archived,deleted_at');
CREATE TRIGGER smartcourse_views_member AFTER INSERT OR DELETE OR UPDATE OF class_id,user_id,role,status,joined_at
ON members FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','staff','user_id','class_id,user_id,role,status,joined_at');
CREATE TRIGGER smartcourse_views_assessment AFTER INSERT OR DELETE OR UPDATE OF id,class_id,title,mode,published,deleted,config,questions
ON assessments FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','all','','id,class_id,title,mode,published,deleted,config,questions');
-- An autosaved answer, rewritten session token, or heartbeat is not a task or
-- insight change; target only the actual submission/grade/deadline fields.
CREATE TRIGGER smartcourse_views_attempt AFTER INSERT OR DELETE OR UPDATE OF assessment_id,user_id,status,deadline,submitted_at,score,grading
ON attempts FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'assessment','staff','user_id','assessment_id,user_id,status,deadline,submitted_at,score,grading');
CREATE TRIGGER smartcourse_views_secure_exam AFTER INSERT OR DELETE OR UPDATE OF id,assessment_id,enabled,starts_at,ends_at
ON secure_exams FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'assessment','all','','id,assessment_id,enabled,starts_at,ends_at');
CREATE TRIGGER smartcourse_views_secure_roster AFTER INSERT OR DELETE OR UPDATE OF policy_id,user_id
ON secure_exam_participants FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'secure_policy','staff','user_id','policy_id,user_id');
CREATE TRIGGER smartcourse_views_evaluation AFTER INSERT OR DELETE OR UPDATE OF assessment_id,state
ON evaluation_policies FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'assessment','all','','assessment_id,state');
CREATE TRIGGER smartcourse_views_insight_settings AFTER INSERT OR DELETE OR UPDATE OF class_id,enabled,rules,last_scan_at
ON class_insight_settings FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','class_id,enabled,rules,last_scan_at');
CREATE TRIGGER smartcourse_views_alert AFTER INSERT OR DELETE OR UPDATE OF class_id,student_id,status,severity,reason,opened_at,due_at,responded_at,cleared_at,acknowledged_at
ON learning_alerts FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','staff','student_id','class_id,student_id,status,severity,reason,opened_at,due_at,responded_at,cleared_at,acknowledged_at');
CREATE TRIGGER smartcourse_views_intervention AFTER INSERT OR DELETE OR UPDATE OF alert_id,actor_id,student_message
ON learning_interventions FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'alert','all','','alert_id,actor_id,student_message');
CREATE TRIGGER smartcourse_views_profiles AFTER INSERT OR DELETE OR UPDATE OF class_id,student_id,day,profile
ON learning_profile_snapshots FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','class_id,student_id,day,profile');
CREATE TRIGGER smartcourse_views_user_profile AFTER UPDATE OF display_name,username,student_no,avatar_asset_id
ON users FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'member_profile','none','','display_name,username,student_no,avatar_asset_id');
CREATE TRIGGER smartcourse_views_class_collection AFTER INSERT OR DELETE OR UPDATE
ON class_collections FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','');
CREATE TRIGGER smartcourse_views_collection AFTER INSERT OR DELETE OR UPDATE
ON collections FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'collection_pk','none','','id,owner_id,name,kind,published,deleted');
CREATE TRIGGER smartcourse_views_item AFTER INSERT OR DELETE OR UPDATE
ON items FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'collection','none','','id,collection_id,revision,deleted,created_at');
CREATE TRIGGER smartcourse_views_progress AFTER INSERT OR DELETE OR UPDATE OF class_id,user_id,item_id,revision,completed
ON progress FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','class_id,user_id,item_id,revision,completed');
CREATE TRIGGER smartcourse_views_learning_event AFTER INSERT OR DELETE OR UPDATE
ON learning_events FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','');
CREATE TRIGGER smartcourse_views_comment AFTER INSERT OR DELETE OR UPDATE OF class_id,author_id,deleted,created_at
ON comments FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','class_id,author_id,deleted,created_at');
CREATE TRIGGER smartcourse_views_attendance AFTER INSERT OR DELETE OR UPDATE
ON attendance_sessions FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','');
CREATE TRIGGER smartcourse_views_attendance_record AFTER INSERT OR DELETE OR UPDATE
ON attendance_records FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'attendance','none','','');
CREATE TRIGGER smartcourse_views_manual_grade AFTER INSERT OR DELETE OR UPDATE OF class_id,actor_id,action,created_at
ON audit_log FOR EACH ROW EXECUTE FUNCTION smartcourse_signal_workspace_insights(
    'class','none','','class_id,actor_id,action,created_at');
