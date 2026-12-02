ALTER TABLE items ADD COLUMN content_revision integer NOT NULL DEFAULT 1;
UPDATE items SET content_revision=revision;
