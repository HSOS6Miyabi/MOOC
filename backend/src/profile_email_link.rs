// Isolated source candidate: wire into profile_completion only after review.
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hmac::{Hmac, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;

const PURPOSE: &[u8] = b"SmartCourse:profile-email-verification:v1\0";
const LIFETIME_SECONDS: i64 = 24 * 60 * 60;
const MAX_CLOCK_SKEW_SECONDS: i64 = 30;
const MAX_TOKEN_BYTES: usize = 2048;

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Claims {
    audience: String,
    account: Uuid,
    revision: i32,
    email: String,
    issued_at: i64,
    expires_at: i64,
}

pub(crate) fn issue(
    key: &[u8; 32],
    audience: &str,
    account: Uuid,
    revision: i32,
    email: &str,
    now: i64,
) -> Option<String> {
    if revision < 0 || audience.is_empty() || email.is_empty() {
        return None;
    }
    let payload = serde_json::to_vec(&Claims {
        audience: audience.to_owned(),
        account,
        revision,
        email: email.to_owned(),
        issued_at: now,
        expires_at: now.checked_add(LIFETIME_SECONDS)?,
    })
    .ok()?;
    let mut auth = Hmac::<Sha256>::new_from_slice(key).ok()?;
    auth.update(PURPOSE);
    auth.update(&payload);
    let token = format!(
        "{}.{}",
        URL_SAFE_NO_PAD.encode(payload),
        URL_SAFE_NO_PAD.encode(auth.finalize().into_bytes())
    );
    (token.len() <= MAX_TOKEN_BYTES).then_some(token)
}

pub(crate) fn verify(
    key: &[u8; 32],
    audience: &str,
    account: Uuid,
    revision: i32,
    email: &str,
    now: i64,
    token: &str,
) -> bool {
    let Some(claims) = authenticated_claims(key, token) else {
        return false;
    };
    claims.account == account
        && claims.revision == revision
        && revision >= 0
        && claims.email == email
        && claims.audience == audience
        && claims.issued_at <= now.saturating_add(MAX_CLOCK_SKEW_SECONDS)
        && claims.issued_at.checked_add(LIFETIME_SECONDS) == Some(claims.expires_at)
        && claims.expires_at > now
}

fn authenticated_claims(key: &[u8; 32], token: &str) -> Option<Claims> {
    if token.len() > MAX_TOKEN_BYTES {
        return None;
    }
    let (payload, tag) = token.split_once('.')?;
    let payload = URL_SAFE_NO_PAD.decode(payload).ok()?;
    let tag = URL_SAFE_NO_PAD.decode(tag).ok()?;
    let mut auth = Hmac::<Sha256>::new_from_slice(key).ok()?;
    auth.update(PURPOSE);
    auth.update(&payload);
    auth.verify_slice(&tag).ok()?;
    serde_json::from_slice(&payload).ok()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_distinct_purpose_does_not_authenticate_as_profile_email() {
        let key = [9; 32];
        let audience = "https://sc.example.test";
        let account = Uuid::from_u128(2);
        let email = "a@example.test";
        let now = 1_800_000_000;
        let token = issue(&key, audience, account, 1, email, now).unwrap();
        let (payload, _) = token.split_once('.').unwrap();
        let decoded = URL_SAFE_NO_PAD.decode(payload).unwrap();
        let mut auth = Hmac::<Sha256>::new_from_slice(&key).unwrap();
        auth.update(b"SmartCourse:an-unrelated-purpose:v1\0");
        auth.update(&decoded);
        let unrelated = format!(
            "{}.{}",
            payload,
            URL_SAFE_NO_PAD.encode(auth.finalize().into_bytes())
        );
        assert!(!verify(&key, audience, account, 1, email, now, &unrelated));
    }

    #[test]
    fn signed_link_has_audience_account_address_revision_and_expiry() {
        let key = [7; 32];
        let audience = "https://sc.example.test";
        let account = Uuid::from_u128(1);
        let email = "new@example.test";
        let now = 1_800_000_000;
        let token = issue(&key, audience, account, 7, email, now).unwrap();
        assert!(verify(&key, audience, account, 7, email, now, &token));
        assert!(!verify(&[8; 32], audience, account, 7, email, now, &token));
        assert!(!verify(
            &key,
            "https://other.example.test",
            account,
            7,
            email,
            now,
            &token
        ));
        assert!(!verify(&key, audience, Uuid::nil(), 7, email, now, &token));
        assert!(!verify(&key, audience, account, 8, email, now, &token));
        assert!(!verify(
            &key,
            audience,
            account,
            7,
            "other@example.test",
            now,
            &token
        ));
        assert!(!verify(&key, audience, account, 7, email, now - 31, &token));
        assert!(!verify(
            &key,
            audience,
            account,
            7,
            email,
            now + LIFETIME_SECONDS,
            &token
        ));
        assert!(!verify(
            &key,
            audience,
            account,
            7,
            email,
            now,
            &(token + ".")
        ));
        assert!(!verify(
            &key,
            audience,
            account,
            7,
            email,
            now,
            &"a".repeat(2049)
        ));
    }
}
