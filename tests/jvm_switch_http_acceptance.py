"""Real isolated API/Timescale/worker; the bound judge only matches fixed fixture payloads.
This does not run student code or attest Windows isolation. Existing Piston tests run first.
"""
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import http.cookiejar
import json
import os
import subprocess
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

API = "http://127.0.0.1:18300"
ORIGIN = "http://localhost:5173"
PISTON = "http://127.0.0.1:18320"
MOCK = "http://127.0.0.1:18322"
JDK = "21.0.13.1+2-LTS"
JAVA = dict(name="Main.java", content="public class Main {public static void main(String[] args){System.out.println(42);} }")
KOTLIN = dict(name="Main.kt", content="fun main() { println(42) }")
SUPPORT = dict(name="Support.java", content="class Support { int value(){ return 42; } }")
PRIVATE = dict(name="PrivateSupport.java", content="class PrivateSupport { int value(){ return 42; } }")
TEACHER = dict(name="FixedJunit.java", content="import org.junit.jupiter.api.Test; public class FixedJunit { @Test void fixed() {} }")
RESULT = {"found": 1, "started": 1, "passed": 1, "failed": 0, "aborted": 0, "skipped": 0, "protocol": 2}


def record(prefix, source):
    return dict(name=prefix + source["name"], content=source["content"])


# No end-user content is parsed as code; exact provenance survives the API handoff.
EXPECTED = [
    ("java", False, "stdin", "Main", [record("student/", JAVA)]),
    ("kotlin", True, "stdin", "MainKt", [record("student/", KOTLIN)]),
    ("java", True, "stdin", "Main", [record("student/", JAVA)]),
    ("kotlin", True, "stdin", "MainKt", [record("student/", f) for f in (KOTLIN, SUPPORT)]),
    ("kotlin", True, "junit", "FixedJunit", [
        record("student/", KOTLIN), record("student/__smartcourse_dependencies/", PRIVATE),
        record("tests/", TEACHER)
    ]),
]


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


class JudgeFixture(BaseHTTPRequestHandler):
    def log_message(self, *_):
        pass

    def reply(self, status, body):
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path != "/api/v2/runtimes":
            return self.reply(404, {})
        return self.reply(200, [
            dict(language="java", version="21.0.0"),
            dict(language="kotlin", version="2.5.0"),
            dict(language="jvm-mixed", version="1")
        ])

    def do_POST(self):
        if self.path != "/api/v2/execute":
            return self.reply(404, {})
        try:
            size = int(self.headers["Content-Length"])
            if not 0 < size <= 65536:
                raise ValueError("fixture size")
            payload = json.loads(self.rfile.read(size))
            args = payload["args"]
            lang, mode = payload["language"], args[0]
            expected_version = {"java": "21.0.0", "kotlin": "2.5.0"}[lang]
            if not (
                payload["version"] == expected_version and payload["jdk_target"] == 21
                and payload["runtime_files"] == [] and len(args) == 3
                and (payload.get("jvm_mixed") is True or "jvm_mixed" not in payload)
                and payload["stdin"] == ("7" if mode == "stdin" else "")
            ):
                raise ValueError("fixture protocol")
            contract = (lang, payload.get("jvm_mixed") is True, mode, args[2], payload["files"])
            if contract not in EXPECTED:
                raise ValueError("unexpected fixed source")
        except (ValueError, TypeError, KeyError, IndexError):
            with self.server.guard:
                self.server.unexpected += 1
            return self.reply(400, {"error": "unknown synthetic fixture"})
        with self.server.guard:
            self.server.received.append((lang, contract[1], mode))
        runtime = dict(language=lang, jdk_target=21, jdk_version=JDK,
                       version=(JDK if lang == "java" else "2.5.0"))
        if contract[1]:
            runtime["jvm_mixed"] = 1
        stdout = "42\n" if mode == "stdin" else "SMARTCOURSE_JUNIT_RESULT " + json.dumps(RESULT) + "\n"
        return self.reply(200, dict(runtime=runtime, run=dict(code=0, signal=None, stdout=stdout, stderr="")))


def client():
    return urllib.request.build_opener(
        urllib.request.ProxyHandler({}), NoRedirect(),
        urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar())
    )


def call(session, path, payload=None, method=None, status=200):
    assert path.startswith("/") and not path.startswith("//")
    data = None if payload is None else json.dumps(payload).encode()
    req = urllib.request.Request(API + "/api/v1" + path, data=data, method=method,
                                 headers={"Origin": ORIGIN, "Content-Type": "application/json"})
    try:
        with session.open(req, timeout=12) as resp:
            if resp.status != status:
                raise AssertionError(f"expected HTTP {status}, got {resp.status}: {path}")
            return json.load(resp)
    except urllib.error.HTTPError as err:
        if err.code != status:
            raise AssertionError(f"expected HTTP {status}, got {err.code}: {path}") from None


def eventually(fn, description, seconds=42):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        got = fn()
        if got:
            return got
        time.sleep(.35)
    raise AssertionError(description)


def result(session, path):
    def ready():
        q = call(session, path)
        if q["status"] in ("failed", "cancelled"):
            raise AssertionError("fixed synthetic job did not complete")
        return q["result"] if q["status"] == "completed" else None
    return eventually(ready, "fixed synthetic job incomplete")


def question(name, language="java", **overrides):
    out = dict(id=name, type="java", language=language, prompt="Fixed synthetic sum", points=4,
               entrypoint="MainKt" if language == "kotlin" else "Main", judge_mode="stdin",
               tests=[dict(input="7", expected="42", weight=1)])
    out.update(overrides)
    return out


def questions(response):
    return {q["id"]: q for q in response["questions"]}


def protect_fixture():
    if os.environ.get("GITHUB_ACTIONS") != "true" or os.environ.get("SC_JVM_CONTROL_FIXTURE") != "ci-only":
        raise SystemExit("isolated CI fixture only")
    db = urllib.parse.urlsplit(os.environ["DATABASE_URL"])
    if (db.scheme, db.hostname, db.port, db.path, db.username) != (
        "postgres", "127.0.0.1", 5432, "/smartcourse", "smartcourse"
    ) or db.query:
        raise SystemExit("requires the exact isolated local database")


def db_job(attempt):
    # Canonical UUID solely from the fixture's own attempt; only read its service queue.
    attempt = str(uuid.UUID(attempt))
    sql = ("SELECT status || ':' || (payload->'judge_runtimes')::text FROM jobs "
           "WHERE kind='judge' AND payload->>'attempt_id'=:'attempt';")
    return subprocess.run(
        ["psql", os.environ["DATABASE_URL"], "-XAtq", "-v", "ON_ERROR_STOP=1",
         "-v", "attempt=" + attempt], input=sql, encoding="utf8",
        check=True, capture_output=True, timeout=8
    ).stdout.strip()


def main():
    protect_fixture()
    admin, teacher, student = client(), client(), client()
    call(admin, "/auth/admin", {"token": os.environ["ADMIN_TOKEN"]})
    tag = uuid.uuid4().hex[:10]
    for role, session in (("teacher", teacher), ("student", student)):
        username, password = role + tag, uuid.uuid4().hex
        call(admin, "/admin/local-accounts", dict(role=role, username=username,
             display_name=username, password=password))
        call(session, "/auth/local", dict(username=username, password=password))
    cid = call(teacher, "/classes", dict(name="Fixed JVM switch fixture"), status=201)["id"]
    call(teacher, f"/classes/{cid}/members",
         dict(username="local:student"+tag, role="student", status="active"))

    def assessment(*items, mode="homework"):
        return call(teacher, f"/classes/{cid}/assessments", dict(
            title="Fixed JVM switch fixture", mode=mode, published=True, config={}, questions=items))["id"]

    def start(aid):
        return call(student, f"/assessments/{aid}/start", {})["attempt_id"]

    def patch_runtime(url):
        assert url in (MOCK, PISTON)
        call(admin, "/admin/runtime-settings",
             {"values": {"PISTON_URL": url, "JAVA_RUNTIME_VERSION": "21.0.0"}}, "PATCH")

    old = assessment(question("old"))
    oldattempt = start(old)
    assert not questions(call(student, f"/attempts/{oldattempt}"))["old"].get("jvm_answer_languages")
    mixed_answer = dict(language="kotlin", files=[KOTLIN, SUPPORT])
    call(student, f"/attempts/{oldattempt}/run", dict(question_id="old", stdin="7", **mixed_answer), status=503)
    call(student, f"/attempts/{oldattempt}/submit", dict(version=0, answers={"old": mixed_answer}))
    baseline = start(assessment(question("legacy")))
    bp = f"/attempts/{baseline}"
    baseline_ticket = call(student, bp+"/run", dict(question_id="legacy", stdin="7", files=[JAVA]))["job_id"]
    assert result(student, bp+"/jobs/"+baseline_ticket)["stdout"] == "42\n"
    # Observe the same active worker process complete a pure legacy job before
    # checking its ineligibility for the mixed submission.
    assert db_job(oldattempt) == 'queued:["jvm-mixed:21"]', "legacy worker must not claim mixed jobs"
    print("PASS old Piston worker refuses mixed runs and never claims a saved mixed submission", flush=True)

    with ThreadingHTTPServer(("127.0.0.1", 18322), JudgeFixture) as mock:
        mock.guard, mock.unexpected, mock.received = threading.Lock(), 0, []
        thread = threading.Thread(target=mock.serve_forever, daemon=True)
        thread.start()
        try:
            patch_runtime(MOCK)
            eventually(lambda: questions(call(teacher, f"/assessments/{old}"))["old"].get("jvm_answer_languages")
                       == ["java", "kotlin"], "new worker did not advertise exact JVM capability")
            eventually(lambda: db_job(oldattempt) == 'completed:["jvm-mixed:21"]',
                       "compatible worker did not claim saved mixed submission")
            aid = assessment(question("jk"), question("kj", "kotlin"), question("same"),
                             question("mixed", starter_files=[JAVA]),
                             question("unit", judge_mode="junit", junit_classes=["FixedJunit"],
                                      junit=[TEACHER], dependencies=[PRIVATE]))
            td = call(teacher, f"/assessments/{aid}")
            assert questions(td)["kj"]["jvm_answer_languages"] == ["java", "kotlin"]
            assert questions(td)["unit"]["dependencies"] == [PRIVATE]
            attempt = start(aid)
            ap = f"/attempts/{attempt}"
            viewed = questions(call(student, ap))
            assert viewed["mixed"]["starter_files"] == [JAVA]
            assert not any(k in viewed["unit"] for k in ("junit", "tests", "dependencies"))
            assert viewed["unit"]["jvm_answer_languages"] == ["java", "kotlin"]
            answers = {
                "jk": dict(language="kotlin", files=[KOTLIN]), "kj": dict(language="java", files=[JAVA]),
                "same": dict(files=[JAVA]), "mixed": mixed_answer,
                "unit": dict(language="kotlin", files=[KOTLIN])
            }
            call(student, ap+"/answers", {"version":0,"answers":{"same": dict(language="python", files=[JAVA])}},
                 "PATCH", status=400)
            call(student, ap+"/answers", {"version":0,"answers":answers}, "PATCH")
            assert call(student, ap)["answers"] == answers
            for key in ("jk", "kj", "same", "mixed"):
                ticket = call(student, ap+"/run", dict(question_id=key, stdin="7", **answers[key]))["job_id"]
                r = result(student, ap+"/jobs/"+ticket)
                assert r["stdout"] == "42\n"
                assert r["runtime"]["language"] == answers[key].get("language", "java")
                assert (r["runtime"].get("jvm_mixed") == 1) == (key != "same")
            for key in ("jk", "kj", "unit"):
                body = dict(async_id=str(uuid.uuid4()), revision=td["revision"], question_ids=[key],
                            run_question=key, stdin="7", answers={key:answers[key]})
                r = result(teacher, "/jobs/"+call(teacher, f"/assessments/{aid}/trial", body)["job_id"])
                assert (r["score"] == 4 if key == "unit" else r["stdout"] == "42\n")
            call(student, ap+"/submit", {"version":1,"answers":answers})
            def final():
                record = call(teacher, ap)
                return record if all(record["grading"].get(k,{}).get("score")==4 for k in answers) else None
            assert eventually(final,"fixed Java/Kotlin submissions did not grade")["answers"] == answers
            exam = assessment(question("private", dependencies=[PRIVATE]), mode="exam")
            exam_attempt = start(exam)
            exam_path = f"/attempts/{exam_attempt}"
            visible = questions(call(student, exam_path))["private"]
            assert visible["public_run_allowed"] is False and "dependencies" not in visible
            call(student, exam_path+"/run", dict(question_id="private", stdin="7", **mixed_answer), status=400)
            with mock.guard:
                assert mock.unexpected == 0, "no request may include unexpected fixtures or hidden data"
                assert ("kotlin", True, "junit") in mock.received
            print("PASS real HTTP/PG/control-plane: both language directions, original default, mixed draft/reload/run/submit, teacher trial and private exam limits", flush=True)
        finally:
            patch_runtime(PISTON)
            mock.shutdown()
            thread.join(4)


if __name__ == "__main__":
    main()
