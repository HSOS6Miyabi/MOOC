CREATE INDEX IF NOT EXISTS class_insight_settings_due_idx
    ON class_insight_settings(last_scan_at NULLS FIRST,class_id) WHERE enabled;
CREATE INDEX IF NOT EXISTS learning_profile_snapshots_class_day_idx
    ON learning_profile_snapshots(class_id,day);
CREATE INDEX IF NOT EXISTS learning_interventions_student_message_idx
    ON learning_interventions(alert_id,created_at DESC,id DESC) WHERE student_message<>'';
