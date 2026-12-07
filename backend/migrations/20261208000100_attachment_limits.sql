ALTER TABLE classes ADD COLUMN attachment_max_mib integer CHECK (attachment_max_mib BETWEEN 1 AND 8192);
