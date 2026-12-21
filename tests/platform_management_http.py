"""Grade rules, model provider routing, concurrent quota enforcement and SMTP delivery."""
import base64
import email
from email.policy import default as mail_policy
import http.server
import json
import os
import socketserver
import ssl
import subprocess
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from integrations_http import ORIGIN, check, request, sql


class ModelHandler(http.server.BaseHTTPRequestHandler):
    calls = []
    messages = []
    fail = False

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.calls.append((body["model"], self.headers.get("Authorization")))
        self.messages.append(body.get("messages", []))
        if self.fail:
            self.send_error(503, "Provider temporarily unavailable")
            return
        response = json.dumps({
            "choices": [{"message": {"content": "# 教学设计\n教学目标及学习活动。"}}],
            "usage": {"prompt_tokens": 12, "completion_tokens": 8, "total_tokens": 20},
        }).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(response)))
        self.end_headers()
        self.wfile.write(response)

    def log_message(self, *args):
        pass


class MailServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def get_request(self):
        sock, address = super().get_request()
        return self.context.wrap_socket(sock, server_side=True), address


class MailHandler(socketserver.StreamRequestHandler):
    deliveries = []
    auth = []

    def send(self, line):
        self.wfile.write(line.encode() + b"\r\n")
        self.wfile.flush()

    def handle(self):
        self.send("220 localhost ESMTP fixture")
        recipient = None
        while True:
            line = self.rfile.readline()
            if not line:
                return
            command = line.decode().strip()
            upper = command.upper()
            if upper.startswith("EHLO "):
                self.send("250-localhost")
                self.send("250 AUTH PLAIN")
            elif upper.startswith("AUTH PLAIN"):
                fields = command.split(maxsplit=2)
                if len(fields) < 3:
                    self.send("334 ")
                    fields.append(self.rfile.readline().decode().strip())
                credential = base64.b64decode(fields[2])
                self.auth.append(credential)
                self.send("235 2.7.0 Authenticated")
            elif upper.startswith("MAIL FROM:"):
                self.send("250 2.1.0 OK")
            elif upper.startswith("RCPT TO:"):
                recipient = command
                self.send("250 2.1.5 OK")
            elif upper == "DATA":
                self.send("354 End data with <CRLF>.<CRLF>")
                lines = []
                while True:
                    data = self.rfile.readline()
                    if not data or data == b".\r\n":
                        break
                    lines.append(data)
                message = email.message_from_bytes(b"".join(lines), policy=mail_policy)
                held_subject = getattr(self.server, "held_subject", None)
                if held_subject and held_subject in message["Subject"]:
                    self.server.delivery_started.set()
                    if not self.server.finish_delivery.wait(15) or self.server.reject_delivery:
                        self.send("451 4.3.0 Try again later")
                        continue
                self.deliveries.append((recipient, message))
                self.send("250 2.0.0 Queued")
            elif upper == "QUIT":
                self.send("221 Bye")
                return
            else:
                self.send("250 OK")


def verify_scheduled_tasks_and_priorities(api, student, suffix):
    endpoint = "/admin/scheduled-tasks"
    task = endpoint + "/learning_insights"
    api("student", "GET", endpoint, 403)
    api("teacher", "PATCH", task, 403, data={"enabled": False})
    api("student", "GET", task + "/runs", 403)
    items = api("admin", "GET", endpoint)["items"]
    check(len(items) == 12, "scheduled task registry contains all built-in tasks")
    check(not next(t for t in items if t["task_key"] == "exam_submission")["manageable"], "automatic exam submission is protected")
    api("admin", "PATCH", endpoint + "/exam_submission", 400, data={"enabled": False})
    api("admin", "PATCH", endpoint + "/unknown", 400, data={"enabled": False})
    api("admin", "PATCH", task, 400, data={"interval_seconds": 0})
    api("admin", "PATCH", task, 400, data={"interval_seconds": 86401})
    try:
        api("admin", "PATCH", task, data={"enabled": False, "interval_seconds": 120})
        api("admin", "PATCH", task, 400, data={"run_now": True})
        paused = next(t for t in api("admin", "GET", endpoint)["items"] if t["task_key"] == "learning_insights")
        check(not paused["enabled"] and paused["interval_seconds"] == 120 and paused["next_run_at"] is None, "pause and interval persist")
        # Allow an already-running scan to finish before measuring paused dispatch.
        for _ in range(100):
            if sql("SELECT last_status<>'running' FROM scheduled_tasks WHERE task_key='learning_insights'") == "t":
                break
            time.sleep(0.1)
        before = int(sql("SELECT run_count FROM scheduled_tasks WHERE task_key='learning_insights'"))
        time.sleep(2.2)
        check(int(sql("SELECT run_count FROM scheduled_tasks WHERE task_key='learning_insights'")) == before, "paused maintenance is not dispatched")
        api("admin", "PATCH", task, data={"enabled": True, "run_now": True})
        for _ in range(150):
            if int(sql("SELECT run_count FROM scheduled_tasks WHERE task_key='learning_insights'")) > before:
                break
            time.sleep(0.1)
        check(int(sql("SELECT run_count FROM scheduled_tasks WHERE task_key='learning_insights'")) > before, "manual request is executed by the real API scheduler")
        runs = api("admin", "GET", task + "/runs")["items"]
        check(bool(runs) and runs[0]["succeeded"], "scheduled task execution history records completion")
    finally:
        api("admin", "PATCH", task, data={"enabled": True, "reset_interval": True})
    check(sql("SELECT interval_seconds IS NULL FROM scheduled_tasks WHERE task_key='learning_insights'") == "t", "default interval restored")

    first, second, completed = [str(uuid.uuid4()) for _ in range(3)]
    sql(f"""
        INSERT INTO jobs(id,kind,payload,status,owner_id,available_at) VALUES
        ('{first}','document','{{}}','queued','{student}',now()+interval '1 day'),
        ('{second}','document','{{}}','queued','{student}',now()+interval '1 day'),
        ('{completed}','document','{{}}','completed','{student}',now()+interval '1 day');
    """)
    priority = "/admin/jobs/priority"
    try:
        api("student", "PATCH", priority, 403, data={"ids": [first], "priority": 9})
        api("admin", "PATCH", priority, 400, data={"ids": [], "priority": 9})
        api("admin", "PATCH", priority, 400, data={"ids": [first, completed], "priority": 9})
        check(sql(f"SELECT priority FROM jobs WHERE id='{first}'") == "0", "invalid priority batch is atomic")
        result = api("admin", "PATCH", priority, data={"ids": [first, second, first], "priority": 9})
        check(result["updated"] == 2, "bulk priority deduplicates job IDs")
        rows = api("admin", "GET", "/admin/jobs?filter=queued&secondary_filter=document&priority=9&sort=priority&direction=desc&page_size=500")["items"]
        check({first, second}.issubset({row["id"] for row in rows}) and all(row["priority"] == 9 for row in rows), "priority filter applies before pagination")
        role_name = "Scheduled task access " + suffix
        role_id = api("admin", "POST", "/admin/roles", data={"name": role_name, "permissions": ["system.jobs.read"]})["id"]
        try:
            api("admin", "POST", "/admin/role-assignments", data={
                "username": "pm-teacher-" + suffix, "role_id": role_id, "scope_kind": "global"
            })
            api("teacher", "GET", endpoint)
            api("teacher", "GET", task + "/runs")
            api("teacher", "PATCH", task, 403, data={"reset_interval": True})
            api("teacher", "PATCH", priority, 403, data={"ids": [first], "priority": 4})
            cancel = {"ids": [first], "action": "cancel"}
            api("teacher", "POST", "/admin/jobs/batch", 403, data=cancel)
            api("admin", "POST", "/admin/roles", data={
                "id": role_id, "name": role_name, "permissions": ["system.jobs.read", "system.jobs.write"]
            })
            api("teacher", "PATCH", task, data={"reset_interval": True})
            api("teacher", "PATCH", endpoint + "/exam_submission", 400, data={"enabled": False})
            updated = api("teacher", "PATCH", priority, data={"ids": [first], "priority": 4})
            check(updated["updated"] == 1, "delegated queue manager can change priorities")
            cancelled = api("teacher", "POST", "/admin/jobs/batch", data=cancel)
            check(cancelled["succeeded"] == 1, "delegated queue manager can cancel another user's job")
        finally:
            api("admin", "DELETE", "/admin/roles/" + role_id)
    finally:
        sql(f"DELETE FROM jobs WHERE id IN ('{first}','{second}','{completed}')")


def verify_malformed_utc_day_pair(api, endpoint, valid_day):
    """Malformed day syntax and impossible calendar dates must fail on either bound."""
    from urllib.parse import urlencode
    separator = "&" if "?" in endpoint else "?"
    for invalid in ("not-a-date", "2041-02-29"):
        for params in ({"date_from": invalid, "date_to": valid_day},
                       {"date_from": valid_day, "date_to": invalid}):
            # Axum can reject malformed dates before the endpoint JSON handler.
            body = api("admin", "GET", endpoint + separator + urlencode(params), 400, decode_json=False)
            check(bool(body), "malformed UTC day rejected before list query")

def verify_admin_date_filters(api, admin, student, suffix):
    """Real isolated API/PG regression; fixtures occupy only a unique synthetic future day."""
    prefix = suffix[:8]
    ids = [f"{prefix}-0000-4000-8000-{i:012d}" for i in range(1, 7)]
    audit_ids = [str(uuid.uuid4()) for _ in range(4)]
    times = ["2040-06-14 23:59:59.999999+00", "2040-06-15 00:00:00+00",
             "2040-06-15 23:59:59.999999+00", "2040-06-16 00:00:00+00"]
    action = "fixture_admin_date_" + suffix
    job_rows = [(ids[i], times[i], 0, "document") for i in range(4)] + [
        (ids[4], times[1], 1, "document"), (ids[5], times[1], 0, "video")]
    job_values = ",".join(
        f"('{rid}','{kind}','{{}}','completed','{student}',0,'2040-06-01T00:00:00Z','{ts}', '{ts}',{priority})"
        for rid, ts, priority, kind in job_rows)
    audit_values = ",".join(
        f"('{rid}','{admin}','{action}','{{}}','{ts}')"
        for rid, ts in zip(audit_ids, times))
    date = "date_from=2040-06-15&date_to=2040-06-15"
    try:
        sql(f"""INSERT INTO jobs(id,kind,payload,status,owner_id,progress,created_at,updated_at,available_at,priority) VALUES {job_values};
                 INSERT INTO audit_log(id,actor_id,action,details,created_at) VALUES {audit_values};""")
        jq = f"/admin/jobs?search={prefix}&filter=completed&secondary_filter=document&priority=0&sort=updated&direction=asc"
        aq = f"/admin/audit?search={action}&secondary_filter={action}&sort=created&direction=asc"
        for path, expected_ids in ((jq, ids[:4]), (aq, audit_ids)):
            api("student", "GET", path + "&" + date, 403)
            api("admin", "GET", path + "&date_from=2040-06-16&date_to=2040-06-15", 400)
            verify_malformed_utc_day_pair(api, path, '2040-06-15')
            one = api("admin", "GET", path + "&date_from=2040-06-15")
            check(one["total"] == 3 and {r["id"] for r in one["items"]} == set(expected_ids[1:]), "one-sided UTC lower boundary")
            other = api("admin", "GET", path + "&date_to=2040-06-15")
            check(other["total"] == 3 and {r["id"] for r in other["items"]} == set(expected_ids[:3]), "one-sided UTC upper boundary")
            for page in (1, 2):
                result = api("admin", "GET", path + "&" + date + f"&page={page}&page_size=1")
                check(result["total"] == 2 and [r["id"] for r in result["items"]] == [expected_ids[page]], "compound time range count and stable paginated row")
            empty = api("admin", "GET", path + "&date_from=2040-06-17")
            check(empty["total"] == 0 and empty["items"] == [], "empty interval")
        filtered = api("admin", "GET", f"/admin/audit?secondary_filter={action}&" + date)
        check(filtered["total"] == 2, "audit no-search fast count tracks date predicate")
    finally:
        sql("DELETE FROM jobs WHERE id IN (" + ",".join(f"'{rid}'" for rid in ids) + ");"
            "DELETE FROM audit_log WHERE id IN (" + ",".join(f"'{rid}'" for rid in audit_ids) + ");")


def verify_ai_call_dates(api, suffix):
    """Isolated real API/PG regression covering retained history, not production data."""
    label = "fixture-ai-date-" + suffix
    ids = [str(uuid.uuid4()) for _ in range(7)]
    synthetic_lease = str(uuid.uuid4())
    rows = [
        ("assistant", "success", "2000-06-14 23:59:59.999999+00"),
        ("assistant", "success", "2000-06-15 00:00:00+00"),
        ("assistant", "success", "2000-06-15 23:59:59.999999+00"),
        ("assistant", "success", "2000-06-16 00:00:00+00"),
        ("assistant", "failed", "2000-06-15 01:00:00+00"),
        ("teaching", "success", "2000-06-15 01:00:00+00"),
    ]
    values = ",".join(
        f"('{rid}','teacher','{feature}','{label}','fixture-model','{state}','{ts}','{ts}','{synthetic_lease}')"
        for rid, (feature, state, ts) in zip(ids, rows))
    values += f",('{ids[-1]}','teacher','assistant','{label}','fixture-model','success',now()-interval '2 days',now()-interval '2 days','{synthetic_lease}')"
    endpoint = f"/admin/ai-calls?search={label}"
    filtered = endpoint + "&feature=assistant&status=success"
    day = "&date_from=2000-06-15&date_to=2000-06-15"
    try:
        sql(f"INSERT INTO ai_model_usage(id,platform_role,feature,provider_name,model,status,created_at,finished_at,job_lease) VALUES {values};")
        current = api("admin", "GET", endpoint)
        check(current["total"] == 1 and current["items"][0]["id"] == ids[-1], "AI call default remains rolling 30 days")
        api("student", "GET", filtered + day, 403)
        for invalid in ("&date_from=2000-06-15", "&date_from=2000-06-16&date_to=2000-06-15",
                        "&date_from=2000-01-01&date_to=2000-12-31"):
            api("admin", "GET", endpoint + invalid, 400)
        verify_malformed_utc_day_pair(api, endpoint, '2000-06-15')
        maximum = api("admin", "GET", endpoint + "&date_from=2000-01-01&date_to=2000-12-30")
        check(maximum["total"] == 6, "365 inclusive UTC days allow older retained records")
        for page in (1, 2):
            result = api("admin", "GET", filtered + day + f"&page_size=1&page={page}")
            check(result["total"] == 2 and [r["id"] for r in result["items"]] == [ids[3-page]],
                  "historical date, feature, status, search and pagination compose")
            check("job_lease" not in result["items"][0], "list retains existing job lease masking")
        detail = api("admin", "GET", "/admin/ai-calls/" + ids[1])
        check(detail["item"]["id"] == ids[1] and "job_lease" not in detail["item"], "detail scope and masking unchanged")
    finally:
        sql("DELETE FROM ai_model_usage WHERE id IN (" + ",".join(f"'{rid}'" for rid in ids) + ");")


def verify_ai_empty_search_count(api, student, classroom, suffix):
    """Retained synthetic data: prove omitted/empty count and unchanged joined search semantics."""
    from urllib.parse import urlencode
    ids = [str(uuid.uuid4()) for _ in range(6)]
    missing_class = str(uuid.uuid4())
    label = "fixture-ai-count-" + suffix
    lease = str(uuid.uuid4())
    base = "/admin/ai-calls?" + urlencode({"date_from":"2001-07-02","date_to":"2001-07-02","feature":"assistant"})
    try:
        sql(f"""INSERT INTO ai_model_usage(id,user_id,class_id,platform_role,feature,provider_name,model,status,created_at,job_lease) VALUES
            ('{ids[0]}','{student}','{classroom}','teacher','assistant','{label}','fixture-model','success','2001-07-02T00:00:00Z','{lease}'),
            ('{ids[1]}',NULL,NULL,'teacher','assistant','{label} double  space','fixture-model','success','2001-07-02T01:00:00Z','{lease}'),
            ('{ids[2]}',NULL,'{missing_class}','teacher','assistant','{label}','fixture-model','failed','2001-07-02T02:00:00Z','{lease}'),
            ('{ids[3]}',NULL,NULL,'teacher','assistant','{label}','fixture-model','pending','2001-07-02T03:00:00Z','{lease}'),
            ('{ids[4]}',NULL,'{classroom}','teacher','teaching','{label}','fixture-model','success','2001-07-02T04:00:00Z','{lease}'),
            ('{ids[5]}',NULL,NULL,'teacher','assistant','{label}','fixture-model','success','2001-07-03T00:00:00Z','{lease}')""")
        omitted=api("admin", "GET", base)
        explicit=api("admin", "GET", base+"&search=")
        expected=list(reversed(ids[:4]))
        check(omitted["total"]==explicit["total"]==4 and [r["id"] for r in omitted["items"]]==[r["id"] for r in explicit["items"]]==expected, "empty/omitted AI search count matches date-feature page including missing identity relations")
        page=api("admin", "GET", base+"&page_size=1&page=2")
        check(page["total"]==4 and [r["id"] for r in page["items"]]==[ids[2]], "optimized empty search count matches paginated results")
        whitespace=api("admin", "GET", base+"&search=%20%20")
        check(whitespace["total"]==1 and [r["id"] for r in whitespace["items"]]==[ids[1]], "nonempty whitespace search retains original literal search semantics")
        username=api("admin", "GET", base+"&"+urlencode({"search":"pm-student-"+suffix}))
        joined=api("admin", "GET", base+"&"+urlencode({"search":"Management test class"}))
        check(username["total"]==joined["total"]==1 and [r["id"] for r in username["items"]]==[r["id"] for r in joined["items"]]==[ids[0]], "nonempty AI search still matches joined user and class names")
        for status,expected_ids in [("success",ids[:2]),("failed",[ids[2]]),("interrupted",[ids[3]]),("pending",[])]:
            result=api("admin", "GET", base+"&status="+status)
            check(result["total"]==len(expected_ids) and {r["id"] for r in result["items"]}==set(expected_ids), "empty AI count preserves effective status filter "+status)
        check(all("job_lease" not in r for r in omitted["items"]), "optimized count leaves item masking unchanged")
        api("student", "GET", base, 403)
    finally:
        sql("DELETE FROM ai_model_usage WHERE id IN ("+",".join(f"'{rid}'" for rid in ids)+")")


def verify_scheduler_run_dates(api, suffix):
    key = "fixture_scheduler_history_" + suffix
    day = "2040-06-15"
    # An inert, synthetic disabled task is never scheduled. The first three
    # rows deliberately represent data older than the existing last-100 bound.
    retained = [("2040-06-14T23:59:59.999999Z", True), ("2040-06-15T00:00:00Z", True),
                ("2040-06-15T23:59:59.999999Z", False), ("2040-06-16T00:00:00Z", False)]
    retained += [("2040-06-17T00:00:00Z", True)] * 96
    entries = [("2040-06-15T12:00:00Z", False)] * 3 + retained
    values = ",".join(f"('{key}','{ts}','{ts}',{'true' if result else 'false'})" for ts, result in entries)
    path = f"/admin/scheduled-tasks/{key}/runs"
    role = None
    try:
        sql(f"""INSERT INTO scheduled_tasks(task_key,lock_id,scope,manageable,default_interval_seconds,enabled)
                 VALUES('{key}',2000000000,'api',true,3600,false);
                 INSERT INTO scheduled_task_runs(task_key,started_at,finished_at,succeeded) VALUES {values};""")
        check(len(api("admin", "GET", path)["items"]) == 100, "scheduler history default preserves last 100")
        query = f"?date_from={day}&date_to={day}"
        both = api("admin", "GET", path + query)["items"]
        check(len(both) == 2 and [r["succeeded"] for r in both] == [False, True], "UTC bounds retain stable id order and exclude pre-window history")
        for result, value in (("success", True), ("failed", False)):
            items = api("admin", "GET", path + query + "&result=" + result)["items"]
            check(len(items) == 1 and items[0]["succeeded"] is value, "scheduler history compound date and result")
        api("admin", "GET", path + "?date_from=2040-06-16&date_to=2040-06-15", 400)
        verify_malformed_utc_day_pair(api, path, day)
        api("admin", "GET", path + "?result=unknown", 400)
        api("student", "GET", path + query, 403)
        role = api("admin", "POST", "/admin/roles", data={"name": "Scheduler date read " + suffix, "permissions": ["system.jobs.read"]})["id"]
        api("admin", "POST", "/admin/role-assignments", data={"username": "pm-teacher-" + suffix, "role_id": role, "scope_kind": "global"})
        check(len(api("teacher", "GET", path + query)["items"]) == 2, "delegated scheduler read scope unchanged")
        api("teacher", "PATCH", f"/admin/scheduled-tasks/{key}", 403, data={"enabled": True})
    finally:
        if role:
            api("admin", "DELETE", "/admin/roles/" + role)
        sql(f"DELETE FROM scheduled_tasks WHERE task_key='{key}';")


def main():
    suffix = uuid.uuid4().hex
    admin, teacher, student, outsider, classroom, course, item = [str(uuid.uuid4()) for _ in range(7)]
    cookies = {role: uuid.uuid4().hex for role in ("admin", "teacher", "student", "outsider")}
    department = "Management " + suffix
    address = "student-" + suffix + "@example.test"
    sql(f"""
        INSERT INTO users(id,username,display_name,platform_role,department,email) VALUES
        ('{admin}','pm-admin-{suffix}','Management administrator','admin','',''),
        ('{teacher}','pm-teacher-{suffix}','Management teacher','teacher','{department}',''),
        ('{student}','pm-student-{suffix}','Management student','student','{department}','{address}'),
        ('{outsider}','pm-outsider-{suffix}','Other student','student','Other','');
        INSERT INTO sessions(token,user_id,expires_at) VALUES
        ('{cookies['admin']}','{admin}',now()+interval '1 hour'),
        ('{cookies['teacher']}','{teacher}',now()+interval '1 hour'),
        ('{cookies['student']}','{student}',now()+interval '1 hour'),
        ('{cookies['outsider']}','{outsider}',now()+interval '1 hour');
        INSERT INTO classes(id,owner_id,name) VALUES ('{classroom}','{teacher}','Management test class');
        INSERT INTO members(class_id,user_id,role,status) VALUES
        ('{classroom}','{teacher}','teacher','active'),('{classroom}','{student}','student','active');
        INSERT INTO collections(id,owner_id,name,kind,published) VALUES ('{course}','{teacher}','Management course','course',true);
        INSERT INTO class_collections(class_id,collection_id) VALUES ('{classroom}','{course}');
        INSERT INTO items(id,collection_id,title,kind,body_markdown) VALUES ('{item}','{course}','Management course item','content','Course material');
    """)
    def api(role, method, path, expected=200, data=None, *, decode_json=True):
        return request(method, path, expected, cookie=cookies[role], data=data, origin=ORIGIN, decode_json=decode_json)
    verify_scheduled_tasks_and_priorities(api, student, suffix)
    verify_admin_date_filters(api, admin, student, suffix)
    verify_ai_call_dates(api, suffix)
    verify_ai_empty_search_count(api, student, classroom, suffix)
    verify_scheduler_run_dates(api, suffix)
    grade_path = f"/classes/{classroom}/grade-calculation"
    smtp_path = "/admin/smtp"
    ai_path = "/admin/ai-management"
    providers = []
    smtp = None
    model = http.server.ThreadingHTTPServer(("127.0.0.1", 0), ModelHandler)
    threading.Thread(target=model.serve_forever, daemon=True).start()
    try:
        for path in (ai_path, "/admin/ai-usage", "/admin/announcements", smtp_path, f"/admin/users/{student}/details"):
            api("teacher", "GET", path, 403)
            api("student", "GET", path, 403)
        api("student", "GET", grade_path, 403)
        api("outsider", "GET", grade_path, 403)
        assessments = {kind: str(uuid.uuid4()) for kind in ("homework", "lab", "exam")}
        for kind, assessment in assessments.items():
            sql(f"""INSERT INTO assessments(id,class_id,title,mode,published,config)
              VALUES ('{assessment}','{classroom}','{kind}','{kind}',true,
              jsonb_build_object('closes_at',now()-interval '1 day'));""")
            if kind != "lab":
                score = 80 if kind == "homework" else 100
                attempt = str(uuid.uuid4())
                sql(f"""INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token)
                  VALUES ('{attempt}','{assessment}','{student}','graded','[{{"id":"q","points":100}}]',{score},
                  now()-interval '1 day',now()-interval '2 days','fixture');""")
        result = api("teacher", "GET", grade_path)
        check(result["items"][0]["score"] == 72.0, "weighted grade includes missing laboratory as zero")
        check(not result["items"][0]["provisional"], "all assessment deadlines elapsed")
        future = str(uuid.uuid4())
        sql(f"""INSERT INTO assessments(id,class_id,title,mode,published,config)
          VALUES ('{future}','{classroom}','Future homework','homework',true,
          jsonb_build_object('opens_at',now()+interval '1 day','closes_at',now()+interval '2 days'));""")
        check(api("teacher", "GET", grade_path)["items"][0]["provisional"], "future published assessment keeps grade provisional")
        sql(f"DELETE FROM assessments WHERE id='{future}'")
        rules = result["rules"]
        rules["absence"] = "exclude"
        api("teacher", "PATCH", grade_path, data=rules)
        check(api("teacher", "GET", grade_path)["items"][0]["score"] == 90.0, "excluded absence normalizes weights")
        api("teacher", "PATCH", grade_path, 400, data={**rules, "weights": [10, 20, 30]})
        details = api("admin", "GET", f"/admin/users/{student}/details")
        check(details["profile"]["id"] == student and details["classes"][0]["id"] == classroom, "user details include teaching relationship")
        check(details["counts"]["attempts"] == 2, "user detail assessment count")
        random_attempt = str(uuid.uuid4())
        homework = assessments["homework"]
        sql(f"""INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token)
          VALUES ('{random_attempt}','{homework}','{student}','graded','[{{"id":"q","points":50}}]',45,
          now()-interval '1 day',now()-interval '3 days','fixture');""")
        check(api("teacher", "GET", grade_path)["items"][0]["score"] == 95.0, "highest selects normalized random paper score")
        gradebook = api("teacher", "GET", f"/classes/{classroom}/gradebook")
        check(gradebook["students"][0]["grades"][homework]["attempt_id"] == random_attempt, "gradebook selects normalized score")
        stats_path = f"/classes/{classroom}/assessment-statistics?assessment_id={homework}"
        check(next(x for x in api("teacher", "GET", stats_path)["attempts"] if x["selected"])["id"] == random_attempt, "legacy statistics selects normalized score")
        check(api("teacher", "GET", stats_path+"&summary=true&view=attempts")["attempts"][0]["id"] == random_attempt, "paginated statistics selects normalized score")
        sql(f"UPDATE assessments SET config=config||'{{\"score_policy\":\"latest\"}}'::jsonb WHERE id='{homework}'")
        check(api("teacher", "GET", grade_path)["items"][0]["score"] == 90.0, "latest strategy retains chronological ordering")
        sql(f"UPDATE assessments SET config=config-'score_policy' WHERE id='{homework}'; DELETE FROM attempts WHERE id='{random_attempt}'")
        pending_attempt = str(uuid.uuid4())
        sql(f"""INSERT INTO attempts(id,assessment_id,user_id,status,questions,deadline,submitted_at,session_token)
          VALUES ('{pending_attempt}','{homework}','{student}','submitted','[{{"id":"q","points":50}}]',
          now()-interval '1 day',now()-interval '1 day','fixture')""")
        pending_grade = api("teacher", "GET", grade_path)["items"][0]
        check(pending_grade["score"] == 90.0 and pending_grade["provisional"], "ungraded attempt leaves selected grade provisional")
        sql(f"DELETE FROM attempts WHERE id='{pending_attempt}'")
        check(api("teacher", "GET", grade_path+"?limit=1&offset=0")["total"] == 1, "grade calculation reports total")
        check(api("teacher", "GET", grade_path+"?limit=1&offset=1")["items"] == [], "grade pagination beyond end")
        gradebook_path = f"/classes/{classroom}/gradebook"
        check(api("teacher", "GET", gradebook_path+"?limit=1")["total"] == 1, "gradebook reports total")
        check(api("teacher", "GET", gradebook_path+"?limit=1&offset=1")["students"] == [], "gradebook pagination beyond end")
        check(api("teacher", "GET", gradebook_path+"?view=export&search=Management")["students"][0]["id"] == student, "gradebook export filters students")
        api("teacher", "GET", gradebook_path+"?limit=201", 400)
        check(api("teacher", "GET", grade_path+"?view=export&search=Management")["items"][0]["id"] == student, "grade export filters students")
        check(api("teacher", "GET", grade_path+"?search=nonexistent-student")["total"] == 0, "grade search excludes nonmatching students")
        api("teacher", "GET", grade_path+"?limit=201", 400)
        api("student", "GET", grade_path+"?view=export", 403)
        paging_class = str(uuid.uuid4())
        sql(f"""INSERT INTO classes(id,owner_id,name) VALUES ('{paging_class}','{teacher}','Grade pagination fixture');
          INSERT INTO members(class_id,user_id,role,status) VALUES
          ('{paging_class}','{teacher}','teacher','active'),('{paging_class}','{student}','student','active'),('{paging_class}','{outsider}','student','active')""")
        for endpoint, key in (("gradebook", "students"), ("grade-calculation", "items")):
            paging_path = f"/classes/{paging_class}/{endpoint}"
            first_page = api("teacher", "GET", paging_path+"?limit=1&offset=0")
            second_page = api("teacher", "GET", paging_path+"?limit=1&offset=1")
            check(first_page["total"] == second_page["total"] == 2, "student count independent of page size")
            check({first_page[key][0]["id"], second_page[key][0]["id"]} == {student, outsider}, "student pages are disjoint")
            exported = api("teacher", "GET", paging_path+"?view=export")
            check([x["id"] for x in exported[key]] == [first_page[key][0]["id"], second_page[key][0]["id"]], "export preserves pagination ordering")
            check(api("teacher", "GET", paging_path+"?search=pm-outsider-")["total"] == 1, "student username search")
        sql(f"DELETE FROM user_notifications WHERE class_id='{paging_class}'; DELETE FROM members WHERE class_id='{paging_class}'; DELETE FROM classes WHERE id='{paging_class}'")
        # Existing attachments remain editable after a smaller course upload limit is configured.
        comment_path = f"/classes/{classroom}/comments"
        previous_asset, new_asset = (str(uuid.uuid4()) for _ in range(2))
        sql(f"""INSERT INTO assets(id,owner_id,name,path,media_type,state,size) VALUES
          ('{previous_asset}','{student}','historic.webp','fixture/{previous_asset}','image/webp','ready',2097152),
          ('{new_asset}','{student}','new.webp','fixture/{new_asset}','image/webp','ready',2097152);
          UPDATE classes SET attachment_max_mib=4 WHERE id='{classroom}';""")
        comment = api("student", "POST", comment_path, data={"body": "Initial comment", "images": [previous_asset]})["id"]
        edit_path = comment_path+"/"+comment
        sql(f"UPDATE classes SET attachment_max_mib=1 WHERE id='{classroom}'")
        api("student", "PATCH", edit_path, data={"body": "Edit without attachment field"})
        read_comment = lambda: next(x for x in api("student", "GET", comment_path)["items"] if x["id"] == comment)
        check([x["id"] for x in read_comment()["images"]] == [previous_asset], "omitting images retains historical attachment")
        api("student", "PATCH", edit_path, data={"body": "Edit retained attachment", "images": [previous_asset]})
        api("student", "PATCH", edit_path, 400, data={"body": "Invalid addition", "images": [previous_asset, new_asset]})
        check(read_comment()["body"] == "Edit retained attachment", "failed attachment update preserves comment")
        api("student", "PATCH", edit_path, 400, data={"deleted": "false"})
        api("student", "PATCH", edit_path, 400, data={"body": 42, "images": [previous_asset]})
        api("student", "PATCH", edit_path, data={"images": []})
        check(read_comment()["body"] == "Edit retained attachment" and read_comment()["images"] == [], "empty images clears attachments and preserves body")
        sql(f"DELETE FROM comments WHERE id='{comment}'; DELETE FROM assets WHERE id IN ('{previous_asset}','{new_asset}'); UPDATE classes SET attachment_max_mib=NULL WHERE id='{classroom}'")
        comment_ids = sorted(str(uuid.uuid4()) for _ in range(6))
        try:
            values = ",".join(f"('{cid}','{classroom}','{student}','class','page-{i}','2026-01-01 00:00:00+00',"
                              + (f"'{comment_ids[0]}')" if i == 5 else "NULL)")
                              for i, cid in enumerate(comment_ids))
            sql("INSERT INTO comments(id,class_id,author_id,target_kind,body,created_at,parent_id) VALUES " + values)
            latest = api("student", "GET", comment_path+"?newest=true&limit=2")
            check([m["id"] for m in latest["items"]] == comment_ids[-2:][::-1] and latest["more"], "discussion starts with newest comments")
            check(latest["items"][0]["parent"]["body"] == "page-0", "reply includes the parent outside the current page")
            legacy = api("student", "GET", comment_path+"?offset=2&limit=2")
            check([m["id"] for m in legacy["items"]] == comment_ids[2:4], "legacy ascending offset pagination is preserved")
            from urllib.parse import urlencode
            cursor_query = lambda cursor: comment_path+"?newest=true&limit=2&"+urlencode({"before_time": cursor["time"], "before_id": cursor["id"]})
            cursor = latest["next_before"]
            sql(f"DELETE FROM comments WHERE id='{cursor['id']}'")
            middle = api("student", "GET", cursor_query(cursor))
            check([m["id"] for m in middle["items"]] == comment_ids[2:4][::-1] and middle["more"], "cursor survives deletion of the last loaded comment")
            oldest = api("student", "GET", cursor_query(middle["next_before"]))
            check([m["id"] for m in oldest["items"]] == comment_ids[:2][::-1] and not oldest["more"] and oldest["next_before"] is None, "exact final page has no additional cursor")
            api("student", "GET", comment_path+"?newest=true&before_id="+comment_ids[1], 400)
            api("student", "PATCH", comment_path+"/"+comment_ids[0], data={"deleted": True})
            single = api("student", "GET", comment_path+"?comment_id="+comment_ids[0])
            check(len(single["items"]) == 1 and single["items"][0]["deleted"] and single["items"][0]["body"] == "", "individual comment refresh includes deletion state")
            latest = api("student", "GET", comment_path+"?newest=true&limit=2")
            check(latest["items"][0]["parent"]["deleted"] and latest["items"][0]["parent"]["body"] == "", "deleted parent quote excludes its original content")
            api("student", "PATCH", comment_path+"/"+comment_ids[0], data={"deleted": False})
            check(api("student", "GET", comment_path+"?comment_id="+comment_ids[0])["items"][0]["body"] == "page-0", "restored comment refresh includes original body")
        finally:
            sql("DELETE FROM comments WHERE id IN (" + ",".join("'"+cid+"'" for cid in comment_ids) + ")")
        audience = {"roles": ["student"], "departments": [department], "classes": [classroom]}
        api("admin", "POST", "/admin/announcements", 400, data={"title": "Invalid", "body": "No audience", "audience": {}})
        api("admin", "POST", "/admin/announcements", 400, data={"title": "Invalid", "body": "Ambiguous audience", "audience": audience, "all_users": True})
        sql(f"UPDATE users SET enabled=false,department='{department}' WHERE id='{outsider}'; INSERT INTO members(class_id,user_id,role,status) VALUES ('{classroom}','{outsider}','student','active')")
        check(sql(f"SELECT count(*) FROM user_notifications WHERE user_id='{outsider}'") == "0", "disabled account receives no membership notification")
        smtp_cert = os.environ["SMARTCOURSE_SMTP_CERT"]
        smtp_key = os.environ["SMARTCOURSE_SMTP_KEY"]
        smtp = MailServer(("127.0.0.1", 0), MailHandler)
        smtp.context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        smtp.context.load_cert_chain(smtp_cert, smtp_key)
        threading.Thread(target=smtp.serve_forever, daemon=True).start()
        smtp_config = {
            "enabled": True, "url": f"smtps://localhost:{smtp.server_address[1]}",
            "username": "fixture", "password": "smtp-secret", "from": "mooc@example.test",
        }
        configured = api("admin", "PATCH", smtp_path, data=smtp_config)
        check(configured["password_configured"] and "smtp-secret" not in json.dumps(configured), "SMTP credential write only")
        api("admin", "POST", smtp_path + "/test", data={"to": address})
        check(len(MailHandler.deliveries) == 1, "test email delivered over verified TLS")
        delivered = MailHandler.deliveries[0][1]
        parts = {part.get_content_type(): part.get_payload(decode=True).decode("utf-8")
                 for part in delivered.walk() if not part.is_multipart()}
        check(delivered.get_content_type() == "multipart/alternative" and set(parts) == {"text/plain", "text/html"}, "mail provides HTML and plain-text alternatives")
        check("查看通知" in parts["text/html"] and "SMTP 邮件通知配置测试成功" in parts["text/plain"], "default mail contains branded layout and original notification")
        template = {"family": "mail", "category": "announcement", "name": "Mail fixture " + suffix,
                    "subject": "[{{site_name}}] {{title}}", "body": "通知模板 <样例>：{{body}}", "activate": True}
        for role in ("teacher", "student"):
            api(role, "GET", "/admin/templates?family=mail", 403)
            api(role, "POST", "/admin/templates", 403, data=template)
        api("admin", "POST", "/admin/templates", 400, data={**template, "body": "{{unknown}} {{body}}"})
        preview = api("admin", "POST", "/admin/templates/preview", data=template)
        check("&lt;样例&gt;" in preview["html"] and "<样例>" in preview["plain"], "template preview escapes HTML content")
        v1 = api("admin", "POST", "/admin/templates", data=template)["version"]
        v2 = api("admin", "POST", "/admin/templates", data={**template, "body": "第二版：{{body}}", "activate": False})["version"]
        check(v2 == v1 + 1, "template versions increase")
        api("admin", "POST", "/admin/templates/activate", data={"family": "mail", "category": "announcement", "version": v2})
        api("admin", "POST", "/admin/templates/activate", data={"family": "mail", "category": "announcement", "version": v1})
        history = api("admin", "GET", "/admin/templates?family=mail&category=announcement")
        check(history["active_version"] == v1 and any(v["version"] == v2 for v in history["versions"]), "restoring version preserves history")
        announcement = api("admin", "POST", "/admin/announcements", data={"title": "定向通知", "body": "课程考核通知。", "audience": audience, "send_email": True})
        check(announcement["recipients"] == 1, "intersection of department role and class targets")
        messages = api("student", "GET", "/notifications")
        message = next(m for m in messages["items"] if m["title"] == "定向通知")
        assessment_targets = {m["assessment_id"] for m in messages["items"] if m["kind"] == "assessment" and m["assessment_id"]}
        check(assessment_targets.issuperset(assessments.values()), "published assessment notifications identify the assessment")
        grade_targets = {m["assessment_id"] for m in messages["items"] if m["kind"] == "grade" and m["attempt_id"]}
        check(grade_targets.issuperset({assessments["homework"], assessments["exam"]}), "grade notifications identify an existing attempt and its assessment")
        removed = next(m for m in messages["items"] if m["kind"] == "assessment" and m["body"] == "Future homework")
        check(removed["assessment_id"] is None and removed["attempt_id"] is None, "deleted assessments fall back to the classroom")
        check(any(m["kind"] == "grade" and m["assessment_id"] is None and m["attempt_id"] is None for m in messages["items"]), "deleted attempts fall back to the classroom")
        check(message["assessment_id"] is None and message["attempt_id"] is None, "announcements have no assessment destination")
        check(sql(f"SELECT count(*) FROM user_notifications WHERE user_id='{outsider}'") == "0", "disabled account excluded from announcement")
        sql(f"UPDATE users SET enabled=true,department='Other' WHERE id='{outsider}'")
        check(not any(m["title"] == "定向通知" for m in api("outsider", "GET", "/notifications")["items"]), "other user cannot read targeted announcement")
        check(api("student", "GET", "/notifications?count_only=true")["unread"] == messages["unread"], "unread count-only endpoint")
        api("outsider", "POST", f"/notifications/{message['id']}/read", 404, data={})
        api("student", "POST", f"/notifications/{message['id']}/read", data={})
        api("student", "POST", "/notifications/read-all", data={})
        empty_unread = api("student", "GET", "/notifications?unread=true")
        check(empty_unread == {"items": [], "more": False, "unread": 0}, "all notifications marked read and empty page is returned")
        pagination_prefix = "pagination:" + suffix + ":"
        try:
            sql(f"""INSERT INTO user_notifications(user_id,event_key,kind,title,body,read_at)
                SELECT '{student}','{pagination_prefix}'||i,'membership','Pagination test','Inbox only',
                CASE WHEN i%2=0 THEN now() ELSE NULL END FROM generate_series(1,110) i""")
            first_page = api("student", "GET", "/notifications?unread=true")
            check(first_page["more"] and len(first_page["items"]) == 50 and first_page["unread"] == 55,
                  "unread pagination counts and page size")
            cursor = first_page["items"][-1]["id"]
            next_page = api("student", "GET", f"/notifications?unread=true&before={cursor}")
            unread_ids = [m["id"] for m in first_page["items"] + next_page["items"]]
            check(len(next_page["items"]) == 5 and not next_page["more"] and
                  unread_ids == sorted(set(unread_ids), reverse=True) and
                  all(m["read_at"] is None for m in first_page["items"] + next_page["items"]),
                  "unread cursor returns distinct unread messages in descending order")
            empty_page = api("student", "GET", f"/notifications?unread=true&before={unread_ids[-1]}")
            check(empty_page == {"items": [], "more": False, "unread": 55},
                  "empty cursor page preserves the global unread count")
            for item_id in unread_ids[:5]:
                api("student", "POST", f"/notifications/{item_id}/read", data={})
            exact_page = api("student", "GET", "/notifications?unread=true")
            check(len(exact_page["items"]) == 50 and not exact_page["more"] and exact_page["unread"] == 50,
                  "exactly fifty unread messages form a single page")
            all_first = api("student", "GET", "/notifications")
            all_next = api("student", "GET", f"/notifications?before={all_first['items'][-1]['id']}")
            check(len(all_next["items"]) == 50 and
                  max(m["id"] for m in all_next["items"]) < all_first["items"][-1]["id"] and
                  any(m["read_at"] is not None for m in all_first["items"]),
                  "unfiltered cursor includes read messages without overlap")
        finally:
            sql(f"DELETE FROM user_notifications WHERE user_id='{student}' AND event_key LIKE '{pagination_prefix}%'")
        summary_prefix = "summary-" + suffix
        summary_ids = []
        try:
            for ending in ("a", "b", "c"):
                created = api("admin", "POST", "/admin/announcements", data={
                    "title": summary_prefix + "-" + ending, "body": "Summary fixture",
                    "audience": audience, "send_email": False
                })
                summary_ids.append(created["id"])
            entry = next(m for m in api("student", "GET", "/notifications")["items"] if m["title"] == summary_prefix + "-c")
            api("student", "POST", f"/notifications/{entry['id']}/read", data={})
            endpoint = f"/admin/announcements?search={summary_prefix}&email=false&page_size=1"
            for page, expected_id in enumerate(summary_ids, 1):
                result = api("admin", "GET", endpoint + f"&sort=title&direction=asc&page={page}")
                check(result["total"] == 3 and len(result["items"]) == 1 and result["items"][0]["id"] == expected_id, "metadata sorting paginates before recipient summaries")
                row = result["items"][0]
                check(row["recipients"] == 1 and row["read"] == int(page == 3) and row["emails_disabled"] == 1, "paginated announcement summaries retain recipient and email counts")
            result = api("admin", "GET", endpoint + "&sort=read&direction=desc")
            check(result["total"] == 3 and result["items"][0]["id"] == summary_ids[-1] and result["items"][0]["read"] == 1, "recipient-statistic sorting ranks all matching announcements")
        finally:
            for announcement_id in summary_ids:
                sql(f"DELETE FROM site_announcements WHERE id='{announcement_id}'")
        verify_announcement_dates(api, admin, student, outsider, suffix)
        deadline = time.monotonic() + 25
        while len(MailHandler.deliveries) < 2 and time.monotonic() < deadline:
            time.sleep(0.25)
        check(len(MailHandler.deliveries) >= 2, "queued announcement email delivered")
        check(all(b"fixture\x00smtp-secret" in v for v in MailHandler.auth) and MailHandler.auth, "SMTP authentication")
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            row = next(a for a in api("admin", "GET", "/admin/announcements")["items"] if a["id"] == announcement["id"])
            if row["emails_sent"] == 1:
                break
            time.sleep(0.25)
        check(row["emails_sent"] == 1 and row["read"] == 1, "announcement delivery and read statistics")
        check(any("&lt;样例&gt;" in part.get_payload(decode=True).decode("utf-8")
                  for _, mail in MailHandler.deliveries[1:] for part in mail.walk()
                  if part.get_content_type() == "text/html"), "actual SMTP delivery uses restored template")
        api("admin", "POST", "/admin/templates/activate", data={"family": "mail", "category": "announcement", "version": None})
        check(api("admin", "GET", "/admin/templates?family=mail&category=announcement")["active_version"] is None, "mail can restore default template")
        # Both preference levels must suppress mail without suppressing inbox messages.
        personal_path = "/me/email-preferences"
        system_path = "/admin/email-preferences"
        api("student", "GET", system_path, 403)
        api("teacher", "PATCH", system_path, 403, data={"announcement": False})
        api("student", "PATCH", personal_path, 400, data={"unknown": False})
        check(api("student", "GET", personal_path)["effective"]["announcement"], "mail defaults enabled when SMTP is configured")
        api("student", "PATCH", personal_path, data={"announcement": False})
        opted_out = api("admin", "POST", "/admin/announcements", data={"title": "Personal opt-out", "body": "Inbox only", "audience": audience, "send_email": True})
        check(sql(f"SELECT email_status FROM user_notifications WHERE announcement_id='{opted_out['id']}'") == "disabled", "personal opt-out prevents email enqueue")
        check(any(m["title"] == "Personal opt-out" for m in api("student", "GET", "/notifications")["items"]), "personal opt-out preserves inbox")
        api("admin", "PATCH", system_path, data={"announcement": False})
        preference = api("student", "PATCH", personal_path, data={"announcement": True})
        check(preference["personal"]["announcement"] and not preference["effective"]["announcement"], "system preference overrides personal subscription")
        opted_out = api("admin", "POST", "/admin/announcements", data={"title": "School opt-out", "body": "Inbox only", "audience": audience, "send_email": True})
        row = next(a for a in api("admin", "GET", "/admin/announcements")["items"] if a["id"] == opted_out["id"])
        check(row["emails_disabled"] == 1 and row["emails_pending"] == 0, "school opt-out prevents enqueue and is counted separately")
        api("admin", "PATCH", system_path, data={"announcement": True})
        check(api("student", "GET", personal_path)["effective"]["announcement"], "restoring school category restores personal subscription")
        for reject in (True, False):
            smtp.delivery_started = threading.Event()
            smtp.finish_delivery = threading.Event()
            smtp.reject_delivery = reject
            smtp.held_subject = "In-flight subscription change " + suffix
            try:
                message = api("admin", "POST", "/admin/announcements", data={
                    "title": smtp.held_subject, "body": "Course update",
                    "audience": audience, "send_email": True,
                })
                check(smtp.delivery_started.wait(12), "SMTP started the queued delivery")
                api("student", "PATCH", personal_path, data={"announcement": False})
                api("student", "PATCH", personal_path, data={"announcement": True})
            finally:
                smtp.held_subject = None
                smtp.finish_delivery.set()
            for _ in range(60):
                state = sql(f"SELECT email_status FROM user_notifications WHERE announcement_id='{message['id']}' AND email_lease IS NULL")
                if state:
                    break
                time.sleep(0.1)
            check(state == ("disabled" if reject else "sent"),
                  "subscription changes preserve accepted mail and suppress retries of rejected mail")
        event = "preference-test:" + suffix
        sql(f"INSERT INTO user_notifications(user_id,event_key,kind,title,body,email_status,email_available_at) VALUES ('{student}','{event}','membership','Queued preference test','Inbox only','pending',now()+interval '1 hour')")
        api("student", "PATCH", personal_path, data={"membership": False})
        check(sql(f"SELECT email_status FROM user_notifications WHERE event_key='{event}'") == "disabled", "unsubscribing cancels pending mail")
        api("student", "PATCH", personal_path, data={"membership": True})
        check(sql(f"SELECT email_status FROM user_notifications WHERE event_key='{event}'") == "disabled", "resubscribing does not resend previously suppressed mail")
        for name in ("general", "teaching"):
            provider = api("admin", "POST", "/admin/ai-providers", data={
                "name": name + suffix, "base_url": f"http://127.0.0.1:{model.server_port}/v1",
                "model": name, "timeout_seconds": 10, "enabled": True, "api_key": "fixture-key",
            })
            providers.append(provider["id"])
        api("admin", "PATCH", "/admin/ai-assignments", data={"feature": "default", "provider_id": providers[0]})
        api("admin", "PATCH", "/admin/ai-assignments", data={"feature": "teaching", "provider_id": providers[1]})
        check("fixture-key" not in json.dumps(api("admin", "GET", ai_path)), "model credentials never returned")
        quota = {"scope": "user", "subject": admin, "requests": 1, "tokens": None}
        api("admin", "POST", "/admin/ai-quotas", data=quota)
        endpoint = f"/admin/ai-providers/{providers[0]}/test"
        api("admin", "POST", endpoint, data={})
        api("admin", "POST", endpoint, 429, data={})
        check(ModelHandler.calls == [("general", "Bearer fixture-key")], "quota blocks a second upstream request")
        api("admin", "POST", "/admin/ai-quotas", data={**quota, "requests": None})
        quota = {"scope": "course", "subject": course, "requests": 0, "tokens": None}
        api("admin", "POST", "/admin/ai-quotas", data=quota)
        draft = {"kind": "lesson", "title": "课程备课", "source_ids": [item]}
        draft_path = f"/classes/{classroom}/teaching-drafts"
        api("teacher", "POST", draft_path, 429, data=draft)
        api("admin", "POST", "/admin/ai-quotas", data={**quota, "requests": None})
        prompt = {"family": "prompt", "category": "teaching", "name": "Prompt fixture " + suffix, "body": "INSTITUTION-" + suffix, "activate": True}
        api("admin", "POST", "/admin/templates", data=prompt)
        api("teacher", "POST", draft_path, data=draft)
        check(any("INSTITUTION-" + suffix in m.get("content", "") for m in ModelHandler.messages[-1]), "active teaching prompt reaches actual upstream request")
        api("admin", "POST", "/admin/templates/activate", data={"family": "prompt", "category": "teaching", "version": None})
        check(ModelHandler.calls[-1] == ("teaching", "Bearer fixture-key"), "teaching uses assigned model service")
        usage = api("admin", "GET", "/admin/ai-usage?days=1")
        check(usage["summary"]["total_tokens"] >= 40, "actual provider Token counts recorded")
        check(any(x["feature"] == "teaching" and x["model"] == "teaching" for x in usage["features"]), "feature and model usage breakdown")
        check(api("admin", "GET", f"/admin/users/{teacher}/details")["counts"]["ai_tokens"] == 20, "user model usage recorded")
        records = api("admin", "GET", "/admin/ai-calls?search=" + suffix + "&feature=teaching")
        call = next(v for v in records["items"] if v["user_id"] == teacher and v["display_status"] == "success")
        check(call["elapsed_ms"] >= 0 and call["upstream_status"] == 200 and call["total_tokens"] == 20, "individual successful request contains duration and tokens")
        detail = api("admin", "GET", "/admin/ai-calls/" + call["id"])
        check(detail["item"]["id"] == call["id"] and "fixture-key" not in json.dumps(detail), "call detail excludes credentials")
        for role in ("teacher", "student"):
            api(role, "GET", "/admin/ai-calls", 403)
            api(role, "GET", "/admin/ai-calls/" + call["id"], 403)
        ModelHandler.fail = True
        try:
            api("admin", "POST", endpoint, 502, data={})
        finally:
            ModelHandler.fail = False
        failures = api("admin", "GET", "/admin/ai-calls?search=" + suffix + "&status=failed")["items"]
        check(any(v["upstream_status"] == 503 and v["error_code"] == "http_status" and v["elapsed_ms"] >= 0 for v in failures), "upstream errors retain safe diagnostics")
        verify_delegated_templates(api, teacher, suffix, call["id"])
        verify_features_and_batch(api, classroom, teacher, student, outsider, suffix)
        verify_concurrent_quality_grading(api, classroom, student)
        verify_file_reference_pages(api, teacher, classroom, suffix)
        verify_knowledge_index_listing(api, teacher, course, suffix)
        print("PASS platform management HTTP and SMTP integration", flush=True)
    finally:
        sql(f"""
          DELETE FROM managed_template_active WHERE (family,category,version) IN
            (SELECT family,category,version FROM managed_template_versions WHERE created_by='{admin}');
          DELETE FROM managed_template_versions WHERE created_by='{admin}';
          DELETE FROM ai_daily_quotas WHERE subject IN ('{admin}','{course}');
          DELETE FROM ai_model_assignments WHERE provider_id IN (SELECT id FROM ai_model_providers WHERE name LIKE '%{suffix}');
          DELETE FROM ai_model_providers WHERE name LIKE '%{suffix}';
          DELETE FROM system_settings WHERE key IN ('smtp','email_preferences','features');
          DELETE FROM sessions WHERE user_id IN ('{admin}','{teacher}','{student}','{outsider}');
        """)
        model.shutdown()
        model.server_close()
        if smtp:
            smtp.shutdown()
            smtp.server_close()


def verify_delegated_templates(api, teacher, suffix, call_id):
    ai_role = api("admin", "POST", "/admin/roles", data={"name": "AI diagnostics " + suffix, "permissions": ["system.ai.read"]})["id"]
    mail_role = api("admin", "POST", "/admin/roles", data={"name": "Mail templates " + suffix, "permissions": ["system.smtp.read"]})["id"]
    assignments = []
    try:
        for role in (ai_role, mail_role):
            assignments.append(api("admin", "POST", "/admin/role-assignments", data={
                "username": "pm-teacher-" + suffix, "role_id": role, "scope_kind": "global"
            })["id"])
            if role == ai_role:
                api("teacher", "GET", "/admin/ai-calls")
                api("teacher", "GET", "/admin/ai-calls/" + call_id)
                api("teacher", "GET", "/admin/knowledge")
                api("teacher", "GET", "/admin/templates?family=prompt")
                api("teacher", "GET", "/admin/templates?family=mail", 403)
                api("teacher", "POST", "/admin/knowledge/reindex", 403, data={"asset_ids": [str(uuid.uuid4())]})
                api("teacher", "POST", "/admin/templates/activate", 403, data={"family": "prompt", "category": "assistant", "version": None})
                api("admin", "DELETE", "/admin/role-assignments/" + assignments.pop())
            else:
                api("teacher", "GET", "/admin/templates?family=mail")
                api("teacher", "GET", "/admin/templates?family=prompt", 403)
                api("teacher", "GET", "/admin/ai-calls", 403)
                api("teacher", "POST", "/admin/templates/preview", data={"family": "mail", "category": "announcement", "name": "Preview", "subject": "{{title}}", "body": "{{body}}"})
                api("teacher", "POST", "/admin/templates/activate", 403, data={"family": "mail", "category": "announcement", "version": None})
        check(True, "delegated AI and SMTP read permissions are isolated from each other and from writes")
    finally:
        for assignment in assignments:
            api("admin", "DELETE", "/admin/role-assignments/" + assignment)
        api("admin", "DELETE", "/admin/roles/" + ai_role)
        api("admin", "DELETE", "/admin/roles/" + mail_role)


def verify_announcement_dates(api, admin, student, outsider, suffix):
    ids = [str(uuid.uuid4()) for _ in range(6)]
    prefix = "announce-dates-" + suffix
    rows = [(ids[0], prefix+" before", "true", "1999-12-31T23:59:59.999999Z"),
            (ids[1], prefix+" start", "true", "2000-01-01T00:00:00Z"),
            (ids[2], prefix+" last", "true", "2000-01-01T23:59:59.999999Z"),
            (ids[3], prefix+" next", "true", "2000-01-02T00:00:00Z"),
            (ids[4], prefix+" inbox", "false", "2000-01-01T12:00:00Z"),
            (ids[5], "Unrelated-"+suffix, "true", "2000-01-01T12:00:00Z")]
    try:
        sql("INSERT INTO site_announcements(id,author_id,title,body,audience,send_email,created_at) VALUES " + ",".join(
            f"('{id}','{admin}','{title}','Synthetic historical notification',jsonb_build_object('roles',jsonb_build_array(),'departments',jsonb_build_array(),'classes',jsonb_build_array()),{email},'{date}')"
            for id,title,email,date in rows))
        # Only terminal synthetic statuses: never enqueue or send a new email.
        sql(f"""INSERT INTO user_notifications(user_id,announcement_id,event_key,kind,title,body,read_at,email_status) VALUES
            ('{student}','{ids[1]}','{prefix}-1','announcement','Fixture','Fixture',NULL,'failed'),
            ('{student}','{ids[2]}','{prefix}-2','announcement','Fixture','Fixture','2000-01-02T00:00:00Z','sent'),
            ('{outsider}','{ids[2]}','{prefix}-3','announcement','Fixture','Fixture','2000-01-02T00:00:00Z','failed'),
            ('{student}','{ids[4]}','{prefix}-4','announcement','Fixture','Fixture',NULL,'disabled')""")
        base = f"/admin/announcements?search={prefix}&email=true&page_size=1"
        date = "&date_from=2000-01-01&date_to=2000-01-01"
        first = api("admin", "GET", base+date+"&sort=created&direction=asc&page=1")
        second = api("admin", "GET", base+date+"&sort=created&direction=asc&page=2")
        empty = api("admin", "GET", base+date+"&sort=created&direction=asc&page=3")
        check(first["total"]==2 and [r["id"] for r in first["items"]]==[ids[1]], "announcement UTC start included with search and email flag before metadata pagination")
        check(second["total"]==2 and [r["id"] for r in second["items"]]==[ids[2]], "announcement last instant included; next midnight excluded")
        check(empty["total"]==2 and empty["items"]==[], "announcement filtered empty page keeps total")
        check(first["items"][0]["recipients"]==1 and first["items"][0]["emails_failed"]==1 and second["items"][0]["recipients"]==2 and second["items"][0]["read"]==2 and second["items"][0]["emails_sent"]==1, "announcement delivery aggregates unchanged after date pagination")
        aggregate = api("admin", "GET", base+date+"&sort=read&direction=desc")
        check(aggregate["total"]==2 and aggregate["items"][0]["id"]==ids[2], "announcement aggregate sorting ranks only matching dates")
        check(api("admin", "GET", base+"&date_from=2000-01-01")["total"]==3, "announcement lower bound only")
        check(api("admin", "GET", base+"&date_to=2000-01-01")["total"]==3, "announcement upper bound only")
        check(api("admin", "GET", base.replace("email=true", "email=false")+date)["total"]==1, "announcement email filter false combines with dates")
        api("admin", "GET", base+"&date_from=2000-01-02&date_to=2000-01-01", 400)
        # Axum query extraction rejects malformed calendar dates before the endpoint JSON response.
        malformed = api("admin", "GET", base+"&date_from=2000-02-30", 400, decode_json=False)
        check(bool(malformed), "announcement malformed date rejected with HTTP 400 and a response body")
        api("teacher", "GET", base+date, 403)
    finally:
        for id in ids:
            sql(f"DELETE FROM site_announcements WHERE id='{id}'")


def verify_features_and_batch(api, classroom, teacher, student, outsider, suffix):
    other_class, assessment, other_assessment, first, second, working, foreign, old_job = [str(uuid.uuid4()) for _ in range(8)]
    sql(f"""
      INSERT INTO classes(id,owner_id,name) VALUES ('{other_class}','{teacher}','Feature isolation {suffix}');
      INSERT INTO members(class_id,user_id,role,status) VALUES ('{other_class}','{teacher}','teacher','active'),('{other_class}','{student}','student','active');
    """)
    site_path = "/admin/features"
    class_path = f"/classes/{classroom}/features"
    other_path = f"/classes/{other_class}/features"
    comments = f"/classes/{classroom}/comments"
    def feature(snapshot, key):
        return next(module for module in snapshot["modules"] if module["id"] == key)
    check(feature(api("student", "GET", "/features"), "discussion")["enabled"], "features default enabled")
    api("teacher", "PATCH", site_path, 403, data={"discussion": False})
    api("student", "PATCH", class_path, 403, data={"discussion": False})
    api("outsider", "GET", other_path, 403)
    api("teacher", "PATCH", class_path, 400, data={"reports": False})
    api("admin", "PATCH", site_path, 400, data={"unknown": True})
    api("teacher", "PATCH", class_path, data={"discussion": False})
    api("student", "GET", comments, 403)
    api("teacher", "POST", comments, 403, data={"body": "disabled"})
    api("student", "GET", f"/classes/{other_class}/comments")
    api("admin", "PATCH", site_path, data={"discussion": False})
    overridden = api("teacher", "PATCH", class_path, data={"discussion": True})
    check(feature(overridden, "discussion")["class_enabled"] and not feature(overridden, "discussion")["enabled"], "school disable cannot be overridden by course teacher")
    api("student", "GET", f"/classes/{other_class}/comments", 403)
    api("admin", "PATCH", site_path, data={"discussion": True})
    api("student", "GET", comments)
    api("teacher", "PATCH", class_path, data={"content": False})
    check(not feature(api("student", "GET", class_path), "knowledge")["enabled"], "knowledge respects content dependency")
    api("student", "GET", f"/classes/{classroom}/collections", 403)
    api("teacher", "PATCH", class_path, data={"content": True})
    api("student", "GET", f"/classes/{classroom}/collections")

    questions = [{"id": "objective", "type": "single", "points": 5, "answer": "a"},
                 {"id": "manual", "type": "open", "points": 4}]
    manual = {"manual": {"status": "graded", "score": 3, "max_score": 4, "manual_override": True}}
    java = [{"id": "java", "type": "java", "points": 10}]
    sql(f"""
      INSERT INTO assessments(id,class_id,title,mode,published) VALUES
      ('{assessment}','{classroom}','Batch regrade {suffix}','homework',true),
      ('{other_assessment}','{other_class}','Foreign assessment','homework',true);
      INSERT INTO attempts(id,assessment_id,user_id,status,questions,answers,grading,score,deadline,submitted_at,session_token) VALUES
      ('{first}','{assessment}','{student}','graded','{json.dumps(questions)}','{{"objective":"a","manual":"response"}}','{json.dumps(manual)}',3,now()+interval '1 day',now(),'fixture'),
      ('{second}','{assessment}','{student}','submitted','{json.dumps(java)}','{{"java":{{"files":[{{"path":"Main.java","content":"class Main {{}}"}}]}}}}','{{}}',NULL,now()+interval '1 day',now(),'fixture'),
      ('{working}','{assessment}','{outsider}','working','{json.dumps(questions)}','{{}}','{{}}',NULL,now()+interval '1 day',NULL,'fixture'),
      ('{foreign}','{other_assessment}','{student}','graded','[]','{{}}','{{}}',0,now()+interval '1 day',now(),'fixture');
      INSERT INTO jobs(id,kind,payload,status,owner_id,class_id,available_at) VALUES
      ('{old_job}','judge',jsonb_build_object('attempt_id','{second}','question_id','java','generation',1),'queued','{student}','{classroom}',now()+interval '1 day');
    """)
    endpoint = f"/assessments/{assessment}/regrade"
    api("student", "POST", endpoint, 403, data={"scope": "all"})
    api("teacher", "POST", endpoint, 400, data={"scope": "selected", "attempt_ids": []})
    api("teacher", "POST", endpoint, 400, data={"scope": "selected", "attempt_ids": [first, foreign]})
    api("teacher", "POST", endpoint, 400, data={"scope": "selected", "attempt_ids": [first, working]})
    check(sql(f"SELECT grading_revision FROM attempts WHERE id='{first}'") == "1", "invalid batches do not change any grades")
    api("teacher", "PATCH", class_path, data={"assessments": False})
    api("teacher", "POST", endpoint, 403, data={"scope": "all"})
    api("student", "GET", f"/attempts/{first}", 403)
    check(not feature(api("student", "GET", class_path), "evaluation")["enabled"], "evaluation respects assessment dependency")
    workspace = api("student", "GET", "/workspace/tasks")
    check(not any(item["id"] == assessment for item in workspace["items"]), "disabled assessment omitted from workspace")
    api("teacher", "PATCH", class_path, data={"assessments": True})
    result = api("teacher", "POST", endpoint, data={"scope": "selected", "attempt_ids": [first, first]})
    check(result["regraded"] == 1 and result["queued_jobs"] == 0, "selected batch deduplicates attempt IDs")
    check(sql(f"SELECT score=8 AND grading->'manual'->>'manual_override'='true' FROM attempts WHERE id='{first}'") == "t", "objective scoring and manual overrides are preserved")
    check(sql(f"SELECT grading_revision FROM attempts WHERE id='{second}'") == "1", "unselected attempt unchanged")
    result = api("teacher", "POST", endpoint, data={"scope": "all"})
    check(result == {"regraded": 2, "skipped": 1, "queued_jobs": 1}, "all submitted attempts processed and active attempt skipped")
    check(sql(f"SELECT status='working' AND grading_revision=1 FROM attempts WHERE id='{working}'") == "t", "working attempt untouched")
    check(sql(f"SELECT status FROM jobs WHERE id='{old_job}'") == "cancelled", "obsolete judge job cancelled")
    check(sql(f"SELECT count(*) FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='{second}' AND payload->>'generation'='2'") == "1", "new judge job carries updated grading revision")
    current_job = sql(f"SELECT id FROM jobs WHERE kind='judge' AND payload->>'attempt_id'='{second}' AND payload->>'generation'='2'")
    # Keep the synthetic task queued independently of any worker running in this environment.
    sql(f"UPDATE jobs SET available_at=now()+interval '1 day' WHERE id='{current_job}'")
    api("teacher", "POST", f"/jobs/{old_job}/retry", 400, data={})
    api("student", "POST", f"/jobs/{current_job}/cancel", 403, data={})
    api("teacher", "POST", f"/jobs/{current_job}/cancel", data={})
    check(sql(f"SELECT status FROM jobs WHERE id='{current_job}'") == "cancelled", "current judge job cancelled")
    check(sql(f"SELECT grading->'java'->>'status' FROM attempts WHERE id='{second}'") == "error", "cancelled judge grade requires teacher attention")
    api("teacher", "POST", f"/jobs/{current_job}/retry", data={})
    check(sql(f"SELECT grading->'java'->>'status' FROM attempts WHERE id='{second}'") == "queued", "retry restores queued grading state")
    api("teacher", "POST", f"/jobs/{current_job}/cancel", data={})
    api("teacher", "POST", f"/attempts/{second}/grade", data={"grades": {"java": {"score": 7}}})
    api("teacher", "POST", f"/jobs/{current_job}/retry", 400, data={})
    check(sql(f"SELECT score=7 AND grading->'java'->>'manual_override'='true' FROM attempts WHERE id='{second}'") == "t", "obsolete job cannot replace manual grading")
    check(sql(f"SELECT grading_revision FROM attempts WHERE id='{foreign}'") == "1", "foreign assessment unchanged")
    check(sql(f"SELECT count(*) FROM audit_log WHERE action='batch_regrade' AND details->>'assessment_id'='{assessment}'") == "2", "successful batch operations audited")
    audit = api("admin", "GET", "/admin/audit?search=batch_regrade")
    check(any(item["details"].get("assessment_id") == assessment for item in audit["items"]), "batch regrade details visible to administrator")

def verify_concurrent_quality_grading(api, classroom, student):
    assessment, attempt, report = [str(uuid.uuid4()) for _ in range(3)]
    questions = [{"id": "java", "type": "java", "points": 100}, {"id": "other", "type": "open", "points": 10}]
    grades = {"java": {"status": "graded", "score": 50, "max_score": 100},
              "other": {"status": "graded", "score": 2, "max_score": 10, "manual_override": True}}
    sql(f"""
      INSERT INTO assessments(id,class_id,title,mode,published)
      VALUES ('{assessment}','{classroom}','Concurrent quality grading','homework',true);
      INSERT INTO attempts(id,assessment_id,user_id,status,questions,grading,score,deadline,submitted_at,session_token)
      VALUES ('{attempt}','{assessment}','{student}','graded','{json.dumps(questions)}','{json.dumps(grades)}',52,now()+interval '1 day',now(),'fixture');
      INSERT INTO quality_reports(id,attempt_id,question_id,configuration,report)
      VALUES ('{report}','{attempt}','java','{{}}','{{"score":80}}');
    """)
    locker = subprocess.Popen(
        ["psql", os.environ["DATABASE_URL"], "-X", "-v", "ON_ERROR_STOP=1", "-Atq"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
    )
    try:
        locker.stdin.write(f"BEGIN; SELECT pg_backend_pid(); SELECT id FROM attempts WHERE id='{attempt}' FOR UPDATE;\n")
        locker.stdin.flush()
        pid = int(locker.stdout.readline().strip())
        check(locker.stdout.readline().strip() == attempt, "concurrent grading fixture holds the attempt lock")
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(api, "teacher", "POST", f"/attempts/{attempt}/quality/{report}/apply", 200, {"weight": 0.5})
            try:
                blocked = False
                for _ in range(100):
                    if sql(f"SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE {pid}=ANY(pg_blocking_pids(pid)))") == "t":
                        blocked = True
                        break
                    if future.done():
                        break
                    time.sleep(0.05)
                check(blocked, "quality grade waits for the existing grading transaction")
                locker.stdin.write(f"UPDATE attempts SET grading=jsonb_set(grading,'{{other,score}}','9'::jsonb),score=59 WHERE id='{attempt}'; COMMIT;\n")
                locker.stdin.flush()
            finally:
                locker.stdin.close()
                if locker.wait(timeout=10) != 0:
                    raise RuntimeError("concurrent grading fixture transaction failed")
            result = future.result(timeout=20)
        check(result["score"] == 65, "quality weighting uses the current functional grade")
        check(sql(f"SELECT score=74 AND grading->'other'->>'score'='9' AND (grading->'java'->>'score')::double precision=65 FROM attempts WHERE id='{attempt}'") == "t", "quality grading preserves the concurrent grade on another question")
    finally:
        if locker.poll() is None:
            locker.terminate()
            locker.wait(timeout=10)
        sql(f"DELETE FROM quality_reports WHERE id='{report}'; DELETE FROM attempts WHERE id='{attempt}'; DELETE FROM assessments WHERE id='{assessment}';")


def verify_file_reference_pages(api, teacher, classroom, suffix):
    asset = str(uuid.uuid4())
    path = "file-reference-test-" + suffix
    sql(f"""
      INSERT INTO assets(id,owner_id,name,path,media_type,size)
      VALUES ('{asset}','{teacher}','{path}.txt','{path}','text/plain',1);
      INSERT INTO jobs(id,kind,payload,owner_id,class_id,status)
      SELECT gen_random_uuid(),'probe',jsonb_build_object('asset_id','{asset}'),'{teacher}','{classroom}','failed'
      FROM generate_series(1,25);
    """)
    try:
        api("teacher", "GET", "/admin/files", 403)
        api("student", "GET", f"/admin/files/{asset}", 403)
        files = api("admin", "GET", f"/admin/files?search={path}&provider=local")
        check(files["total"] == 1 and files["items"][0]["id"] == asset, "administrator file filter returns matching registered asset")
        check(any(p["id"] == "local" for p in files["providers"]), "file filters include named local storage")
        first = api("admin", "GET", f"/admin/files/{asset}")
        second = api("admin", "GET", f"/admin/files/{asset}?reference_page=2")
        check(first["reference_total"] == second["reference_total"] == 25, "file reference count includes all matching rows")
        check(len(first["references"]) == 20 and len(second["references"]) == 5, "file references are paginated on server")
        check(not ({r["id"] for r in first["references"]} & {r["id"] for r in second["references"]}), "reference pagination has no duplicates")
        api("admin", "PATCH", f"/admin/files/{asset}", data={"name":path+"-renamed.txt","expected_name":path+".txt"})
        audit = api("admin", "GET", "/admin/audit?search=admin_file_renamed")
        check(any(a["details"].get("asset_id") == asset for a in audit["items"]), "file rename details visible in audit history")
    finally:
        sql(f"DELETE FROM jobs WHERE payload->>'asset_id'='{asset}'; DELETE FROM assets WHERE id='{asset}';")


def verify_knowledge_index_listing(api, teacher, course, suffix):
    indexed, unsupported, first, second, third, other, fourth = [str(uuid.uuid4()) for _ in range(7)]
    label = "knowledge-list-" + suffix
    sql(f"""
      INSERT INTO assets(id,owner_id,name,path,media_type,size,metadata,created_at) VALUES
      ('{indexed}','{teacher}','{label}.docx','fixture/{indexed}',
       'application/vnd.openxmlformats-officedocument.wordprocessingml.document',1,
       jsonb_build_object('text','Learning material'),now()-interval '1 day'),
      ('{unsupported}','{teacher}','{label}.txt','fixture/{unsupported}','text/plain',1,'{{}}',now());
      INSERT INTO items(id,collection_id,title,kind,asset_id) VALUES
      ('{first}','{course}','{label} first','document','{indexed}'),
      ('{second}','{course}','{label} second','document','{indexed}'),
      ('{third}','{course}','{label} third','file','{unsupported}');
    """)
    try:
        path = "/admin/knowledge?search=" + label
        result = api("admin", "GET", path)
        check(result["total"] == 2 and [row["id"] for row in result["items"]] == [unsupported, indexed],
              "knowledge index counts distinct files and preserves creation order")
        ready = api("admin", "GET", path + "&status=ready")
        check(ready["total"] == 1 and ready["items"][0]["id"] == indexed,
              "index status filters the total and list consistently")
        check(ready["items"][0]["ref_count"] == 2 and ready["items"][0]["has_index"],
              "knowledge index retains reference counts and text availability")
        check(ready["summary"].get("ready", 0) >= 1 and ready["summary"].get("unsupported", 0) >= 1,
              "summary includes all index states independently of the search filter")
        empty = api("admin", "GET", path + "&page=2")
        check(empty["total"] == 2 and empty["items"] == [],
              "out-of-range knowledge page retains the filtered count and returns an empty array")
        sql(f"""
          INSERT INTO assets(id,owner_id,name,path,media_type,size) VALUES
          ('{other}','{teacher}','{label}.vtt','fixture/{other}','text/vtt',1);
          INSERT INTO items(id,collection_id,title,kind,asset_id) VALUES
          ('{fourth}','{course}','{label} fourth','file','{other}');
        """)
        api("admin", "POST", "/admin/knowledge/reindex", 400,
            data={"asset_ids": [indexed, other, unsupported]})
        check(sql(f"SELECT count(*) FROM jobs WHERE kind='knowledge_index' AND payload->>'asset_id' IN ('{indexed}','{other}')") == "0",
              "an invalid file prevents the entire reindex batch")
        batch = api("admin", "POST", "/admin/knowledge/reindex",
                    data={"asset_ids": [indexed, other, indexed]})
        check(batch["queued"] == 2 and len(set(batch["job_ids"])) == 2,
              "batch reindex creates one job for each distinct file")
        repeated = api("admin", "POST", "/admin/knowledge/reindex",
                       data={"asset_ids": [other, indexed]})
        check(repeated["queued"] == 0 and repeated["job_ids"] == [],
              "already queued jobs are not duplicated")
    finally:
        sql(f"""
          DELETE FROM jobs WHERE kind='knowledge_index' AND payload->>'asset_id' IN ('{indexed}','{other}');
          DELETE FROM item_revisions WHERE item_id IN ('{first}','{second}','{third}','{fourth}');
          DELETE FROM items WHERE id IN ('{first}','{second}','{third}','{fourth}');
          DELETE FROM assets WHERE id IN ('{indexed}','{unsupported}','{other}');
        """)


if __name__ == "__main__":
    main()
