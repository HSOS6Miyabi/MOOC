CREATE TABLE managed_template_versions (
    family text NOT NULL CHECK (family IN ('prompt','mail')),
    category text NOT NULL,
    version integer NOT NULL CHECK (version > 0),
    name text NOT NULL,
    subject text NOT NULL DEFAULT '',
    body text NOT NULL,
    created_by uuid REFERENCES users(id) ON DELETE SET NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (family,category,version)
);
CREATE TABLE managed_template_active (
    family text NOT NULL,
    category text NOT NULL,
    version integer NOT NULL,
    PRIMARY KEY (family,category),
    FOREIGN KEY (family,category,version) REFERENCES managed_template_versions(family,category,version)
);
