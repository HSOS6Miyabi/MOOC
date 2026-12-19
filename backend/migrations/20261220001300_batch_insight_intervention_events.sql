-- Coalesce intervention fan-out before publishing any site events. A class scan
-- may open/recover thousands of alerts at once; PostgreSQL coalesces duplicate
-- NOTIFY messages at commit, but not repeated class membership scans or calls.
DROP TRIGGER smartcourse_views_intervention ON learning_interventions;

CREATE FUNCTION smartcourse_signal_intervention_statement() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
    affected uuid[];
BEGIN
    IF TG_OP = 'INSERT' THEN
        affected := ARRAY(
            SELECT DISTINCT a.class_id FROM new_interventions n
            JOIN learning_alerts a ON a.id=n.alert_id
        );
    ELSIF TG_OP = 'DELETE' THEN
        affected := ARRAY(
            SELECT DISTINCT a.class_id FROM old_interventions o
            JOIN learning_alerts a ON a.id=o.alert_id
        );
    ELSE
        -- Transition tables cannot use UPDATE OF. Preserve the old visible
        -- field comparison and notify both classes if an intervention moves.
        affected := ARRAY(
            SELECT DISTINCT a.class_id
            FROM old_interventions o FULL JOIN new_interventions n USING(id)
            CROSS JOIN LATERAL (VALUES (o.alert_id), (n.alert_id)) AS changed(alert_id)
            JOIN learning_alerts a ON a.id=changed.alert_id
            WHERE ROW(o.alert_id,o.actor_id,o.student_message)
               IS DISTINCT FROM ROW(n.alert_id,n.actor_id,n.student_message)
        );
    END IF;
    PERFORM smartcourse_signal_scope('insights',class_id),
            smartcourse_workspace_class_change(class_id,TRUE)
      FROM unnest(affected) AS changed(class_id);
    RETURN NULL;
END $$;

CREATE TRIGGER smartcourse_views_intervention_insert
AFTER INSERT ON learning_interventions REFERENCING NEW TABLE AS new_interventions
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_intervention_statement();
CREATE TRIGGER smartcourse_views_intervention_update
AFTER UPDATE ON learning_interventions
REFERENCING OLD TABLE AS old_interventions NEW TABLE AS new_interventions
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_intervention_statement();
CREATE TRIGGER smartcourse_views_intervention_delete
AFTER DELETE ON learning_interventions REFERENCING OLD TABLE AS old_interventions
FOR EACH STATEMENT EXECUTE FUNCTION smartcourse_signal_intervention_statement();
