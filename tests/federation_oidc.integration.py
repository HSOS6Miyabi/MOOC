"""Verify federated login, identity isolation, email completion and SMTP verification."""
import base64
import hashlib
import hmac
import http.client
import http.server
import json
import os
import re
import secrets
import socket
import ssl
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request

ROOT = sys.argv[1].rstrip("/")
CA, CERT, KEY = sys.argv[2:5]
ISSUER = "https://localhost:18421"
ORIGIN = "http://localhost:5173"
CLIENT = "school+client"
SECRET = "fixture:secret & value"
CODES = {}
OAUTH_TOKENS = {}
OAUTH_PROFILE = {"login": "oauth-user-a", "name": "Shared OAuth name"}
checks = 0


def check(value, label):
    global checks
    assert value, label
    checks += 1
    print("PASS", label, flush=True)


def b64(data):
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def encode_json(data):
    return b64(json.dumps(data, separators=(",", ":")).encode())


modulus = subprocess.check_output(["openssl", "rsa", "-in", KEY, "-noout", "-modulus"], text=True).strip().split("=")[1]
JWKS = {"keys": [{"kty": "RSA", "kid": "fixture", "alg": "RS256", "use": "sig", "n": b64(bytes.fromhex(modulus)), "e": "AQAB"}]}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


opener = urllib.request.build_opener(NoRedirect(), urllib.request.HTTPSHandler(context=ssl.create_default_context(cafile=CA)))


def call(url, method="GET", body=None, cookie=None, expected=200, *, origin=ORIGIN):
    headers = {"Origin": origin}
    if cookie:
        headers["Cookie"] = cookie
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode()
    try:
        response = opener.open(urllib.request.Request(url, data=data, method=method, headers=headers), timeout=25)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        raw = response.read()
        check(response.status == expected, f"{method} {urllib.parse.urlsplit(url).path}: {response.status} (expected {expected})" + (f": {raw[:300]!r}" if response.status != expected else ""))
        return response.headers, json.loads(raw) if raw and response.headers.get("Content-Type", "").startswith("application/json") else raw


def split_cookie_call(url, method, cookie, expected):
    parsed = urllib.parse.urlsplit(url)
    connection = (http.client.HTTPSConnection(parsed.hostname, parsed.port, timeout=25,
                                               context=ssl.create_default_context(cafile=CA))
                  if parsed.scheme == "https" else
                  http.client.HTTPConnection(parsed.hostname, parsed.port, timeout=25))
    try:
        connection.putrequest(method, parsed.path + ("?" + parsed.query if parsed.query else ""))
        connection.putheader("Origin", ORIGIN)
        connection.putheader("Cookie", "theme=light")
        connection.putheader("Cookie", cookie)
        connection.endheaders()
        response = connection.getresponse()
        response.read()
        check(response.status == expected, f"{method} {parsed.path} with split cookies: {response.status}")
        return response.headers
    finally:
        connection.close()


def api(path, method="GET", body=None, cookie=None, expected=200):
    return call(ROOT + "/api/v1" + path, method, body, cookie, expected)


class Issuer(http.server.BaseHTTPRequestHandler):
    def reply(self, data, status=200):
        raw = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        url = urllib.parse.urlsplit(self.path)
        realm, _, endpoint = url.path.lstrip("/").partition("/")
        issuer = ISSUER + "/" + realm
        if endpoint == ".well-known/openid-configuration":
            self.reply({"issuer": issuer, "authorization_endpoint": issuer + "/authorize",
                        "token_endpoint": issuer + "/token", "jwks_uri": issuer + "/keys",
                        "id_token_signing_alg_values_supported": ["RS256"], "code_challenge_methods_supported": ["S256"]})
        elif endpoint == "keys":
            self.reply(JWKS)
        elif endpoint == "userinfo" and realm in ("oauth", "oauth-post", "oauth-invalid"):
            token = self.headers.get("Authorization", "").removeprefix("Bearer ")
            profile = OAUTH_TOKENS.get(token)
            self.reply(profile if profile is not None else {"error": "invalid_token"},
                       200 if profile is not None else 401)
        elif endpoint == "authorize":
            q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
            assert q["client_id"] == CLIENT and q["response_type"] == "code" and q["code_challenge_method"] == "S256"
            if realm == "broker":
                assert q["kc_idp_hint"] == "school-saml"
            else:
                assert "kc_idp_hint" not in q
            if realm.startswith("oauth"):
                assert q["scope"] == "profile" and "nonce" not in q
                assert q["tenant"] == "school"
            code = secrets.token_urlsafe(24)
            CODES[code] = (realm, q)
            self.send_response(303)
            self.send_header("Location", q["redirect_uri"] + "?" + urllib.parse.urlencode({"state": q["state"], "code": code}))
            self.end_headers()
        else:
            self.reply({}, 404)

    def do_POST(self):
        realm, _, endpoint = self.path.lstrip("/").partition("/")
        q = {k: v[0] for k, v in urllib.parse.parse_qs(self.rfile.read(int(self.headers["Content-Length"])).decode()).items()}
        if endpoint != "token" or q.get("code") not in CODES:
            self.reply({"error": "invalid_grant"}, 400)
            return
        actual, original = CODES.pop(q["code"])
        try:
            assert realm == actual and q["grant_type"] == "authorization_code"
            assert q["redirect_uri"] == original["redirect_uri"]
            assert b64(hashlib.sha256(q["code_verifier"].encode()).digest()) == original["code_challenge"]
            if realm in ("second", "oauth-post"):
                assert q["client_id"] == CLIENT and q["client_secret"] == SECRET
            else:
                prefix, encoded = self.headers["Authorization"].split(" ", 1)
                left, right = base64.b64decode(encoded).decode().split(":", 1)
                assert prefix == "Basic" and urllib.parse.unquote_plus(left) == CLIENT and urllib.parse.unquote_plus(right) == SECRET
        except (AssertionError, KeyError, ValueError):
            self.reply({"error": "invalid_request"}, 400)
            return
        if realm == "oversized":
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            # Deliberately omit Content-Length; the response must still be bounded.
            try:
                for _ in range(33):
                    self.wfile.write(b" " * 65536)
            except (BrokenPipeError, ConnectionResetError, ssl.SSLError):
                pass
            return
        if realm.startswith("oauth"):
            assert self.headers.get("Accept") == "application/json"
            token = secrets.token_urlsafe(24)
            OAUTH_TOKENS[token] = dict(OAUTH_PROFILE)
            if realm == "oauth-invalid":
                token = " " + token
            self.reply({"access_token": token, "token_type": "Bearer"})
            return
        now = int(time.time())
        claims = {"iss": ISSUER + "/" + realm, "sub": "stable-user-001", "aud": CLIENT,
                  "nonce": original["nonce"], "iat": now, "exp": now + 300,
                  "name": "OIDC integration user", "email": "fixture@example.test", "email_verified": True}
        if realm == "nonce":
            claims["nonce"] = "wrong"
        elif realm == "audience":
            claims["aud"] = "other-client"
        elif realm == "expired":
            claims["exp"] = now - 60
        signed = encode_json({"alg": "RS256", "kid": "fixture"}) + "." + encode_json(claims)
        sig = subprocess.check_output(["openssl", "dgst", "-sha256", "-sign", KEY], input=signed.encode())
        if realm == "signature":
            sig = bytes([sig[0] ^ 1]) + sig[1:]
        self.reply({"id_token": signed + "." + b64(sig), "access_token": "fixture-token", "token_type": "Bearer"})

    def log_message(self, *_):
        pass


def main():
    headers, _ = api("/auth/admin", "POST", {"token": os.environ["ADMIN_TOKEN"]})
    admin = headers["Set-Cookie"].split(";", 1)[0]
    providers = {}
    for realm in ("first", "second", "broker", "nonce", "audience", "expired", "signature", "oversized"):
        settings = {"issuer": ISSUER + "/" + realm, "client_id": CLIENT, "client_secret": SECRET,
                    "token_auth_method": "client_secret_post" if realm == "second" else "client_secret_basic"}
        if realm == "broker":
            settings["idp_hint"] = "school-saml"
        _, source = api("/admin/identity-providers", "POST", {"label": "OIDC " + realm, "protocol": "saml" if realm == "broker" else "oidc", "settings": settings}, admin)
        pid = source["id"]
        providers[realm] = pid
        check("client_secret" not in source["settings"], "client secret excluded from response")
        api(f"/admin/identity-providers/{pid}/test", "POST", {}, admin)
        api(f"/admin/identity-providers/{pid}", "PATCH", {"enabled": True}, admin)

    settings = {"authorization_endpoint": ISSUER + "/oauth/authorize",
                "token_endpoint": ISSUER + "/oauth/token",
                "userinfo_endpoint": ISSUER + "/oauth/userinfo",
                "client_id": CLIENT, "client_secret": SECRET, "scope": "profile",
                "subject_field": "login", "username_field": "login", "name_field": "name"}
    for invalid in (
        {"authorization_endpoint": ISSUER + "/oauth/authorize?%73tate=invalid"},
        {"token_auth_method": False},
        {"token_auth_method": None},
    ):
        api("/admin/identity-providers", "POST",
            {"label": "Invalid OAuth 2.0", "protocol": "oauth2", "settings": {**settings, **invalid}},
            admin, 400)
    settings["authorization_endpoint"] += "?tenant=school"
    _, source = api("/admin/identity-providers", "POST",
                    {"label": "OAuth 2.0 fixture", "protocol": "oauth2", "settings": settings}, admin)
    providers["oauth"] = source["id"]
    check("client_secret" not in source["settings"], "OAuth client secret excluded from response")
    api(f"/admin/identity-providers/{source['id']}/test", "POST", {}, admin)
    api(f"/admin/identity-providers/{source['id']}", "PATCH", {"enabled": True}, admin)

    for realm in ("oauth-post", "oauth-invalid"):
        alternate = {key: value.replace("/oauth/", f"/{realm}/") if isinstance(value, str) else value
                     for key, value in settings.items()}
        if realm == "oauth-post":
            alternate["token_auth_method"] = "client_secret_post"
        _, source = api("/admin/identity-providers", "POST",
                        {"label": realm, "protocol": "oauth2", "settings": alternate}, admin)
        providers[realm] = source["id"]
        api(f"/admin/identity-providers/{source['id']}/test", "POST", {}, admin)
        api(f"/admin/identity-providers/{source['id']}", "PATCH", {"enabled": True}, admin)

    def flow(realm, expected=303, wrong_cookie=False, details=False, split_cookies=False,
             remember_login=None, tamper_remember=False, callback_preference=None):
        pid = providers[realm]
        protocol = "oauth2" if realm.startswith("oauth") else "oidc"
        start = f"/auth/{protocol}/{pid}?return_to=%2F"
        if remember_login is not None:
            start += "&remember_login=" + str(remember_login).lower()
        headers, _ = api(start, expected=303)
        flow_cookie = headers["Set-Cookie"].split(";", 1)[0]
        check("HttpOnly" in headers["Set-Cookie"] and "SameSite=Lax" in headers["Set-Cookie"], "OIDC state cookie protected")
        redirected, _ = call(headers["Location"], expected=303)
        location = urllib.parse.urlsplit(redirected["Location"])
        callback = ROOT + location.path + "?" + location.query
        if tamper_remember:
            # A forged cookie matching a modified preference prefix must still
            # fail the server-recorded exact state lookup. Original row survives.
            pairs = urllib.parse.parse_qsl(location.query, keep_blank_values=True)
            original_state = next(value for key, value in pairs if key == "state")
            assert original_state.startswith("r0_")
            modified_state = "r1_" + original_state[3:]
            altered = urllib.parse.urlencode(
                [(key, modified_state if key == "state" else value) for key, value in pairs])
            call(ROOT + location.path + "?" + altered,
                 cookie=f"smartcourse_{protocol}={modified_state}", expected=403)
        if callback_preference is not None:
            callback += "&remember_login=" + str(callback_preference).lower()
        if wrong_cookie:
            call(callback, cookie=f"smartcourse_{protocol}=wrong", expected=403)
        if split_cookies:
            returned = split_cookie_call(callback, "GET", flow_cookie, expected)
        else:
            returned, _ = call(callback, cookie=flow_cookie, expected=expected)
        call(callback, cookie=flow_cookie, expected=403)
        if expected == 303:
            session_header = returned["Set-Cookie"]
            check(("Max-Age=" in session_header) == (remember_login is not False),
                  "remember preference from start controls session persistence")
            cookie = session_header.split(";", 1)[0]
            _, result = api("/me", cookie=cookie)
            return (cookie, result) if details else result["user"]["id"]
        check(returned.get("Set-Cookie") is None, "invalid token cannot create a session")

    flow("oversized", expected=502)
    first = flow("first", wrong_cookie=True, split_cookies=True)
    check(flow("first") == first, "repeat OIDC login preserves account")
    second = flow("second")
    check(first != second, "equal subjects from separate providers remain independent")
    broker = flow("broker")
    check(broker not in (first, second), "SAML broker uses separate provider identity")
    for realm in ("nonce", "audience", "expired", "signature"):
        flow(realm, expected=403)
    api("/admin/identity-merge", "POST", {"source_id": second, "target_id": first, "confirm": True}, admin)
    oidc_cookie, merged = flow("second", details=True)
    check(merged["user"]["id"] == first, "merged external identity resolves to retained account")
    verify_profile_completion(admin, flow, oidc_cookie)
    verify_local_email_initial_password(flow, providers["oauth"])
    verify_remember_login_policy(flow, providers["oauth"])
    oauth_cookie, oauth_user = flow("oauth-post", details=True, split_cookies=True)
    check(oauth_user["user"]["id"] != first, "OAuth client_secret_post signs in to its own account")
    split_cookie_call(ROOT + "/api/v1/auth/logout", "POST", oauth_cookie, 204)
    api("/me", cookie=oauth_cookie, expected=401)
    flow("oauth-invalid", expected=403)
    api(f"/auth/oidc/{providers['oauth']}", expected=403)
    api(f"/auth/oauth2/{providers['first']}", expected=403)
    api(f"/admin/identity-providers/{providers['first']}", "PATCH", {"enabled": False}, admin)
    api(f"/auth/oidc/{providers['first']}", expected=403)
    for pid in providers.values():
        api(f"/admin/identity-providers/{pid}", "PATCH", {"enabled": False}, admin)
    print(f"PASS {checks} federation and profile completion checks", flush=True)


def verify_local_email_initial_password(flow, provider_id):
    """Actual HTTP/SQL acceptance only in the existing disposable CI fixture."""
    import uuid
    if os.environ.get("GITHUB_ACTIONS") != "true":
        print("SKIP local password/email fixture outside isolated CI", flush=True)
        return
    db = urllib.parse.urlsplit(os.environ["DATABASE_URL"])
    assert (ROOT == "http://127.0.0.1:18303"
            and db.scheme in ("postgres", "postgresql")
            and db.hostname == "127.0.0.1" and db.port == 5432
            and db.path == "/smartcourse" and db.username == "smartcourse"
            and not db.query and not db.fragment), "isolated CI fixture boundary required"
    from integrations_http import sql

    provider = str(uuid.UUID(provider_id))
    nonce = secrets.token_hex(8)
    old_profile = OAUTH_PROFILE["login"]
    password_a = "fixture-password-A-" + nonce
    password_b = "fixture-password-B-" + nonce
    password_new = "fixture-password-new-" + nonce
    email_a = f"password-a-{nonce}@example.test"
    email_b = f"password-b-{nonce}@example.test"
    email_c = f"password-c-{nonce}@example.test"
    legacy_alias = f"legacy-{nonce}@example.test"
    name_a = f"fixture-a-{nonce}"
    name_b = f"fixture-b-{nonce}"

    def account(suffix):
        subject = f"password-fixture-{nonce}-{suffix}"
        expected = f"oidc:{provider}:{b64(subject.encode())}"
        # The random namespace must be demonstrably fresh, never adopted.
        assert sql(f"SELECT count(*) FROM users WHERE username='{expected}'") == "0"
        OAUTH_PROFILE["login"] = subject
        cookie, result = flow("oauth", details=True)
        user = result["user"]
        uid = str(uuid.UUID(user["id"]))
        assert user["username"] == expected
        assert sql(f"SELECT count(*) FROM users WHERE id='{uid}' AND username='{expected}'") == "1"
        return subject, expected, uid, cookie

    def set_email(account_name, uid, address, verified):
        assert address in (email_a, email_b, email_c)
        updates = ("BEGIN; "
                   f"UPDATE users SET email='{address}',email_verified_at=NULL "
                   f"WHERE id='{uid}' AND username='{account_name}' RETURNING id::text; ")
        if verified:
            updates += (f"UPDATE users SET email_verified_at=now() WHERE id='{uid}' "
                        f"AND username='{account_name}' AND email='{address}' RETURNING id::text; ")
        updates += "COMMIT;"
        assert sql(updates).splitlines() == ([uid, uid] if verified else [uid])

    def status(cookie):
        return api("/me/local-credentials", cookie=cookie)[1]

    def initialize(cookie, name, password, expected=200):
        return api("/me/local-credentials/password", "POST",
                   {"mode": "initial", "username": name, "password": password},
                   cookie, expected)

    def login(identifier, password, expected=200, uid=None, remember_login=None):
        body = {"username": identifier, "password": password}
        if remember_login is not None:
            body["remember_login"] = remember_login
        headers, result = api("/auth/local", "POST", body, expected=expected)
        if expected == 200:
            assert result["user"]["id"] == uid
            check(("Max-Age=" in headers["Set-Cookie"]) == (remember_login is not False),
                  "local login shares remember preference")
            return headers["Set-Cookie"].split(";", 1)[0]
        assert headers.get("Set-Cookie") is None
        return None

    try:
        subject_a, account_a, uid_a, cookie_a = account("a")
        set_email(account_a, uid_a, email_a, True)
        first = status(cookie_a)
        check(first["items"] == [] and first["can_set_initial_password"]
              and first["initial_password_state"] == "available", "fresh SSO initial capability")
        initialize(cookie_a, name_a, password_a)
        api("/me", cookie=cookie_a, expected=401)
        login(name_a.upper(), password_a, uid=uid_a, remember_login=False)
        local_a = login(email_a.upper(), password_a, uid=uid_a, remember_login=True)
        check(status(local_a)["initial_password_state"] == "existing", "local alias and unique verified email resolve same account")

        OAUTH_PROFILE["login"] = subject_a
        sso_again, same = flow("oauth", details=True)
        check(same["user"]["id"] == uid_a, "local enrollment never remaps SSO identity")
        initialize(sso_again, "fixture-second-" + nonce, password_a, expected=403)
        api("/me/local-credentials/password", "POST",
            {"username": name_a, "password": password_new}, local_a, 403)
        api("/me/local-credentials/password", "POST",
            {"username": name_a, "current_password": "wrong-fixture-password", "password": password_new},
            local_a, 403)
        api("/me/local-credentials/password", "POST",
            {"username": name_a, "current_password": password_a, "password": password_new}, local_a)
        api("/me", cookie=local_a, expected=401)
        login(email_a, password_a, expected=403)
        login(email_a, password_new, uid=uid_a)

        subject_b, account_b, uid_b, cookie_b = account("b")
        set_email(account_b, uid_b, email_b, True)
        # Only the newly generated fixture's session freshness is adjusted.
        assert sql(f"UPDATE sessions SET primary_authenticated_at=now()-interval '11 minutes' "
                   f"WHERE user_id='{uid_b}' AND login_method='oauth2' AND expires_at>now() "
                   f"RETURNING user_id::text") == uid_b
        stale = status(cookie_b)
        check(not stale["can_set_initial_password"] and stale["initial_password_state"] == "reauth_required",
              "stale primary authentication requires action reauth, not global session expiry")
        initialize(cookie_b, name_b, password_b, expected=400)
        api("/me", cookie=cookie_b)
        OAUTH_PROFILE["login"] = subject_b
        fresh_b, same_b = flow("oauth", details=True)
        check(same_b["user"]["id"] == uid_b, "same SSO after reauthentication")
        initialize(fresh_b, name_a, password_b, expected=400)
        initialize(fresh_b, name_b, password_b)
        set_email(account_b, uid_b, email_b, False)
        login(email_b, password_b, expected=403)
        login(name_b, password_b, uid=uid_b)

        set_email(account_b, uid_b, email_a, True)
        login(email_a, password_new, expected=403)
        login(email_a, password_b, expected=403)
        login(name_a, password_new, uid=uid_a)
        login(name_b, password_b, uid=uid_b)
        # Disabling one verified owner must not silently resolve a collision.
        assert sql(f"UPDATE users SET enabled=false WHERE id='{uid_b}' AND username='{account_b}' RETURNING id::text") == uid_b
        login(email_a, password_new, expected=403)
        assert sql(f"UPDATE users SET enabled=true WHERE id='{uid_b}' AND username='{account_b}' RETURNING id::text") == uid_b
        set_email(account_b, uid_b, email_b, True)

        # Locked credential is shared by its username and verified email lookup.
        assert sql(f"UPDATE local_credentials SET locked_until=now()+interval '10 minutes' "
                   f"WHERE user_id='{uid_a}' AND login_name='{name_a}' RETURNING user_id::text") == uid_a
        login(name_a, password_new, expected=403)
        login(email_a, password_new, expected=403)

        # Fixture-only legacy aliases are seeded without reading a hash out of the DB.
        assert sql(f"INSERT INTO local_credentials(login_name,user_id,password_hash) "
                   f"SELECT '{legacy_alias}',user_id,password_hash FROM local_credentials "
                   f"WHERE user_id='{uid_b}' AND login_name='{name_b}' RETURNING user_id::text") == uid_b
        login(legacy_alias.upper(), password_b, uid=uid_b)
        login(email_b, password_b, expected=403)  # multiple credentials are ambiguous for email-only login
        assert sql(f"INSERT INTO local_credentials(login_name,user_id,password_hash) "
                   f"SELECT '{email_a}',user_id,password_hash FROM local_credentials "
                   f"WHERE user_id='{uid_b}' AND login_name='{name_b}' RETURNING user_id::text") == uid_b
        login(email_a, password_b, expected=403)  # exact legacy alias versus another verified user
        login(name_b, password_b, uid=uid_b)

        # Two competing initial requests using a single new SSO session may create
        # only one password, even if each reached the handler before revocation.
        _, account_c, uid_c, cookie_c = account("c")
        set_email(account_c, uid_c, email_c, True)
        results = []
        lock = threading.Lock()

        def competing(label):
            body = json.dumps({"mode": "initial", "username": f"fixture-c-{nonce}-{label}",
                               "password": "fixture-password-C-" + nonce}).encode()
            req = urllib.request.Request(ROOT + "/api/v1/me/local-credentials/password",
                                         data=body, method="POST", headers={"Origin": ORIGIN,
                                         "Cookie": cookie_c, "Content-Type": "application/json"})
            try:
                response = urllib.request.build_opener(NoRedirect()).open(req, timeout=25)
            except urllib.error.HTTPError as exc:
                response = exc
            with response:
                response.read()
                with lock:
                    results.append(response.status)

        threads = [threading.Thread(target=competing, args=(label,)) for label in ("one", "two")]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(30)
        check(all(not thread.is_alive() for thread in threads) and len(results) == 2
              and results.count(200) == 1 and all(code in (200, 401, 403) for code in results),
              "concurrent initial password accepts exactly one")
        check(sql(f"SELECT count(*) FROM local_credentials WHERE user_id='{uid_c}'") == "1",
              "concurrent initial password leaves one credential")
    finally:
        OAUTH_PROFILE["login"] = old_profile


def verify_remember_login_policy(flow, provider_id):
    """Own CI only: compare server lifetime without reading session tokens."""
    import uuid
    if os.environ.get("GITHUB_ACTIONS") != "true":
        print("SKIP remember/login TTL fixture outside isolated CI", flush=True)
        return
    db = urllib.parse.urlsplit(os.environ["DATABASE_URL"])
    assert (ROOT == "http://127.0.0.1:18303"
            and db.scheme in ("postgres", "postgresql")
            and db.hostname == "127.0.0.1" and db.port == 5432
            and db.path == "/smartcourse" and db.username == "smartcourse"
            and not db.query and not db.fragment), "isolated CI fixture boundary required"
    from integrations_http import sql
    provider = str(uuid.UUID(provider_id))
    configured = int(sql("SELECT COALESCE((SELECT (value->>'session_hours')::integer "
                         "FROM system_settings WHERE key='security'),720)"))
    assert 1 <= configured <= 2160
    old_profile = OAUTH_PROFILE["login"]
    nonce = secrets.token_hex(8)
    try:
        for label, preference in (("legacy", None), ("browser", False), ("persistent", True)):
            subject = f"remember-fixture-{nonce}-{label}"
            account = f"oidc:{provider}:{b64(subject.encode())}"
            assert sql(f"SELECT count(*) FROM users WHERE username='{account}'") == "0"
            OAUTH_PROFILE["login"] = subject
            _, result = flow("oauth", details=True, remember_login=preference,
                             tamper_remember=preference is False,
                             callback_preference=(not preference) if preference is not None else None)
            uid = str(uuid.UUID(result["user"]["id"]))
            assert result["user"]["username"] == account
            expected_hours = min(configured, 24) if preference is False else configured
            binding = sql(f"SELECT EXTRACT(EPOCH FROM expires_at-primary_authenticated_at)::bigint::text "
                          f"||':'||remember_login::text FROM sessions WHERE user_id='{uid}'")
            expected_mode = "false" if preference is False else "true"
            check(binding == f"{expected_hours * 3600}:{expected_mode}", "server expiry and persisted mode bound to start preference")
        # Both federated protocols share the state binding and cookie issuer.
        flow("first", remember_login=False, callback_preference=True)
        for preference in (False, True):
            headers, _ = api("/auth/admin", "POST",
                             {"token": os.environ["ADMIN_TOKEN"], "remember_login": preference})
            check(("Max-Age=" in headers["Set-Cookie"]) == preference,
                  "emergency admin cookie uses same bounded persistence policy")
    finally:
        OAUTH_PROFILE["login"] = old_profile


def verify_profile_completion(admin, flow, oidc_cookie):
    from integrations_http import sql
    from platform_management_http import MailServer, MailHandler

    endpoint = "/admin/runtime-settings"
    keys = ("SSO_PROFILE_COMPLETION", "SSO_EMAIL_VERIFICATION_REQUIRED")
    _, initial = api(endpoint, cookie=admin)
    original = {f["key"]: f for f in initial["fields"] if f["key"] in keys}
    check(len(original) == 2, "both completion settings exposed")
    for key, expected in zip(keys, ("remind", False)):
        if original[key]["source"] == "default":
            check(original[key]["value"] == expected, key + " default")
    restore = {"values": {k: f["value"] for k, f in original.items() if f["source"] == "saved"},
               "reset": [k for k, f in original.items() if f["source"] != "saved"]}
    prior_smtp = sql("SELECT value::text FROM system_settings WHERE key='smtp'")
    mail = MailServer(("127.0.0.1", 0), MailHandler)
    mail.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    mail.context.load_cert_chain(os.environ["SMARTCOURSE_SMTP_CERT"], os.environ["SMARTCOURSE_SMTP_KEY"])
    thread = threading.Thread(target=mail.serve_forever, daemon=True)
    thread.start()

    def configure(mode, verify):
        api(endpoint, "PATCH", {"values": dict(zip(keys, (mode, verify)))}, admin)

    def me(cookie):
        return api("/me", cookie=cookie)[1]

    def submit(cookie, action, address, expected=200, **extra):
        return api("/me/profile/email", "POST", {"action": action, "email": address, **extra}, cookie, expected)

    try:
        api(endpoint, "PATCH", {"values": {keys[0]: "invalid"}}, admin, 400)
        configure("remind", False)
        cookie, first = flow("oauth", wrong_cookie=True, details=True)
        user = first["user"]
        check(user["email"] == "" and first["profile_completion"]["needs_email"], "OAuth user without email needs completion")
        check(first["profile_completion"]["mode"] == "remind", "reminder policy applies")
        api("/classes", cookie=cookie)
        OAUTH_PROFILE["login"] = "oauth-user-b"
        other_cookie, second = flow("oauth", details=True)
        check(second["user"]["id"] != user["id"] and second["user"]["username"] != user["username"]
              and second["user"]["display_name"] == user["display_name"] == OAUTH_PROFILE["name"],
              "same real name with different account identifiers")
        OAUTH_PROFILE["login"] = "oauth-user-a"
        configure("off", False)
        check(me(cookie)["profile_completion"]["mode"] == "off", "completion can be disabled")
        api("/classes", cookie=cookie)
        configure("required", False)
        api("/classes", cookie=cookie, expected=423)
        api("/me/profile", "PATCH", {"email": "bypass@example.test"}, cookie, 423)
        submit(cookie, "save", "invalid", 400)
        submit(cookie, "save", "user@.", 400)
        submit(cookie, "save", "user@example.test")
        api("/classes", cookie=cookie)
        api("/me/profile", "PATCH", {"email": ""}, cookie, 400)
        check(not me(cookie)["profile_completion"]["needs_email"], "unverified email sufficient when verification disabled")
        repeated_cookie, repeated = flow("oauth", details=True)
        check(repeated["user"]["id"] == user["id"] and repeated["user"]["email"] == "user@example.test",
              "manually completed email survives repeated SSO login")
        configure("required", True)
        api("/classes", cookie=repeated_cookie, expected=423)
        check(me(oidc_cookie)["profile_completion"]["email_verified"], "signed OIDC verified email retained")
        api("/classes", cookie=oidc_cookie)
        api("/classes", cookie=admin)
        submit(admin, "save", "admin@example.test", 403)
        api("/admin/smtp", "PATCH",
            {"enabled": True, "url": f"smtps://localhost:{mail.server_address[1]}",
             "username": "fixture", "password": "fixture", "from": "school@example.test"}, admin)
        address = "user@example.test"
        submit(repeated_cookie, "send", address)
        submit(repeated_cookie, "send", address, 429)
        recipient, message = MailHandler.deliveries[-1]
        check(address in recipient, "verification email delivered to requested address")
        content = " ".join(part.get_payload(decode=True).decode("utf-8", errors="replace")
                           for part in message.walk() if part.get_content_maintype() == "text")
        link = re.search(r"http[s]?://[^\s<>]+#profile-email-token=[^\s<>]+", content).group(0)
        parsed = urllib.parse.urlsplit(link)
        check(f"{parsed.scheme}://{parsed.netloc}" == ORIGIN and parsed.path == "/" and not parsed.query,
              "link uses the fixed absolute site root and proof is fragment-only")
        parts = urllib.parse.parse_qs(parsed.fragment, strict_parsing=True)
        token = parts["profile-email-token"][0]
        check(parts["profile-email-address"] == [address], "mail captures exact normalized address")
        check(not me(repeated_cookie)["profile_completion"]["email_verified"],
              "mail delivery and link retrieval do not confirm email")
        invalid = ("A" if token[0] != "A" else "B") + token[1:]
        submit(repeated_cookie, "save", address, 400, token=invalid)
        submit(repeated_cookie, "save", "other@example.test", 400, token=token)
        submit(other_cookie, "save", address, 400, token=token)
        call(ROOT + "/api/v1/me/profile/email", "POST",
             {"action": "save", "email": address, "token": token}, repeated_cookie,
             403, origin="http://blocked-origin.example.test")
        payload = json.loads(base64.urlsafe_b64decode(token.split(".")[0] + "==="))
        check(payload["expires_at"] - payload["issued_at"] == 86400, "validity is exactly one day")
        expires = int(time.time()) - 1
        expired = json.dumps({**payload, "issued_at": expires-86400, "expires_at": expires},
                             separators=(",", ":")).encode()
        signing_key = base64.urlsafe_b64decode(os.environ["PROFILE_EMAIL_SIGNING_KEY"] + "=")
        expired_tag = hmac.digest(signing_key, b"SmartCourse:profile-email-verification:v1\0" + expired, "sha256")
        submit(repeated_cookie, "save", address, 400, token=b64(expired) + "." + b64(expired_tag))
        encoded, encoded_tag = token.split(".")
        check(hmac.compare_digest(
            hmac.digest(signing_key, b"SmartCourse:profile-email-verification:v1\0" +
                        base64.urlsafe_b64decode(encoded + "==="), "sha256"),
            base64.urlsafe_b64decode(encoded_tag + "="),
        ), "captured proof uses the expected purpose and stable test key")
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", 0))
            port = reserve.getsockname()[1]
        with tempfile.TemporaryDirectory(prefix="sc-email-replacement-") as storage:
            env = dict(os.environ, BIND_ADDRESS=f"127.0.0.1:{port}",
                       PUBLIC_URL=f"http://127.0.0.1:{port}", ALLOWED_ORIGINS=ORIGIN,
                       PROFILE_EMAIL_PUBLIC_ORIGIN=ORIGIN, STORAGE_PATH=storage, RUST_LOG="warn")
            binary = os.environ.get("SMARTCOURSE_TEST_BINARY", "target/debug/smartcourse")
            with subprocess.Popen([binary], env=env, stdout=subprocess.DEVNULL,
                                  stderr=subprocess.DEVNULL) as replacement:
                try:
                    replacement_root = f"http://127.0.0.1:{port}/api/v1"
                    for _ in range(120):
                        assert replacement.poll() is None, "replacement API exited during startup"
                        try:
                            with urllib.request.urlopen(replacement_root + "/health", timeout=0.3) as health:
                                if health.status == 200:
                                    break
                        except OSError:
                            time.sleep(0.25)
                    else:
                        raise AssertionError("replacement API did not become healthy")
                    call(replacement_root + "/me/profile/email", "POST",
                         {"action": "save", "email": address, "token": token}, repeated_cookie)
                finally:
                    replacement.terminate()
                    try:
                        replacement.wait(8)
                    except subprocess.TimeoutExpired:
                        replacement.kill()
                        replacement.wait()
        submit(repeated_cookie, "save", address, 400, token=token)
        check(sql("SELECT to_regclass('public.profile_email_challenges') IS NULL") == "t",
              "obsolete per-account challenge storage is removed")
        submit(repeated_cookie, "send", "other@example.test", 429)
        status = me(repeated_cookie)["profile_completion"]
        check(status["email_verified"] and not status["needs_email"], "verified email completes required profile")
        api("/classes", cookie=repeated_cookie)
        api("/me/profile", "PATCH", {"email": "bypass@example.test"}, repeated_cookie, 400)
        api(f"/admin/users/{user['id']}/profile", "PATCH", {"email": "changed@example.test"}, admin)
        check(not me(repeated_cookie)["profile_completion"]["email_verified"], "changing address invalidates verification")
        api("/classes", cookie=repeated_cookie, expected=423)
    finally:
        api(endpoint, "PATCH", restore, admin)
        if prior_smtp:
            escaped = prior_smtp.replace("'", "''")
            sql("INSERT INTO system_settings(key,value) VALUES('smtp','" + escaped
                + "'::jsonb) ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")
        else:
            sql("DELETE FROM system_settings WHERE key='smtp'")
        mail.shutdown()
        mail.server_close()
        thread.join(timeout=5)


server = http.server.ThreadingHTTPServer(("127.0.0.1", 18421), Issuer)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain(CERT, KEY)
server.socket = context.wrap_socket(server.socket, server_side=True)
thread = threading.Thread(target=server.serve_forever, daemon=True)
thread.start()
try:
    main()
finally:
    server.shutdown()
    server.server_close()
    thread.join(timeout=5)
