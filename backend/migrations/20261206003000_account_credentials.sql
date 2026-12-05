CREATE TABLE local_credentials (
    login_name text PRIMARY KEY CHECK (char_length(login_name) BETWEEN 1 AND 80),
    user_id uuid NOT NULL REFERENCES users(id),
    password_hash text NOT NULL,
    failed_attempts integer NOT NULL DEFAULT 0,
    locked_until timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX local_credentials_user ON local_credentials(user_id);
CREATE TABLE identity_aliases (
    account_name text PRIMARY KEY,
    identity_source text NOT NULL,
    user_id uuid NOT NULL REFERENCES users(id)
);
CREATE INDEX identity_aliases_user ON identity_aliases(user_id);

CREATE TABLE identity_providers (
    id uuid PRIMARY KEY,
    protocol text NOT NULL CHECK(protocol IN ('ldap','oidc','saml')),
    label text NOT NULL,
    enabled boolean NOT NULL DEFAULT false,
    settings jsonb NOT NULL DEFAULT '{}',
    revision uuid NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE oidc_login_flows (
    state text PRIMARY KEY,
    provider_id uuid NOT NULL REFERENCES identity_providers(id) ON DELETE CASCADE,
    revision uuid NOT NULL,
    verifier text NOT NULL,
    nonce text NOT NULL,
    return_to text NOT NULL DEFAULT '/',
    expires_at timestamptz NOT NULL
);
CREATE INDEX oidc_login_expiry ON oidc_login_flows(expires_at);
