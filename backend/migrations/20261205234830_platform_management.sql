CREATE TABLE class_grade_rules (
 class_id uuid PRIMARY KEY REFERENCES classes(id) ON DELETE CASCADE,
 rules jsonb NOT NULL,
 updated_by uuid NOT NULL REFERENCES users(id),
 updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE site_announcements (
 id uuid PRIMARY KEY,
 author_id uuid NOT NULL REFERENCES users(id),
 title text NOT NULL,
 body text NOT NULL,
 audience jsonb NOT NULL,
 send_email boolean NOT NULL DEFAULT false,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE user_notifications (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 announcement_id uuid REFERENCES site_announcements(id) ON DELETE CASCADE,
 event_key text NOT NULL,
 kind text NOT NULL,
 title text NOT NULL,
 body text NOT NULL,
 class_id uuid,
 created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz,
 email_status text NOT NULL DEFAULT 'disabled' CHECK (email_status IN ('disabled','pending','sending','sent','failed','skipped')),
 email_attempts integer NOT NULL DEFAULT 0,
 email_available_at timestamptz NOT NULL DEFAULT now(),
 email_lease uuid,
 UNIQUE(user_id,event_key)
);
CREATE INDEX user_notifications_inbox ON user_notifications(user_id,id DESC);
CREATE INDEX user_notifications_unread ON user_notifications(user_id) WHERE read_at IS NULL;
CREATE INDEX user_notifications_mail_queue ON user_notifications(email_available_at,id) WHERE email_status IN ('pending','sending');

CREATE FUNCTION skip_disabled_notification_recipient() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM users WHERE id=NEW.user_id AND enabled) THEN RETURN NULL; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER skip_disabled_notification_recipient BEFORE INSERT ON user_notifications
 FOR EACH ROW EXECUTE FUNCTION skip_disabled_notification_recipient();

CREATE FUNCTION notification_email_status() RETURNS text LANGUAGE sql STABLE AS $$
 SELECT CASE WHEN EXISTS(SELECT 1 FROM system_settings WHERE key='smtp' AND value->'enabled'='true'::jsonb) THEN 'pending' ELSE 'disabled' END
$$;

CREATE FUNCTION notify_membership_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='UPDATE' THEN
  IF OLD.status=NEW.status AND OLD.role=NEW.role THEN RETURN NEW; END IF;
 END IF;
 INSERT INTO user_notifications(user_id,event_key,kind,title,body,class_id,email_status)
 SELECT NEW.user_id,'member:'||NEW.class_id||':'||NEW.user_id||':'||gen_random_uuid(),'membership',
 CASE NEW.status WHEN 'active' THEN '教学班成员资格已生效' WHEN 'pending' THEN '入班申请待审核' ELSE '教学班成员资格已变更' END,
 '教学班：'||name,NEW.class_id,notification_email_status()
 FROM classes WHERE id=NEW.class_id;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_membership_change AFTER INSERT OR UPDATE OF role,status ON members
 FOR EACH ROW EXECUTE FUNCTION notify_membership_change();

CREATE FUNCTION notify_assessment_publication() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT NEW.published OR NEW.deleted THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.published AND NOT OLD.deleted THEN RETURN NEW; END IF;
 END IF;
 INSERT INTO user_notifications(user_id,event_key,kind,title,body,class_id,email_status)
 SELECT m.user_id,'assessment:'||NEW.id,'assessment','新的教学考核已发布',NEW.title,NEW.class_id,notification_email_status()
 FROM members m WHERE m.class_id=NEW.class_id AND m.status='active' AND m.role='student'
 ON CONFLICT(user_id,event_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_assessment_publication AFTER INSERT OR UPDATE OF published,deleted ON assessments
 FOR EACH ROW EXECUTE FUNCTION notify_assessment_publication();

CREATE FUNCTION notify_attempt_grade() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status<>'graded' OR NEW.score IS NULL THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
  IF OLD.status='graded' AND OLD.score IS NOT DISTINCT FROM NEW.score AND OLD.grading_revision=NEW.grading_revision THEN RETURN NEW; END IF;
 END IF;
 INSERT INTO user_notifications(user_id,event_key,kind,title,body,class_id,email_status)
 SELECT NEW.user_id,'grade:'||NEW.id||':'||gen_random_uuid(),'grade','考核成绩已更新',
 '请登录系统查看考核评分状态。',class_id,notification_email_status()
 FROM assessments WHERE id=NEW.assessment_id AND NOT deleted;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_attempt_grade AFTER INSERT OR UPDATE OF status,score,grading_revision ON attempts
 FOR EACH ROW EXECUTE FUNCTION notify_attempt_grade();

CREATE FUNCTION notify_discussion_reply() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.parent_id IS NULL OR NEW.deleted THEN RETURN NEW; END IF;
 INSERT INTO user_notifications(user_id,event_key,kind,title,body,class_id,email_status)
 SELECT p.author_id,'reply:'||NEW.id,'discussion','讨论收到新回复',
 '请登录教学班查看回复。',NEW.class_id,notification_email_status()
 FROM comments p JOIN members m ON m.class_id=NEW.class_id AND m.user_id=p.author_id AND m.status='active'
 WHERE p.id=NEW.parent_id AND p.class_id=NEW.class_id AND p.author_id<>NEW.author_id AND NOT p.deleted
 ON CONFLICT(user_id,event_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_discussion_reply AFTER INSERT ON comments
 FOR EACH ROW EXECUTE FUNCTION notify_discussion_reply();

CREATE FUNCTION notify_learning_intervention() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF btrim(NEW.student_message)='' THEN RETURN NEW; END IF;
 INSERT INTO user_notifications(user_id,event_key,kind,title,body,class_id,email_status)
 SELECT a.student_id,'learning:'||NEW.id,'learning','收到学情辅导通知',
 '请登录教学班查看教师的辅导通知。',a.class_id,notification_email_status()
 FROM learning_alerts a JOIN members m ON m.class_id=a.class_id AND m.user_id=a.student_id AND m.status='active'
 WHERE a.id=NEW.alert_id
 ON CONFLICT(user_id,event_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE TRIGGER notify_learning_intervention AFTER INSERT ON learning_interventions
 FOR EACH ROW EXECUTE FUNCTION notify_learning_intervention();
