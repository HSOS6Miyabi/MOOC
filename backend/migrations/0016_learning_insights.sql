ALTER TABLE members ADD COLUMN joined_at timestamptz NOT NULL DEFAULT now();
CREATE FUNCTION reset_member_joined_at() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status='active' AND NEW.role='student' AND (OLD.status <> 'active' OR OLD.role <> 'student') THEN
   NEW.joined_at := now();
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER member_rejoined BEFORE UPDATE ON members FOR EACH ROW EXECUTE FUNCTION reset_member_joined_at();
ALTER TABLE items ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
UPDATE items i SET created_at=c.created_at FROM collections c WHERE i.collection_id=c.id;
ALTER TABLE class_collections ADD COLUMN linked_at timestamptz NOT NULL DEFAULT now();
UPDATE class_collections cc SET linked_at=GREATEST(c.created_at,cl.created_at) FROM collections c,classes cl WHERE cc.collection_id=c.id AND cc.class_id=cl.id;
CREATE TABLE class_insight_settings (
 class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
 enabled boolean NOT NULL DEFAULT false,
 rules jsonb NOT NULL,
 last_scan_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE learning_alerts (
 id uuid PRIMARY KEY,
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 kind text NOT NULL CHECK(kind IN ('inactivity','completion','activity','grade','missed','topic')),
 severity text NOT NULL CHECK(severity IN ('moderate','high')),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','in_progress','resolved','dismissed')),
 reason jsonb NOT NULL,
 initial_profile jsonb NOT NULL,
 latest_profile jsonb NOT NULL,
 opened_at timestamptz NOT NULL DEFAULT now(),
 due_at timestamptz NOT NULL,
 responded_at timestamptz,
 cleared_at timestamptz,
 acknowledged_at timestamptz,
 closed_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX learning_alert_active_condition ON learning_alerts(class_id,student_id,kind) WHERE cleared_at IS NULL;
CREATE INDEX learning_alert_class ON learning_alerts(class_id,status,opened_at DESC);
CREATE TABLE learning_interventions (
 id uuid PRIMARY KEY,
 alert_id uuid NOT NULL REFERENCES learning_alerts(id) ON DELETE CASCADE,
 actor_id uuid REFERENCES users(id) ON DELETE SET NULL,
 action text NOT NULL CHECK(action IN ('opened','recovered','start','record','resolve','dismiss','acknowledge')),
 note text NOT NULL DEFAULT '',
 student_message text NOT NULL DEFAULT '',
 profile jsonb NOT NULL DEFAULT '{}',
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX learning_intervention_history ON learning_interventions(alert_id,created_at);
CREATE TABLE learning_profile_snapshots (
 class_id uuid NOT NULL REFERENCES classes(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 day date NOT NULL,
 profile jsonb NOT NULL,
 PRIMARY KEY(class_id,student_id,day)
);
CREATE INDEX learning_event_class_time ON learning_events(class_id,created_at);
CREATE INDEX learning_comments_class_time ON comments(class_id,created_at);
