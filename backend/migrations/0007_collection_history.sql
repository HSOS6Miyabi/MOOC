ALTER TABLE collections ADD COLUMN deleted boolean NOT NULL DEFAULT false;
ALTER TABLE item_revisions ADD COLUMN snapshot jsonb;
UPDATE item_revisions r SET snapshot=to_jsonb(i)-'body_html' FROM items i WHERE i.id=r.item_id AND i.revision=r.revision;
