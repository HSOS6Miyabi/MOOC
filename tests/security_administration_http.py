"""Security administration regression over HTTP and PostgreSQL."""
import json
import os
import subprocess
import uuid
from http.cookies import SimpleCookie
import urllib.request
from urllib.error import HTTPError
from urllib.parse import urlencode

from integrations_http import ROOT, ORIGIN, sql, request, check, issue, call


def verify_admin_log_day_ranges(suffix, ids, cookies, names):
    # Synthetic rows on a known historical leap day distinguish explicit UTC
    # bounds from both local time and the legacy AI relative-day window.
    marker = "log-day-" + suffix
    month = "2004-02-29"
    stamps = (
        "2004-02-28 23:59:59.999999+00",
        "2004-02-29 00:00:00+00",
        "2004-02-29 00:00:00+00",
        "2004-02-29 23:59:59.999999+00",
        "2004-03-01 00:00:00+00",
    )
    keys = {kind: [str(uuid.uuid4()) for _ in stamps] for kind in ("audit", "job", "ai", "report")}
    task = "log-day-check-" + suffix

    def list_log(path, expected=200, role="admin", **params):
        return request("GET", path + "?" + urlencode(params), expected, cookie=cookies[role])

    def malformed_date(path, **params):
        req = urllib.request.Request(ROOT + path + "?" + urlencode(params),
                                     headers={"Cookie": "smartcourse_session=" + cookies["admin"]})
        try:
            with urllib.request.urlopen(req, timeout=10):
                raise AssertionError("invalid calendar date unexpectedly accepted")
        except HTTPError as error:
            # Axum query parse errors use plain text before the JSON API
            # handler is entered. Verify status without decoding it as JSON.
            with error:
                check(error.code == 400, f"{path}: malformed calendar date rejected")

    def many(table, column_list, values):
        sql(f"INSERT INTO {table}({column_list}) VALUES " + ",".join(values) + ";")

    try:
        many("audit_log", "id,actor_id,action,details,created_at", (
            f"('{id_}','{ids['admin']}','{marker}','{{}}','{stamp}')"
            for id_, stamp in zip(keys["audit"], stamps)
        ))
        many("jobs", "id,owner_id,kind,payload,status,priority,created_at,updated_at", (
            f"('{id_}','{ids['admin']}','{marker}','{{}}','completed',2,'2001-01-01 00:00:00+00','{stamp}')"
            for id_, stamp in zip(keys["job"], stamps)
        ))
        many("ai_model_usage", "id,user_id,platform_role,feature,provider_name,model,status,created_at", (
            f"('{id_}','{ids['admin']}','admin','assistant','{marker}','fixture','success','{stamp}')"
            for id_, stamp in zip(keys["ai"], stamps)
        ))
        many("teaching_reports", "id,name,period,time_zone,starts_on,ends_on,payload,generated_at", (
            f"('{id_}','{marker}','custom','UTC','2001-01-01','2001-01-02','{{}}','{stamp}')"
            for id_, stamp in zip(keys["report"], stamps)
        ))
        sql("INSERT INTO scheduled_tasks(task_key,lock_id,scope,manageable,default_interval_seconds,enabled)"
            f" VALUES('{task}',2147483640,'api_local',true,3600,false);")
        many("scheduled_task_runs", "task_key,started_at,finished_at,succeeded", (
            f"('{task}','{stamp}','{stamp}'::timestamptz + interval '1 minute',true)"
            for stamp in stamps
        ))
        day = {"date_from": month, "date_to": month}
        audit_query = {"search": names["admin"], "secondary_filter": marker,
                       "sort": "created", "direction": "desc"}
        job_query = {"search": marker, "secondary_filter": marker, "filter": "completed",
                     "priority": 2, "sort": "updated", "direction": "desc"}
        ai_query = {"search": marker, "status": "success", "feature": "assistant"}
        report_query = {"search": marker, "period": "custom", "scope": "school", "direction": "desc"}
        for path, kind, options in (
            ("/admin/audit", "audit", audit_query),
            ("/admin/jobs", "job", job_query),
            ("/admin/ai-calls", "ai", ai_query),
            ("/admin/reports", "report", report_query),
        ):
            expected = [keys[kind][3], *sorted(keys[kind][1:3], reverse=kind == "ai")]
            page = list_log(path, **options, **day)
            check(page["total"] == 3 and [entry["id"] for entry in page["items"]] == expected,
                  f"{kind}: date intersects prior filters and preserves timestamp/ID sort")
            one_row = list_log(path, **options, **day, page_size=1, page=2)
            check(one_row["total"] == 3 and [entry["id"] for entry in one_row["items"]] == expected[1:2],
                  f"{kind}: applies date before count and pagination")
            for field in day:
                check(list_log(path, **options, **{field: month})["total"] == 4,
                      f"{kind}: optional one-sided range is honored")
            original = list_log(path, **options)
            check(original["total"] == (0 if kind == "ai" else 5),
                  f"{kind}: no-range default is preserved")
            list_log(path, 400, **options, date_from="2004-03-01", date_to=month)
            malformed_date(path, **options, date_to="2003-02-29")
            list_log(path, 403, role="student", **options, **day)
        audit_secondary = list_log("/admin/audit", secondary_filter=marker, **day)
        check(audit_secondary["total"] == 3,
              "audit action-only count intersects dates without requiring an actor join")
        all_audit = list_log("/admin/audit", **day)
        check(all_audit["total"] == 3, "audit blank query count honors UTC date only")

        scheduler = "/admin/scheduled-tasks/" + task + "/runs"
        history = list_log(scheduler, **day)["items"]
        check(len(history) == 3 and [row["id"] for row in history] ==
              sorted((row["id"] for row in history), reverse=True),
              "scheduler history filters started_at and preserves newest execution-ID sort")
        check(len(list_log(scheduler)["items"]) == 5, "scheduler no-range limit/order unchanged")
        list_log(scheduler, 400, date_from="2004-03-01", date_to=month)
        malformed_date(scheduler, date_from="not-a-date")
        list_log(scheduler, 403, role="student", **day)
    finally:
        sql(f"DELETE FROM scheduled_tasks WHERE task_key='{task}';")
        for table, kind in (("audit_log", "audit"), ("jobs", "job"),
                            ("ai_model_usage", "ai"), ("teaching_reports", "report")):
            quoted_ids = ",".join(f"'{id_}'" for id_ in keys[kind])
            sql(f"DELETE FROM {table} WHERE id IN ({quoted_ids});")


def main():
    suffix = uuid.uuid4().hex
    ids = {r: str(uuid.uuid4()) for r in ("admin", "teacher", "student")}
    cookies = {r: uuid.uuid4().hex for r in ids}
    names = {r: "security-" + r + "-" + suffix for r in ids}
    second = uuid.uuid4().hex
    old_log = str(uuid.uuid4())
    old_audit = str(uuid.uuid4())
    upload_id = None
    initial = None
    sql("INSERT INTO users(id,username,display_name,platform_role) VALUES " +
        ",".join(f"('{ids[r]}','{names[r]}','{names[r]}','{r}')" for r in ids) + ";"
        "INSERT INTO sessions(token,user_id,expires_at) VALUES " +
        ",".join(f"('{cookies[r]}','{ids[r]}',now()+interval '1 day')" for r in ids) +
        f",('{second}','{ids['teacher']}',now()+interval '1 day');")

    def admin(method, path, expected=200, data=None):
        return request(method, "/admin/security/" + path, expected,
                       cookie=cookies["admin"], origin=ORIGIN, data=data)

    def change(**kwargs):
        before = admin("GET", "policy")
        after = dict(before, **kwargs)
        result = admin("PATCH", "policy", data={"previous": before, "policy": after})
        check(result == after, "policy saved and returned atomically")
        return result

    def role(role, expected=200, **kwargs):
        return request("POST", "/admin/users", expected, cookie=cookies["admin"], origin=ORIGIN,
                       data={"user_id": ids["teacher"], "role": role, **kwargs})

    def account(enabled, expected=200, username=None):
        return admin("PATCH", "accounts/" + ids["teacher"], expected,
                     {"enabled": enabled, "confirm_username": username or names["teacher"]})

    def teacher_sessions(*tokens):
        sql("INSERT INTO sessions(token,user_id,expires_at) VALUES " + ",".join(
            f"('{token}','{ids['teacher']}',now()+interval '1 day')" for token in tokens
        ) + ";")

    try:
        initial = admin("GET", "policy")
        verify_admin_log_day_ranges(suffix, ids, cookies, names)
        for r in ("teacher", "student"):
            request("GET", "/admin/security/policy", 403, cookie=cookies[r])
            request("GET", "/admin/security/records/alerts?count_only=true", 403,
                    cookie=cookies[r])
            request("PATCH", "/admin/security/accounts/" + ids["teacher"], 403,
                    cookie=cookies[r], origin=ORIGIN,
                    data={"enabled": False, "confirm_username": names["teacher"]})
        for r in ("teacher", "student"):
            request("GET", "/admin/security/records/logins", 403, cookie=cookies[r])
        request("GET", "/admin/security/records/logins", 401)
        request("GET", "/admin/security/policy", 401)
        admin("PATCH", "policy", 400, {"previous": initial,
                                     "policy": dict(initial, login_window_seconds=0)})
        check(admin("GET", "policy") == initial, "invalid policy does not change settings")

        change(confirm_all_roles=True, login_account_limit=2, login_ip_limit=100000,
               login_window_seconds=60, trusted_proxies=[], alerts_enabled=True,
               alert_login_blocked=True)
        admin("PATCH", "policy", 409, {"previous": initial, "policy": initial})
        role("admin", 400)
        role("admin", 400, confirm_username="wrong")
        role_token = issue(cookies["teacher"], "role-change-" + suffix)["token"]
        request("GET", "/classes", 200, token=role_token)
        role("admin", confirm_username=names["teacher"], expected_role="teacher")
        request("GET", "/classes", 401, token=role_token)
        request("GET", "/me", 401, cookie=cookies["teacher"])
        request("GET", "/me", 401, cookie=second)
        cookies["teacher"] = uuid.uuid4().hex
        teacher_sessions(cookies["teacher"])
        role("teacher", 409, confirm_username=names["teacher"], expected_role="student")
        admin_role_token = issue(cookies["teacher"], "admin-role-change-" + suffix)["token"]
        request("GET", "/classes", 200, token=admin_role_token)
        role("teacher", confirm_username=names["teacher"], expected_role="admin")
        request("GET", "/classes", 401, token=role_token)
        request("GET", "/classes", 401, token=admin_role_token)
        request("GET", "/me", 401, cookie=cookies["teacher"])
        cookies["teacher"], second = uuid.uuid4().hex, uuid.uuid4().hex
        teacher_sessions(cookies["teacher"], second)
        account(False, 400, "wrong")
        admin("PATCH", "accounts/" + ids["admin"], 400,
              {"enabled": False, "confirm_username": names["admin"]})

        sessions = admin("GET", "records/sessions?search=" + names["teacher"])["items"]
        check(len(sessions) == 2 and all("token" not in item for item in sessions),
              "session list shows two devices without session secrets")
        session_id = sql(f"SELECT id FROM sessions WHERE token='{second}'")
        admin("DELETE", "sessions/" + session_id)
        request("GET", "/me", 401, cookie=second)
        request("GET", "/me", 200, cookie=cookies["teacher"])

        # Security-policy readers must remain compatible with asset retention's
        # exclusive settings-table lock.
        locker = subprocess.Popen(
            ["psql", os.environ["DATABASE_URL"], "-X", "-Atq", "-v", "ON_ERROR_STOP=1"],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True,
        )
        try:
            locker.stdin.write("BEGIN; LOCK TABLE system_settings IN EXCLUSIVE MODE; SELECT 'locked';\n")
            locker.stdin.flush()
            check(locker.stdout.readline().strip() == "locked", "retention settings lock acquired")
            credential = issue(cookies["teacher"], "security-" + suffix)
            admin("POST", "cleanup", data={})
            check(True, "token issuance and security cleanup coexist with storage retention")
        finally:
            if locker.poll() is None:
                locker.stdin.write("ROLLBACK;\n")
                locker.stdin.flush()
                locker.stdin.close()
                try:
                    locker.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    locker.kill()
                    locker.wait()
            locker.stdout.close()
        token = credential["token"]
        tid = credential["id"]
        listed = admin("GET", "records/tokens?search=security-" + suffix)["items"]
        check(len(listed) == 1 and token not in json.dumps(listed)
              and "token_hash" not in listed[0], "central token list excludes secrets")
        request("GET", "/classes", 200, token=token)
        admin("PATCH", "tokens/" + tid, data={"read_only": True})
        request("POST", "/classes", 403, token=token, data={"name": "must not exist"})
        request("GET", "/classes", 200, token=token)
        call(token, "post_classes", {"body": {"name": "must not exist"}}, 403)
        change(tokens_enabled=False)
        request("GET", "/classes", 401, token=token)
        check(admin("GET", "records/tokens?filter=valid&search=security-" + suffix)["total"] == 0,
              "disabled credentials are excluded from active filter")
        request("POST", "/integrations/tokens", 403, cookie=cookies["teacher"],
                origin=ORIGIN, data={"name": "blocked", "days": 1})
        change(tokens_enabled=True)
        request("GET", "/classes", 200, token=token)
        admin("PATCH", "tokens/" + tid, data={"shorten_days": 1})
        admin("PATCH", "tokens/" + tid, data={"revoke": True})
        request("GET", "/classes", 401, token=token)

        change(token_max_per_user=1, token_max_days=2)
        credential = request("POST", "/integrations/tokens", 201, cookie=cookies["teacher"],
                             origin=ORIGIN, data={"name": "second-" + suffix, "days": 2})
        request("POST", "/integrations/tokens", 400, cookie=cookies["teacher"],
                origin=ORIGIN, data={"name": "too many", "days": 1})
        change(token_max_days=1)
        check(sql(f"SELECT expires_at<=created_at+interval '1 day' FROM integration_tokens WHERE id='{credential['id']}'") == "t",
              "reducing maximum duration shortens existing expiry")

        change(maintenance_mode="read_only", maintenance_roles=["teacher"])
        request("GET", "/classes", 200, cookie=cookies["teacher"])
        request("POST", "/classes", 503, cookie=cookies["teacher"], origin=ORIGIN,
                data={"name": "must not exist"})
        request("GET", "/classes", 200, cookie=cookies["student"])
        call(credential["token"], "get_classes", {}, 200)
        call(credential["token"], "post_classes", {"body": {"name": "must not exist"}}, 503)
        stream_job, exam_job, classroom, assessment, attempt = [str(uuid.uuid4()) for _ in range(5)]
        sql(f"""
            BEGIN;
            INSERT INTO classes(id,owner_id,name)
                VALUES('{classroom}','{ids['teacher']}','Security stream regression');
            INSERT INTO members(class_id,user_id,role)
                VALUES('{classroom}','{ids['teacher']}','teacher'),('{classroom}','{ids['student']}','student');
            INSERT INTO assessments(id,class_id,title,mode,published)
                VALUES('{assessment}','{classroom}','Stream homework','homework',true);
            INSERT INTO attempts(id,assessment_id,user_id,status,questions,deadline,session_token)
                VALUES('{attempt}','{assessment}','{ids['student']}','graded','[]',now(),'security-test');
            INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES
                ('{stream_job}','security_test','{{}}','queued','{ids['teacher']}',now()+interval '1 day'),
                ('{exam_job}','java_run',jsonb_build_object('attempt_id','{attempt}'),'queued','{ids['student']}',now()+interval '1 day');
            COMMIT;
        """)
        try:
            def open_stream(path):
                req = urllib.request.Request(
                    ROOT + path,
                    headers={"Cookie": "smartcourse_session=" + cookies["teacher"],
                             "Accept": "text/event-stream"})
                return urllib.request.urlopen(req, timeout=10)

            def next_event(response):
                while True:
                    line = response.readline()
                    if not line:
                        raise AssertionError("job stream closed without an event")
                    if line.startswith(b"event:"):
                        return line.split(b":", 1)[1].strip()

            with open_stream("/jobs/" + stream_job + "/events") as events, \
                 open_stream(f"/attempts/{attempt}/jobs/{exam_job}/events") as exam_events:
                check(next_event(events) == b"job", "read-only maintenance permits task status stream")
                check(next_event(exam_events) == b"job", "read-only maintenance permits attempt task stream")
                change(maintenance_mode="blocked")
                for response in (events, exam_events):
                    for _ in range(10):
                        if next_event(response) == b"error":
                            break
                    else:
                        raise AssertionError("blocked maintenance did not terminate job stream")
                check(True, "blocked maintenance terminates both existing task streams")
        finally:
            sql(f"DELETE FROM jobs WHERE id IN ('{stream_job}','{exam_job}');"
                f"DELETE FROM attempts WHERE id='{attempt}';"
                f"DELETE FROM assessments WHERE id='{assessment}';"
                f"DELETE FROM members WHERE class_id='{classroom}';"
                f"DELETE FROM classes WHERE id='{classroom}';")
        request("GET", "/classes", 503, cookie=cookies["teacher"])
        request("GET", "/me", 200, cookie=cookies["teacher"])
        admin("GET", "policy")
        change(maintenance_mode="off", upload_max_mib=1, upload_extensions=["mp4"],
               upload_roles=["teacher"])
        for path in ("/uploads", "/storage/uploads"):
            request("POST", path, 400, cookie=cookies["teacher"], origin=ORIGIN,
                    data={"name": "blocked.pdf", "size": 10})
            request("POST", path, 413, cookie=cookies["teacher"], origin=ORIGIN,
                    data={"name": "large.mp4", "size": 1048577})
            request("POST", path, 403, cookie=cookies["admin"], origin=ORIGIN,
                    data={"name": "blocked.mp4", "size": 10})
        upload = request("POST", "/uploads", 200, cookie=cookies["teacher"],
                         origin=ORIGIN, data={"name": "test.mp4", "size": 10})
        upload_id = upload["id"]
        change(upload_roles=["admin"])
        request("POST", "/uploads/" + upload_id + "/complete", 403,
                cookie=cookies["teacher"], origin=ORIGIN, data={})

        # Multipart requests also honor the configured upload role and type.
        boundary = "SecurityTest" + suffix
        payload = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"blocked.mp4\"\r\nContent-Type: video/mp4\r\n\r\nabc\r\n--{boundary}--\r\n").encode()
        request("POST", "/assets", 403, cookie=cookies["teacher"], origin=ORIGIN,
                raw=payload, extra_headers={"Content-Type": "multipart/form-data; boundary=" + boundary})
        change(upload_roles=["admin", "teacher", "student"])
        role("student", confirm_username=names["teacher"], expected_role="teacher")
        request("PUT", "/uploads/" + upload_id + "/chunks/0", 403,
                cookie=cookies["teacher"], origin=ORIGIN, raw=b"0123456789")
        request("POST", "/uploads/" + upload_id + "/complete", 403,
                cookie=cookies["teacher"], origin=ORIGIN, data={})
        role("teacher", confirm_username=names["teacher"], expected_role="student")
        old_token = issue(cookies["teacher"], "restored-" + suffix)["token"]
        account(False)
        request("GET", "/me", 401, cookie=cookies["teacher"])
        request("GET", "/classes", 401, token=old_token)
        account(True)
        request("GET", "/me", 401, cookie=cookies["teacher"])
        request("GET", "/classes", 401, token=old_token)

        password = "invalid-" + suffix
        username = "absent-" + suffix
        for status in (403, 403, 429):
            request("POST", "/auth/ldap", status, origin=ORIGIN,
                    data={"username": username, "password": password},
                    extra_headers={"X-Forwarded-For": "203.0.113.99", "User-Agent": "security-test"})
        logs = admin("GET", "records/logins?search=" + username)["items"]
        check(len(logs) == 3 and {v["outcome"] for v in logs} == {"failure", "blocked"},
              "failed and blocked login attempts recorded")
        check(all(v["ip"] != "203.0.113.99" for v in logs) and password not in json.dumps(logs),
              "untrusted proxy headers and passwords excluded")
        # Fixed UTC day and marked rows isolate default and literal-search semantics.
        login_fixture = [str(uuid.uuid4()) for _ in range(4)]
        fixture_names = [f"MiXeD-{suffix}%p", f"MiXeD-{suffix}_u", f"MiXeD-{suffix} x",
                         f"MiXeD-{suffix}%outside"]
        sql("INSERT INTO security_login_events(id,user_id,username,method,outcome,status,created_at) VALUES " +
            ",".join(f"('{event}','{ids['student']}','{name}','local','{outcome}',200,'{created}')"
                     for event, name, outcome, created in
                     zip(login_fixture, fixture_names, ("success", "failure", "success", "success"),
                         ("2040-01-02 00:00:00+00", "2040-01-02 09:00:00+00",
                          "2040-01-02 23:59:59.999999+00", "2040-01-03 00:00:00+00"))))
        def dated_logins(**query):
            params = {"date_from": "2040-01-02", "date_to": "2040-01-02", **query}
            return admin("GET", "records/logins?" + urlencode(params))

        default = dated_logins()
        check(default == dated_logins(search="", filter="") and default["total"] == 3 and
              [row["id"] for row in default["items"]] == login_fixture[2::-1],
              "default login list equals explicit empty filters and preserves inclusive UTC day and order")
        for needle, expected in ((f"mixed-{suffix}%", 0), (f"mixed-{suffix}_", 1),
                                 (f"mixed-{suffix} ", 2)):
            page = dated_logins(search=needle)
            check(page["total"] == 1 and page["items"][0]["id"] == login_fixture[expected],
                  "login text preserves case-folding and literal percent, underscore and whitespace")
        failure = dated_logins(filter="failure")
        check(failure["total"] == 1 and failure["items"][0]["id"] == login_fixture[1],
              "filter-only login query keeps the original outcome predicate")

        records = admin("GET", "records/alerts?filter=unread")
        count = admin("GET", "records/alerts?count_only=true")
        check(count == {"unread": records["unread"]},
              "unread alert count matches the list without returning records")
        request("GET", "/admin/security/records/alerts?count_only=true", 401,
                cookie=cookies["teacher"])
        request("GET", "/admin/security/records/alerts?count_only=true", 401)
        admin("GET", "records/sessions?count_only=true", 400)
        alert = next(a for a in records["items"] if a["kind"] == "login_blocked")
        admin("POST", "alerts/" + alert["id"], data={})
        check(sql(f"SELECT acknowledged_at IS NOT NULL FROM security_alerts WHERE id='{alert['id']}'") == "t",
              "administrator acknowledges alert")
        count = admin("GET", "records/alerts?count_only=true")
        check(count["unread"] == admin("GET", "records/alerts?filter=unread")["unread"],
              "unread alert count reflects acknowledgement")
        request("POST", "/auth/ldap", 429, origin=ORIGIN,
                data={"username": username, "password": password})
        check(sql(f"SELECT count(*) FROM security_alerts WHERE kind='login_blocked' AND acknowledged_at IS NULL") != "0",
              "a subsequent abnormal login is reported as unacknowledged")

        # A successful real login records the session metadata and no credential.
        change(login_account_limit=10000)
        req = urllib.request.Request(ROOT + "/auth/admin",
                                     data=json.dumps({"token": os.environ["ADMIN_TOKEN"]}).encode(),
                                     headers={"Origin": ORIGIN, "Content-Type": "application/json",
                                              "User-Agent": "security-test-login"}, method="POST")
        with urllib.request.urlopen(req, timeout=20) as resp:
            jar = SimpleCookie()
            jar.load(resp.headers["Set-Cookie"])
            session = jar["smartcourse_session"].value
        check(any(v["outcome"] == "success" for v in
                  admin("GET", "records/logins?search=security-test-login")["items"]),
              "successful login recorded")
        request("POST", "/auth/logout", 204, cookie=session, origin=ORIGIN, data={})
        check(sql(f"SELECT count(*) FROM audit_log WHERE details->>'user_id'='{ids['teacher']}' AND details ? 'before' AND details ? 'after'") != "0",
              "account and role audit contains before and after")
        old_alert, old_job = str(uuid.uuid4()), str(uuid.uuid4())
        change(audit_retention_days=1, login_retention_days=1, alert_retention_days=1,
               job_log_retention_days=1)
        sql(f"INSERT INTO security_alerts(id,kind,dedup_key,message,created_at,last_seen) VALUES ('{old_alert}','security_test','{old_alert}','old alert',now()-interval '2 days',now()-interval '2 days');"
            f"INSERT INTO jobs(id,kind,payload,status,log,updated_at) VALUES ('{old_job}','security_test','{{}}','completed','old log',now()-interval '2 days');")
        sql(f"INSERT INTO audit_log(id,actor_id,action,details,created_at) VALUES ('{old_audit}','{ids['admin']}','security_test','{{}}',now()-interval '2 days');"
            f"INSERT INTO security_login_events(id,username,method,outcome,status,created_at) VALUES ('{old_log}','{username}','ldap','failure',403,now()-interval '2 days');")
        admin("POST", "cleanup", data={})
        check(sql(f"SELECT count(*) FROM audit_log WHERE id='{old_audit}'") == "0" and
              sql(f"SELECT count(*) FROM security_login_events WHERE id='{old_log}'") == "0",
              "retention cleanup removes expired audit and login records")
        check(sql(f"SELECT count(*) FROM security_alerts WHERE id='{old_alert}'") == "0" and
              sql(f"SELECT log IS NULL FROM jobs WHERE id='{old_job}'") == "t",
              "retention cleanup removes old alerts and clears job logs while retaining job records")
        sql(f"DELETE FROM jobs WHERE id='{old_job}'")
        print("PASS security administration HTTP regression", flush=True)
    finally:
        if initial is not None:
            before = admin("GET", "policy")
            admin("PATCH", "policy", data={"previous": before, "policy": initial})
        if upload_id:
            sql(f"DELETE FROM uploads WHERE id='{upload_id}'")
        joined = ",".join("'" + x + "'" for x in ids.values())
        sql(f"DELETE FROM sessions WHERE user_id IN ({joined});"
            f"DELETE FROM integration_tokens WHERE user_id IN ({joined});"
            f"DELETE FROM audit_log WHERE actor_id IN ({joined});"
            f"DELETE FROM security_login_events WHERE user_id IN ({joined}) OR username='absent-{suffix}';"
            f"DELETE FROM security_login_limits WHERE bucket='account:absent-{suffix}';"
            f"UPDATE system_settings SET updated_by=NULL WHERE updated_by IN ({joined});"
            f"DELETE FROM users WHERE id IN ({joined});")


if __name__ == "__main__":
    main()
