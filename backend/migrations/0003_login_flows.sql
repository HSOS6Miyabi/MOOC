CREATE TABLE login_flows (nonce text PRIMARY KEY, service_url text NOT NULL, expires_at timestamptz NOT NULL);
