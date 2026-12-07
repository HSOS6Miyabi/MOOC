ALTER TABLE uploads ADD COLUMN discussion_class_id uuid REFERENCES classes(id) ON DELETE CASCADE;
ALTER TABLE storage_uploads ADD COLUMN discussion_class_id uuid REFERENCES classes(id) ON DELETE CASCADE;
