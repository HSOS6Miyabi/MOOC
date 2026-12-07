"""Verify OIDC code exchange over TLS with signed ID tokens and broker parameters."""
import base64
import hashlib
import http.server
import json
import os
import secrets
import ssl
import subprocess
import sys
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


def call(url, method="GET", body=None, cookie=None, expected=200):
    headers = {"Origin": ORIGIN}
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
        elif endpoint == "authorize":
            q = {k: v[0] for k, v in urllib.parse.parse_qs(url.query).items()}
            assert q["client_id"] == CLIENT and q["response_type"] == "code" and q["code_challenge_method"] == "S256"
            if realm == "broker":
                assert q["kc_idp_hint"] == "school-saml"
            else:
                assert "kc_idp_hint" not in q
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
            if realm == "second":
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

    def flow(realm, expected=303, wrong_cookie=False):
        pid = providers[realm]
        headers, _ = api(f"/auth/oidc/{pid}?return_to=%2F", expected=303)
        flow_cookie = headers["Set-Cookie"].split(";", 1)[0]
        check("HttpOnly" in headers["Set-Cookie"] and "SameSite=Lax" in headers["Set-Cookie"], "OIDC state cookie protected")
        redirected, _ = call(headers["Location"], expected=303)
        location = urllib.parse.urlsplit(redirected["Location"])
        callback = ROOT + location.path + "?" + location.query
        if wrong_cookie:
            call(callback, cookie="smartcourse_oidc=wrong", expected=403)
        returned, _ = call(callback, cookie=flow_cookie, expected=expected)
        call(callback, cookie=flow_cookie, expected=403)
        if expected == 303:
            cookie = returned["Set-Cookie"].split(";", 1)[0]
            _, result = api("/me", cookie=cookie)
            return result["user"]["id"]
        check(returned.get("Set-Cookie") is None, "invalid token cannot create a session")

    flow("oversized", expected=502)
    first = flow("first", wrong_cookie=True)
    check(flow("first") == first, "repeat OIDC login preserves account")
    second = flow("second")
    check(first != second, "equal subjects from separate providers remain independent")
    broker = flow("broker")
    check(broker not in (first, second), "SAML broker uses separate provider identity")
    for realm in ("nonce", "audience", "expired", "signature"):
        flow(realm, expected=403)
    api("/admin/identity-merge", "POST", {"source_id": second, "target_id": first, "confirm": True}, admin)
    check(flow("second") == first, "merged external identity resolves to retained account")
    api(f"/admin/identity-providers/{providers['first']}", "PATCH", {"enabled": False}, admin)
    api(f"/auth/oidc/{providers['first']}", expected=403)
    for pid in providers.values():
        api(f"/admin/identity-providers/{pid}", "PATCH", {"enabled": False}, admin)
    print(f"PASS {checks} federation OIDC and SAML broker protocol checks", flush=True)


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
