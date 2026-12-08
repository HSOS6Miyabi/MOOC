CREATE INDEX user_notifications_unread_inbox ON user_notifications(user_id,id DESC) WHERE read_at IS NULL;
DROP INDEX user_notifications_unread;
