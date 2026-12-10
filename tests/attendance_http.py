"""Exercise attendance authorization, timing, position, concurrency and report aggregation."""
import datetime as dt
from concurrent.futures import ThreadPoolExecutor
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
import uuid

ROOT = sys.argv[1].rstrip("/") + "/api/v1"
DB = os.environ["DATABASE_URL"]
ORIGIN = os.environ.get("SMARTCOURSE_TEST_ORIGIN", "http://localhost:5173")
PREFIX = "attendance-" + uuid.uuid4().hex[:12]
NAMES = ("admin", "teacher", "other", "s1", "s2", "s3", "s4", "pending")
USERS = {role: str(uuid.uuid4()) for role in NAMES}
TOKENS = {role: uuid.uuid4().hex for role in NAMES}
TOKENS["second_session"] = uuid.uuid4().hex
CLASS, OTHER_CLASS = str(uuid.uuid4()), str(uuid.uuid4())
BASE = f"/classes/{CLASS}/attendance"
PROXY_KEY = uuid.uuid4().hex + uuid.uuid4().hex
NETWORK_URL = "https://campus.example.test/attendance"
FAILURE = "考勤未通过，请重试或联系教师"


def sql(statement):
    return subprocess.check_output(
        ["psql", DB, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", statement], text=True
    ).strip()


def call(path, who="teacher", method="GET", body=None, expected=200, extra_headers=None):
    request = urllib.request.Request(
        ROOT + path,
        method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Cookie": "smartcourse_session=" + TOKENS[who],
                 "Origin": ORIGIN, "Content-Type": "application/json", **(extra_headers or {})},
    )
    try:
        response = urllib.request.urlopen(request, timeout=30)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        data = response.read()
        assert response.status == expected, (who, method, path, response.status, data[:500])
        return json.loads(data) if data else None


def stamp(seconds=0):
    return (dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=seconds)).isoformat()


def config(title, start=-30, end=3600, code=False, location=False):
    return {"title": title, "starts_at": stamp(start), "ends_at": stamp(end),
            "code_enabled": code, "location_enabled": location,
            "latitude": 35.0 if location else None, "longitude": 139.0 if location else None}


def setup():
    for role, user in USERS.items():
        platform = role if role in ("admin", "teacher") else "teacher" if role == "other" else "student"
        sql(f"INSERT INTO users(id,username,display_name,platform_role,student_no) "
            f"VALUES('{user}','{PREFIX}-{role}','{PREFIX} {role}','{platform}','{role}');"
            f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{TOKENS[role]}','{user}',now()+interval '1 hour');")
    sql(f"INSERT INTO sessions(token,user_id,expires_at) "
        f"VALUES('{TOKENS['second_session']}','{USERS['s1']}',now()+interval '1 hour');"
        f"INSERT INTO classes(id,owner_id,name) VALUES('{CLASS}','{USERS['teacher']}','{PREFIX}'),"
        f"('{OTHER_CLASS}','{USERS['other']}','{PREFIX}-other');"
        f"INSERT INTO members(class_id,user_id,role) VALUES('{CLASS}','{USERS['teacher']}','teacher'),"
        f"('{OTHER_CLASS}','{USERS['other']}','teacher');")
    for role in ("s1", "s2", "s3", "s4", "pending"):
        status = "pending" if role == "pending" else "active"
        sql(f"INSERT INTO members(class_id,user_id,role,status) VALUES('{CLASS}','{USERS[role]}','student','{status}')")


def cleanup():
    ids = ",".join("'" + value + "'" for value in USERS.values())
    classes = f"'{CLASS}','{OTHER_CLASS}'"
    sql(f"DELETE FROM teaching_reports WHERE class_id IN ({classes});"
        f"DELETE FROM audit_log WHERE class_id IN ({classes}) OR actor_id IN ({ids});"
        f"DELETE FROM user_notifications WHERE user_id IN ({ids});"
        f"DELETE FROM attendance_sessions WHERE class_id IN ({classes});"
        f"DELETE FROM members WHERE class_id IN ({classes});"
        f"DELETE FROM classes WHERE id IN ({classes});"
        f"DELETE FROM sessions WHERE user_id IN ({ids});"
        f"DELETE FROM users WHERE id IN ({ids});")


def challenge(event, student):
    return call(event + "/challenge", student, "POST", {})["challenge"]


def location(lat=35.0, lon=139.0, accuracy=12.0, observed=None):
    return {"latitude": lat, "longitude": lon, "accuracy": accuracy, "observed_at": observed or stamp()}


def submit(event, student, token, code=None, pos=None, expected=200):
    return call(event + "/submit", student, "POST",
                {"challenge": token, "code": code, "position": pos}, expected)


def campus(ticket, ip, expected=200, key=PROXY_KEY, code=None, pos=None):
    return call("/attendance/network-proof", "teacher", "POST",
                {"ticket": ticket, "code": code, "position": pos}, expected,
                {"Cookie": "", "X-Smartcourse-Attendance-Proxy": key,
                 "X-Smartcourse-Attendance-IP": ip})


def verify_network():
    keys = ("ATTENDANCE_NETWORK_URL", "ATTENDANCE_NETWORK_PROXY_SECRET")
    saved = sql("SELECT COALESCE((SELECT jsonb_object_agg(k,v) FROM system_settings s "
                "CROSS JOIN LATERAL jsonb_each(s.value) e(k,v) WHERE s.key='runtime' "
                "AND k IN ('ATTENDANCE_NETWORK_URL','ATTENDANCE_NETWORK_PROXY_SECRET')),'{}'::jsonb)")
    saved_editor = sql("SELECT COALESCE(updated_by::text,'') FROM system_settings WHERE key='runtime'")
    try:
        call("/admin/runtime-settings", "admin", "PATCH",
             {"values": {keys[0]: "", keys[1]: ""}})
        call(BASE + "/network-probe", "teacher", "POST", {}, 400)
        call("/admin/runtime-settings", "admin", "PATCH",
             {"values": {"ATTENDANCE_NETWORK_PROXY_SECRET": "short"}}, 400)
        settings = call("/admin/runtime-settings", "admin", "PATCH",
                        {"values": {keys[0]: NETWORK_URL, keys[1]: PROXY_KEY}})
        secret_field = next(f for f in settings["fields"] if f["key"] == keys[1])
        assert secret_field["value"] is None and secret_field["configured"]
        teacher = call(BASE + "/network-probe", "teacher", "POST", {})
        call(BASE + "/network-probe", "s1", "POST", {}, 403)
        campus(teacher["ticket"], "172.20.52.66", 403, "invalid")
        found = campus(teacher["ticket"], "172.20.52.66")
        assert found["ip"] == "172.20.52.66" and found["cidr"] == "172.20.52.66/16"

        payload = {**config("Network only"), "network_enabled": True, "network_cidr": "172.20.52.66/16"}
        call(BASE, "teacher", "POST", {**payload, "network_cidr": "172.20.52.66/33"}, 400)
        event = BASE + "/" + call(BASE, "teacher", "POST", payload)["id"]
        assert call(event)["attendance"]["network_cidr"] == "172.20.0.0/16"
        visible = next(a for a in call(BASE, "s1")["items"] if a["id"] == event.rsplit("/", 1)[1])
        assert visible["network_enabled"] and "network_cidr" not in visible
        assert "network_key" not in json.dumps(call(event))
        first = call(event + "/challenge", "s1", "POST", {})
        assert first["network_url"] == NETWORK_URL
        assert set(first) == {"challenge", "network_url"}
        assert submit(event, "s1", first["challenge"], expected=400)["error"] == FAILURE
        first = challenge(event, "s1")
        assert campus(first, "172.21.1.1", 400)["error"] == FAILURE
        first = challenge(event, "s1")
        assert campus(first, "172.20.1.2") == {"present": True}
        campus(first, "172.20.1.2", 400)

        # Concurrent submissions from the same observed address are atomic.
        tokens = [challenge(event, role) for role in ("s2", "s3")]
        def attempt(pair):
            role, ticket = pair
            req = urllib.request.Request(ROOT + "/attendance/network-proof", method="POST",
                data=json.dumps({"ticket": ticket}).encode(),
                headers={"Origin": ORIGIN, "Content-Type": "application/json",
                         "X-Smartcourse-Attendance-Proxy": PROXY_KEY,
                         "X-Smartcourse-Attendance-IP": "172.20.1.3"})
            try:
                response = urllib.request.urlopen(req, timeout=30)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                return response.status, json.loads(response.read())
        with ThreadPoolExecutor(max_workers=2) as pool:
            outcomes = list(pool.map(attempt, zip(("s2", "s3"), tokens)))
        assert sorted(status for status, _ in outcomes) == [200, 400], outcomes
        assert all(body == {"present": True} if status == 200 else body["error"] == FAILURE
                   for status, body in outcomes)
        assert call(event)["items"] and sum(row["present"] for row in call(event)["items"]) == 2

        revoked = challenge(event, "s4")
        sql(f"DELETE FROM sessions WHERE token='{TOKENS['s4']}'")
        campus(revoked, "172.20.1.4", 400)
        sql(f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{TOKENS['s4']}','{USERS['s4']}',now()+interval '1 hour')")
        campus(revoked, "172.20.1.4", 400)

        combined = {**config("All methods", code=True, location=True), "network_enabled": True,
                    "network_cidr": "172.20.0.0/16"}
        event2 = BASE + "/" + call(BASE, "teacher", "POST", combined)["id"]
        event2_id = event2.rsplit("/", 1)[1]
        sql(f"UPDATE attendance_sessions SET rotation_seconds=120,radius_m=100,max_accuracy_m=50 "
            f"WHERE id='{event2_id}'")
        ticket = challenge(event2, "s4")
        assert submit(event2, "s4", ticket, call(event2 + "/code")["code"], location(), 400)["error"] == FAILURE
        assert campus(ticket, "172.20.1.2", code=call(event2 + "/code")["code"], pos=location())["present"]
        assert sql(f"SELECT count(*) FROM attendance_network_claims WHERE attendance_id='{event2_id}'") == "1"
        sql(f"UPDATE attendance_sessions SET ends_at=now()-interval '1 second' WHERE id='{event2_id}'")
        assert call(event2 + "/challenge", "s1", "POST", {}, 400)["error"] == FAILURE
        rows = call(event2)["items"]
        row = next(r for r in rows if r["id"] == USERS["s1"])
        call(event2 + "/records", "teacher", "POST", {"rows": [{"user_id": row["id"], "present": True, "version": row["version"]}]})
        assert next(r for r in call(event2)["items"] if r["id"] == USERS["s1"])["present"]
        print("PASS campus configuration, CIDR normalization, IP uniqueness, combination and time window", flush=True)
    finally:
        quoted = saved.replace("'", "''")
        editor = "'" + saved_editor + "'::uuid" if saved_editor else "NULL"
        sql("UPDATE system_settings SET value=(value-'ATTENDANCE_NETWORK_URL'-"
            f"'ATTENDANCE_NETWORK_PROXY_SECRET')||'{quoted}'::jsonb,updated_by={editor} WHERE key='runtime'")


def run():
    call(BASE, "other", expected=403)
    call(BASE, "pending", expected=403)
    call(BASE, "s1", "POST", config("not permitted"), 403)
    call(BASE, "teacher", "POST", config("invalid", start=30, end=-30), 400)
    settings = call("/admin/runtime-settings", "admin")["fields"]
    rotation = next(field["value"] for field in settings if field["key"] == "ATTENDANCE_CODE_ROTATION_SECONDS")
    radius = next(field["value"] for field in settings if field["key"] == "ATTENDANCE_RADIUS_METERS")
    accuracy = next(field["value"] for field in settings if field["key"] == "ATTENDANCE_MAX_ACCURACY_METERS")
    assert 5 <= rotation <= 120 and radius >= 10 and accuracy >= 5

    manual_id = call(BASE, "teacher", "POST", config("Manual", start=-7200, end=-3600))["id"]
    manual = BASE + "/" + manual_id
    initial = call(manual)
    assert len(initial["items"]) == 4 and all(not row["present"] for row in initial["items"])
    assert initial["attendance"]["rotation_seconds"] == rotation
    assert initial["attendance"]["radius_m"] == radius
    assert "code_secret" not in json.dumps(initial)
    call(manual, "s1", expected=403)
    call(manual + "/challenge", "s1", "POST", {}, 400)
    call(f"/classes/{OTHER_CLASS}/attendance/{manual_id}", "other", expected=404)
    rows = [{"user_id": USERS[s], "present": True, "version": 0} for s in ("s1", "s2")]
    call(manual + "/records", "teacher", "POST", {"rows": rows})
    call(manual + "/records", "teacher", "POST", {"rows": rows}, 409)
    call(manual + "/records", "s3", "POST", {"rows": rows}, 403)
    bad_batch = [{"user_id": USERS["s3"], "present": True, "version": 0},
                 {"user_id": USERS["pending"], "present": True, "version": 0}]
    call(manual + "/records", "teacher", "POST", {"rows": bad_batch}, 409)
    assert not next(r for r in call(manual)["items"] if r["id"] == USERS["s3"])["present"]
    assert [r["present"] for r in call(BASE, "s1")["items"]] == [True]
    assert "present_count" not in call(BASE, "s1")["items"][0]
    edit = config("Manual revised", start=-7200, end=-3600)
    edit["version"] = initial["attendance"]["version"]
    call(manual, "teacher", "PATCH", edit)
    call(manual, "teacher", "PATCH", edit, 409)
    assert call(manual)["attendance"]["title"] == "Manual revised"

    combined_id = call(BASE, "teacher", "POST", config("Code and location", code=True, location=True))["id"]
    combined = BASE + "/" + combined_id
    # Use long deterministic test intervals and move the event start in the test database.
    sql(f"UPDATE attendance_sessions SET rotation_seconds=120,starts_at=now()-interval '30 seconds',"
        f"radius_m=100,max_accuracy_m=50 WHERE id='{combined_id}'")
    first = call(combined + "/code")["code"]
    assert len(first) == 4 and first.isascii() and first.isdigit()
    call(combined + "/code", "s1", expected=403)
    call(combined + "/code", "other", expected=403)
    token = challenge(combined, "s1")
    submit(combined, "second_session", token, first, location(), 400)
    submit(combined, "s1", token, first, None, 400)
    submit(combined, "s1", token, first, location(), 400)
    token = challenge(combined, "s1")
    assert submit(combined, "s1", token, first, location())["present"]
    assert submit(combined, "s1", token, first, location())["present"]
    sql(f"UPDATE attendance_sessions SET starts_at=starts_at-interval '120 seconds' WHERE id='{combined_id}'")
    assert call(combined + "/code")["code"] != first
    assert submit(combined, "s2", challenge(combined, "s2"), first, location())["present"]
    sql(f"UPDATE attendance_sessions SET starts_at=starts_at-interval '120 seconds' WHERE id='{combined_id}'")
    current = call(combined + "/code")["code"]
    assert current != first
    # Two-cycle-old codes, out-of-range coordinates, stale fixes and low precision fail.
    for code, pos in [(first, location()), (current, location(lat=36.0)),
                      (current, location(accuracy=51.0)), (current, location(observed=stamp(-60))),
                      (first, location())]:
        submit(combined, "s3", challenge(combined, "s3"), code, pos, 400)
    call(combined + "/challenge", "s3", "POST", {}, 429)
    s1 = next(r for r in call(combined)["items"] if r["id"] == USERS["s1"])
    call(combined + "/records", "teacher", "POST",
         {"rows": [{"user_id": USERS["s1"], "present": False, "version": s1["version"]}]})
    call(combined + "/challenge", "s1", "POST", {}, 400)
    sql(f"UPDATE attendance_sessions SET ends_at=now()-interval '1 second' WHERE id='{combined_id}'")
    call(combined + "/code", expected=400)
    call(combined + "/challenge", "s4", "POST", {}, 400)

    geo_id = call(BASE, "teacher", "POST", config("Location only", location=True))["id"]
    geo = BASE + "/" + geo_id
    sql(f"UPDATE attendance_sessions SET radius_m=100,max_accuracy_m=50 WHERE id='{geo_id}'")
    assert submit(geo, "s4", challenge(geo, "s4"), pos=location())["present"]
    sql(f"UPDATE attendance_sessions SET ends_at=now()-interval '1 second' WHERE id='{geo_id}'")
    temporary = call(BASE, "teacher", "POST", config("Delete me"))["id"]
    call(BASE + "/" + temporary, "teacher", "DELETE")
    call(BASE + "/" + temporary, expected=404)

    result = call(BASE + "/summary")
    assert (result["expected"], result["present"], result["absent"]) == (12, 4, 8), result
    assert abs(result["attendance_pct"] - 33.33) < .02
    own = call(BASE + "/summary", "s2")
    assert (own["expected"], own["present"], own["absent"]) == (3, 2, 1)
    assert [row["id"] for row in own["students"]] == [USERS["s2"]]
    for path, key in [(f"/classes/{CLASS}/gradebook", "students"),
                      (f"/classes/{CLASS}/grade-calculation", "items"),
                      (f"/classes/{CLASS}/insights", "profiles")]:
        data = call(path)
        student = next(r for r in data[key] if r["id"] == USERS["s2"])
        assert student["attendance_expected"] == 3 and student["attendance_present"] == 2, student
    gradebook = f"/classes/{CLASS}/gradebook"
    expected_rows = call(gradebook + "?view=export")["students"]
    assert len(expected_rows) == 4
    for offset, expected_row in enumerate(expected_rows):
        page = call(gradebook + f"?view=page&limit=1&offset={offset}")
        assert page["total"] == 4 and page["students"] == [expected_row], page
    filtered = call(gradebook + "?view=page&search=s2&limit=1&offset=0")
    assert filtered["total"] == 1 and filtered["students"] == [expected_rows[1]], filtered
    empty = call(gradebook + "?view=page&limit=1&offset=4")
    assert empty["total"] == 4 and empty["students"] == [], empty
    open_event = call(BASE, "teacher", "POST", config("Open attendance"))["id"]
    try:
        assert call(gradebook + "?view=export")["students"] == expected_rows
    finally:
        call(BASE + "/" + open_event, "teacher", "DELETE")
    data = call(f"/classes/{CLASS}/insights", "s2")
    assert [p["id"] for p in data["profiles"]] == [USERS["s2"]]
    now = dt.datetime.now(dt.timezone.utc).date()
    # The report API only accepts completed reporting periods.
    historical_start = (now - dt.timedelta(days=1)).isoformat() + "T08:00:00Z"
    historical_end = (now - dt.timedelta(days=1)).isoformat() + "T09:00:00Z"
    sql(f"UPDATE classes SET created_at='{historical_start}' WHERE id='{CLASS}';"
        f"UPDATE members SET joined_at='{historical_start}' WHERE class_id='{CLASS}';"
        f"UPDATE attendance_sessions SET starts_at='{historical_start}',ends_at='{historical_end}' WHERE class_id='{CLASS}';")
    report = call("/admin/reports", "admin", "POST", {
        "name": PREFIX, "class_id": CLASS, "time_zone": "UTC",
        "starts_on": (now - dt.timedelta(days=1)).isoformat(),
        "ends_on": now.isoformat(),
    })
    payload = call("/admin/reports/" + report["id"], "admin")["payload"]
    assert payload["overview"]["attendance_expected"] == 12
    assert payload["overview"]["attendance_present"] == 4
    assert len(payload["attendance"]) == 3
    assert sum(r["attendance_present"] for r in payload["daily"]) == 4
    assert next(r for r in payload["attendance_students"] if r["user_id"] == USERS["s2"])["attendance_present"] == 2
    try:
        sql(f"UPDATE members SET status='removed' WHERE class_id='{CLASS}' AND user_id='{USERS['s2']}'")
        historical = call("/admin/reports", "admin", "POST", {
            "name": PREFIX + " former student", "class_id": CLASS, "time_zone": "UTC",
            "starts_on": (now - dt.timedelta(days=1)).isoformat(), "ends_on": now.isoformat(),
        })
        detail = call("/admin/reports/" + historical["id"], "admin")
        assert not any(r["user_id"] == USERS["s2"] for r in detail["payload"]["students"])
        assert any(r["user_id"] == USERS["s2"] for r in detail["payload"]["attendance_students"])
        assert detail["usernames"][USERS["s2"]] == PREFIX + "-s2"
    finally:
        sql(f"UPDATE members SET status='active' WHERE class_id='{CLASS}' AND user_id='{USERS['s2']}'")
    print("PASS attendance CRUD, authorization, rotation, location, replay protection, rate limit and analytics", flush=True)
    verify_network()


if __name__ == "__main__":
    try:
        setup()
        run()
    finally:
        cleanup()
