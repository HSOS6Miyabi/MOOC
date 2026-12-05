CREATE TABLE asset_subtitle_text (
    asset_id uuid PRIMARY KEY REFERENCES assets(id) ON DELETE CASCADE,
    content text NOT NULL CHECK (octet_length(content) <= 5242880)
);
