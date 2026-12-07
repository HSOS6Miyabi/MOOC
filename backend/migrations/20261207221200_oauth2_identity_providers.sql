ALTER TABLE identity_providers DROP CONSTRAINT identity_providers_protocol_check;
ALTER TABLE identity_providers ADD CONSTRAINT identity_providers_protocol_check
    CHECK (protocol IN ('ldap','oidc','saml','oauth2'));
