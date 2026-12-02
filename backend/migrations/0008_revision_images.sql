CREATE TABLE item_revision_images (
    item_id uuid NOT NULL,
    revision integer NOT NULL,
    asset_id uuid NOT NULL REFERENCES assets(id),
    PRIMARY KEY(item_id,revision,asset_id),
    FOREIGN KEY(item_id,revision) REFERENCES item_revisions(item_id,revision) ON DELETE CASCADE
);
INSERT INTO item_revision_images(item_id,revision,asset_id)
SELECT i.id,i.revision,x.asset_id FROM items i JOIN item_images x ON x.item_id=i.id;
CREATE INDEX revision_images_asset ON item_revision_images(asset_id);
