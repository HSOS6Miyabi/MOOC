"""Grade rules, model provider routing, concurrent quota enforcement and SMTP delivery."""
import base64
import email
import http.server
import json
import os
import socketserver
import ssl
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor

from integrations_http import ORIGIN, check, request, sql


class ModelHandler(http.server.BaseHTTPRequestHandler):
    calls = []

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        self.calls.append((body["model"], self.headers.get("Authorization")))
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
                self.deliveries.append((recipient, email.message_from_bytes(b"".join(lines))))
                self.send("250 2.0.0 Queued")
            elif upper == "QUIT":
                self.send("221 Bye")
                return
            else:
                self.send("250 OK")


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
    def api(role, method, path, expected=200, data=None):
        return request(method, path, expected, cookie=cookies[role], data=data, origin=ORIGIN)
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
        announcement = api("admin", "POST", "/admin/announcements", data={"title": "定向通知", "body": "课程考核通知。", "audience": audience, "send_email": True})
        check(announcement["recipients"] == 1, "intersection of department role and class targets")
        messages = api("student", "GET", "/notifications")
        message = next(m for m in messages["items"] if m["title"] == "定向通知")
        check(any(m["kind"] == "assessment" for m in messages["items"]), "assessment notification created")
        check(any(m["kind"] == "grade" for m in messages["items"]), "grade notification created")
        check(sql(f"SELECT count(*) FROM user_notifications WHERE user_id='{outsider}'") == "0", "disabled account excluded from announcement")
        sql(f"UPDATE users SET enabled=true,department='Other' WHERE id='{outsider}'")
        check(not any(m["title"] == "定向通知" for m in api("outsider", "GET", "/notifications")["items"]), "other user cannot read targeted announcement")
        check(api("student", "GET", "/notifications?count_only=true")["unread"] == messages["unread"], "unread count-only endpoint")
        api("outsider", "POST", f"/notifications/{message['id']}/read", 404, data={})
        api("student", "POST", f"/notifications/{message['id']}/read", data={})
        api("student", "POST", "/notifications/read-all", data={})
        check(api("student", "GET", "/notifications?unread=true")["unread"] == 0, "all notifications marked read")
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
        api("teacher", "POST", draft_path, data=draft)
        check(ModelHandler.calls[-1] == ("teaching", "Bearer fixture-key"), "teaching uses assigned model service")
        usage = api("admin", "GET", "/admin/ai-usage?days=1")
        check(usage["summary"]["total_tokens"] >= 40, "actual provider Token counts recorded")
        check(any(x["feature"] == "teaching" and x["model"] == "teaching" for x in usage["features"]), "feature and model usage breakdown")
        check(api("admin", "GET", f"/admin/users/{teacher}/details")["counts"]["ai_tokens"] == 20, "user model usage recorded")
        print("PASS platform management HTTP and SMTP integration", flush=True)
    finally:
        sql(f"""
          DELETE FROM ai_daily_quotas WHERE subject IN ('{admin}','{course}');
          DELETE FROM ai_model_assignments WHERE provider_id IN (SELECT id FROM ai_model_providers WHERE name LIKE '%{suffix}');
          DELETE FROM ai_model_providers WHERE name LIKE '%{suffix}';
          DELETE FROM system_settings WHERE key='smtp';
          DELETE FROM sessions WHERE user_id IN ('{admin}','{teacher}','{student}','{outsider}');
        """)
        model.shutdown()
        model.server_close()
        if smtp:
            smtp.shutdown()
            smtp.server_close()


if __name__ == "__main__":
    main()
