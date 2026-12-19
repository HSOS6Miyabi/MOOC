"""Check login errors and collection ordering against an isolated SmartCourse API."""

from http.cookies import SimpleCookie
import json
import os
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python login_and_item_order.integration.py http://127.0.0.1:PORT")
    origin = sys.argv[1].rstrip("/")
    parsed = urllib.parse.urlsplit(origin)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("An isolated loopback API is required")
    base = origin + "/api/v1"
    token = os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]
    password = secrets.token_urlsafe(24)
    suffix = uuid.uuid4().hex[:12]
    checks = 0

    def check(condition, label):
        nonlocal checks
        if not condition:
            raise AssertionError(label)
        checks += 1
        print("PASS", label, flush=True)

    def call(method, path, expected=200, *, cookie=None, body=None, set_cookie=None):
        headers = {"Origin": "http://localhost:5173", "Accept": "application/json"}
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
            raw = response.read()
            result = json.loads(raw) if raw else None
            cookie_header = response.headers.get("Set-Cookie", "")
            if set_cookie is not None:
                set_cookie.load(cookie_header)
            session = next((part.strip().split("=", 1)[1] for part in cookie_header.split(";")
                            if part.strip().startswith("smartcourse_session=")), None)
            return result, session

    def bad_login(path, body):
        result, session = call("POST", path, 403, body=body)
        check(result.get("error") == "账号或密码错误", "invalid login returns the expected message")
        check(session is None, "invalid login creates no session")

    bad_login("/auth/admin", {"token": secrets.token_hex(32)})
    _, admin = call("POST", "/auth/admin", body={"token": token})
    check(bool(admin), "bootstrap administrator logs in")
    username = "order-teacher-" + suffix
    call("POST", "/admin/local-accounts", cookie=admin,
         body={"username": username, "display_name": username, "role": "teacher", "password": password})
    bad_login("/auth/local", {"username": username, "password": "incorrect"})
    bad_login("/auth/local", {"username": "absent-" + suffix, "password": password})
    bad_login("/auth/local", {"username": username, "password": ""})
    base_cookie = SimpleCookie()
    _, teacher = call("POST", "/auth/local", body={"username": username, "password": password},
                      set_cookie=base_cookie)
    check(bool(teacher), "correct local credentials create a session")
    previous_age = int(base_cookie["smartcourse_session"]["max-age"])
    check(previous_age > 0, "legacy local API without explicit preference is unchanged")
    for remember_login in (False, True):
        browser_cookie = SimpleCookie()
        _, browser_session = call("POST", "/auth/local",
                                  body={"username": username, "password": password,
                                        "remember_login": remember_login},
                                  set_cookie=browser_cookie)
        signed_in = browser_cookie["smartcourse_session"]
        check(signed_in["httponly"] and signed_in["samesite"].lower() == "lax"
              and signed_in["path"] == "/", "cookie security attributes are unchanged")
        if remember_login:
            actual_age = int(signed_in["max-age"])
            check(0 < actual_age <= previous_age and previous_age - actual_age <= 30,
                  "remembered cookie expires at or before the configured deadline")
        else:
            check(not signed_in["max-age"] and not signed_in["expires"],
                  "unchecked browser uses a non-persistent cookie")
        result, _ = call("GET", "/me", cookie=browser_session)
        check(result["user"]["username"] == "local:" + username,
              "both explicit cookie choices authenticate the local account")
        logout_cookie = SimpleCookie()
        call("POST", "/auth/logout", 204, cookie=browser_session, set_cookie=logout_cookie)
        check(logout_cookie["smartcourse_session"]["max-age"] == "0",
              "logout clears either cookie")
        call("GET", "/me", 401, cookie=browser_session)

    collection, _ = call("POST", "/collections", cookie=teacher,
                         body={"kind": "course", "name": "Ordering " + suffix})
    items_path = "/collections/" + collection["id"] + "/items"

    def create_item(path, title, position):
        result, _ = call("POST", path, cookie=teacher,
                         body={"title": title, "kind": "content", "body_markdown": title,
                               "position": position})
        return result["id"]

    a, b, c, removed = [create_item(items_path, "Item " + str(i), i) for i in range(4)]
    call("PATCH", items_path + "/" + removed, cookie=teacher, body={"deleted": True})
    other, _ = call("POST", "/collections", cookie=teacher,
                    body={"kind": "course", "name": "Other " + suffix})
    foreign = create_item("/collections/" + other["id"] + "/items", "Other item", 0)

    def snapshot():
        result, _ = call("GET", items_path, cookie=teacher)
        return [(item["id"], item["position"], item["content_revision"]) for item in result["items"]]

    def reorder(ordered, expected, status=200):
        return call("PATCH", items_path + "/" + a, status, cookie=teacher,
                    body={"ordered_ids": ordered, "expected_ids": expected})

    original = [a, b, c]
    check([row[0] for row in snapshot()] == original, "active items have their initial order")
    reordered = [c, a, b]
    reorder(reordered, original)
    saved = snapshot()
    check([row[0] for row in saved] == reordered, "reordered items persist in the requested order")
    check([row[1] for row in saved] == [0, 1, 2], "positions match the saved order")
    for invalid in ([c, a, a], [c, a], [c, a, removed], [c, a, foreign]):
        reorder(invalid, reordered, 400)
        check(snapshot() == saved, "invalid order leaves every item unchanged")
    reorder(original, [c, a, a], 409)
    check(snapshot() == saved, "duplicate expected IDs leave every item unchanged")
    reorder(original, original, 409)
    check(snapshot() == saved, "stale expected order leaves every item unchanged")
    call("PATCH", items_path + "/" + a, 400, cookie=teacher,
         body={"ordered_ids": reordered, "expected_ids": ["invalid"]})
    check(snapshot() == saved, "malformed expected IDs leave every item unchanged")
    added = create_item(items_path, "Added item", 3)
    expanded = snapshot()
    check([row[0] for row in expanded] == [c, a, b, added], "new active item is included in the order")
    reorder(original, reordered, 409)
    check(snapshot() == expanded, "an outdated item list leaves every item unchanged")
    print(f"PASS {checks} login and item order checks", flush=True)


if __name__ == "__main__":
    main()
