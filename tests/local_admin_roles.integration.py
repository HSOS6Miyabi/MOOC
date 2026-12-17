"""Exercise local administrator creation and role changes against an isolated API."""

import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid


ORIGIN = "http://localhost:5173"
CHECKS = 0


def check(condition, label):
    global CHECKS
    if not condition:
        raise AssertionError(label)
    CHECKS += 1
    print("PASS", label, flush=True)


def request(base, method, path, expected=200, *, cookie=None, body=None):
    headers = {"Origin": ORIGIN, "Accept": "application/json"}
    if cookie:
        headers["Cookie"] = "smartcourse_session=" + cookie
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=60)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        check(response.status == expected, f"{method} {path} returns {expected} (got {response.status})")
        content = response.read()
        result = json.loads(content) if content else None
        cookie_header = response.headers.get("Set-Cookie", "")
        session = next((part.strip().split("=", 1)[1] for part in cookie_header.split(";")
                        if part.strip().startswith("smartcourse_session=")), None)
        return result, session


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python local_admin_roles.integration.py http://127.0.0.1:PORT")
    origin = sys.argv[1].rstrip("/")
    parsed = urllib.parse.urlsplit(origin)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("An isolated loopback API is required")
    token = os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]
    base = origin + "/api/v1"
    suffix = uuid.uuid4().hex[:12]
    direct, ordinary = "direct-" + suffix, "ordinary-" + suffix
    password = secrets.token_urlsafe(24)

    def call(method, path, expected=200, **kwargs):
        return request(base, method, path, expected, **kwargs)

    def login(name, secret=password, expected=200):
        result, session = call("POST", "/auth/local", expected,
                               body={"username": name, "password": secret})
        if expected == 200:
            check(bool(session), "local login creates a session")
        return result, session

    def create(actor, name, role, expected=200, **extra):
        return call("POST", "/admin/local-accounts", expected, cookie=actor,
                    body={"username": name, "display_name": name, "role": role,
                          "password": password, **extra})[0]

    def role(actor, user_id, new_role, expected=200, **extra):
        return call("POST", "/admin/users", expected, cookie=actor,
                    body={"user_id": user_id, "role": new_role, **extra})[0]

    bootstrap, root_session = call("POST", "/auth/admin", body={"token": token})
    check(bool(root_session) and bootstrap["user"]["username"] == "admin", "bootstrap login succeeds")
    bootstrap_id = bootstrap["user"]["id"]

    create(None, "unauth-" + suffix, "student", 401)
    create(root_session, direct, "admin", 400)
    create(root_session, direct, "admin", 400, confirm_username="incorrect")
    direct_account = create(root_session, direct, "admin", confirm_username=direct)
    check(direct_account["username"] == "local:" + direct, "local administrator is created")
    direct_user, direct_session = login(direct)
    check(direct_user["user"]["platform_role"] == "admin", "created administrator can log in")

    ordinary_account = create(root_session, ordinary, "student")
    ordinary_user, ordinary_session = login(ordinary)
    check(ordinary_user["user"]["platform_role"] == "student", "ordinary account can log in")
    create(ordinary_session, "denied-" + suffix, "admin", 403, confirm_username="denied-" + suffix)
    role(ordinary_session, ordinary_account["id"], "admin", 403,
         expected_role="student", confirm_username="local:" + ordinary)
    call("GET", "/admin/local-accounts", 403, cookie=ordinary_session)
    role(root_session, ordinary_account["id"], "admin", 400, expected_role="student")
    role(root_session, ordinary_account["id"], "admin", 400,
         expected_role="student", confirm_username=ordinary)
    role(root_session, ordinary_account["id"], "admin", 409,
         expected_role="teacher", confirm_username="local:" + ordinary)
    role(root_session, ordinary_account["id"], "admin",
         expected_role="student", confirm_username="local:" + ordinary)
    call("GET", "/me", 401, cookie=ordinary_session)
    promoted, promoted_session = login(ordinary)
    check(promoted["user"]["platform_role"] == "admin", "promoted account can log in as administrator")
    call("GET", "/admin/local-accounts", cookie=promoted_session)

    role(direct_session, ordinary_account["id"], "student",
         expected_role="admin", confirm_username="local:" + ordinary)
    call("GET", "/me", 401, cookie=promoted_session)
    restored, restored_session = login(ordinary)
    check(restored["user"]["platform_role"] == "student", "revoked administrator logs in as student")
    call("GET", "/admin/local-accounts", 403, cookie=restored_session)
    login(ordinary, "incorrect", 403)

    role(direct_session, bootstrap_id, "student", 400,
         expected_role="admin", confirm_username="admin")
    role(root_session, bootstrap_id, "student", 400, expected_role="admin", confirm_username="admin")
    bootstrap_me, _ = call("GET", "/me", cookie=root_session)
    check(bootstrap_me["user"]["platform_role"] == "admin", "bootstrap administrator remains protected")
    print(f"PASS {CHECKS} local administrator role checks", flush=True)


if __name__ == "__main__":
    main()
