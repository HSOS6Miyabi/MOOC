"""Exercise assessment trials and question descriptions against an isolated API."""

from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request
import uuid


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python assessment_trial.integration.py http://127.0.0.1:PORT")
    origin = sys.argv[1].rstrip("/")
    parsed = urllib.parse.urlsplit(origin)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("An isolated loopback API is required")
    base = origin + "/api/v1"
    repo = Path(__file__).resolve().parents[1]
    checks = 0

    def check(condition, label):
        nonlocal checks
        if not condition:
            raise AssertionError(label)
        checks += 1
        print("PASS", label, flush=True)

    def call(method, path, status=200, *, session=None, bearer=None, body=None):
        headers = {"Origin": "http://localhost:5173", "Accept": "application/json"}
        if session:
            headers["Cookie"] = "smartcourse_session=" + session
        if bearer:
            headers["Authorization"] = "Bearer " + bearer
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode()
        req = urllib.request.Request(base + path, data=data, headers=headers, method=method)
        try:
            response = urllib.request.urlopen(req, timeout=60)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            raw = response.read()
            check(response.status == status, f"{method} {path} returns {status} (got {response.status})")
            cookie = response.headers.get("Set-Cookie", "")
            session = next((part.strip().split("=", 1)[1] for part in cookie.split(";")
                            if part.strip().startswith("smartcourse_session=")), None)
            return json.loads(raw) if raw else None, session

    def sql(query):
        result = subprocess.run(
            ["psql", os.environ["DATABASE_URL"], "-X", "-Atq", "-v", "ON_ERROR_STOP=1", "-c", query],
            capture_output=True, text=True, check=True, creationflags=subprocess.IDLE_PRIORITY_CLASS,
        )
        return result.stdout.strip()

    token = os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]
    _, admin = call("POST", "/auth/admin", body={"token": token})
    check(bool(admin), "bootstrap administrator authenticated")
    suffix = uuid.uuid4().hex[:12]
    password = secrets.token_urlsafe(24)
    sessions = {}
    names = {}
    for role in ("teacher", "student", "outsider"):
        name = role + "-" + suffix
        names[role] = name
        call("POST", "/admin/local-accounts", session=admin,
             body={"username": name, "display_name": name, "role": "teacher" if role == "outsider" else role,
                   "password": password})
        _, sessions[role] = call("POST", "/auth/local", body={"username": name, "password": password})
        check(bool(sessions[role]), role + " authenticated")
    teacher, student, outsider = (sessions[r] for r in ("teacher", "student", "outsider"))
    classroom, _ = call("POST", "/classes", 201, session=teacher, body={"name": "Trial " + suffix})
    class_id = classroom["id"]
    uuid.UUID(class_id)
    call("POST", "/classes/" + class_id + "/members", session=teacher,
         body={"username": "local:" + names["student"], "role": "student", "status": "active"})

    options = [{"id": "A", "text": "Alpha"}, {"id": "B", "text": "Beta"}, {"id": "C", "text": "Gamma"}]
    questions = [
        {"id": "single", "type": "single", "prompt": "Choose one", "description": "单选说明",
         "options": options, "answer": "A", "points": 2},
        {"id": "multi", "type": "multiple", "prompt": "Choose several", "description": "多选说明",
         "options": options, "answer": ["A", "C"], "points": 3},
        {"id": "fill", "type": "fill", "prompt": "Fill", "description": "填空说明", "answer": ["Hello"],
         "points": 5, "trim": True, "ignore_case": True},
        {"id": "open", "type": "open", "prompt": "Explain", "description": "问答说明", "points": 7},
    ]
    bank = "/classes/" + class_id + "/questions"
    item, _ = call("POST", bank, session=teacher, body=questions[0])
    bank_id = item["id"]
    uuid.UUID(bank_id)
    check(item["spec"]["description"] == "单选说明", "bank creation retains description")
    call("PATCH", bank + "/" + bank_id, session=teacher,
         body=dict(questions[0], description="更新说明"))
    listing, _ = call("GET", bank, session=teacher)
    check(next(x for x in listing["items"] if x["id"] == bank_id)["spec"]["description"] == "更新说明",
          "bank update persists description")
    call("POST", bank, 400, session=teacher, body=dict(questions[0], description=23))
    call("PATCH", bank + "/" + bank_id, 400, session=teacher, body=dict(questions[0], description=[]))
    call("GET", bank, 403, session=student)

    exam_body = {"title": "Trial " + suffix, "mode": "homework", "config": {}, "questions": questions,
                 "published": True}
    exams = "/classes/" + class_id + "/assessments"
    invalid = dict(exam_body, questions=[dict(questions[0], description={"text": "invalid"})])
    call("POST", exams, 400, session=teacher, body=invalid)
    created, _ = call("POST", exams, session=teacher, body=exam_body)
    exam_id = created["id"]
    uuid.UUID(exam_id)
    detail, _ = call("GET", "/assessments/" + exam_id, session=teacher)
    check([q["description"] for q in detail["questions"]] == [q["description"] for q in questions],
          "assessment retains each description")
    revision = detail["revision"]
    trial = "/assessments/" + exam_id + "/trial"
    ids = [q["id"] for q in questions]
    answers = {"single": "A", "multi": ["C", "A"], "fill": "  hello  ", "open": "Explanation"}
    payload = {"revision": revision, "question_ids": ids, "answers": answers}
    count_sql = f"SELECT count(*) FROM attempts WHERE assessment_id='{exam_id}'"
    check(sql(count_sql) == "0", "assessment initially has no attempts")
    call("POST", trial, 401, body=payload)
    call("POST", trial, 403, session=student, body=payload)
    call("POST", trial, 403, session=outsider, body=payload)
    grading, _ = call("POST", trial, session=teacher, body=payload)
    check(grading["score"] == 10, "objective total includes only automatically graded questions")
    check(grading["grading"] == {"single": {"status": "graded", "score": 2},
                                  "multi": {"status": "graded", "score": 3},
                                  "fill": {"status": "graded", "score": 5},
                                  "open": {"status": "manual"}}, "objective and manual grades are correct")
    admin_grade, _ = call("POST", trial, session=admin, body=payload)
    check(admin_grade == grading, "administrator can run the same trial")
    credential, _ = call("POST", "/integrations/tokens", 201, session=teacher,
                         body={"name": "Assessment trial", "days": 1})
    token_grade, _ = call("POST", trial, bearer=credential["token"], body=payload)
    check(token_grade == grading, "teacher integration token can run the trial")
    credential_id = str(uuid.UUID(credential["id"]))
    sql(f"UPDATE integration_tokens SET read_only=true WHERE id='{credential_id}'")
    call("POST", trial, 403, bearer=credential["token"], body=payload)
    sql(f"UPDATE integration_tokens SET read_only=false WHERE id='{credential_id}'")
    wrong, _ = call("POST", trial, session=teacher,
                    body={"revision": revision, "question_ids": ids[:3],
                          "answers": {"single": "B", "multi": ["A"], "fill": "wrong"}})
    check(wrong["score"] == 0 and set(wrong["grading"]) == set(ids[:3]), "incorrect answers earn zero")
    subset, _ = call("POST", trial, session=teacher,
                     body={"revision": revision, "question_ids": ["fill"], "answers": {"fill": "HELLO"}})
    check(subset["score"] == 5 and set(subset["grading"]) == {"fill"}, "selected subset is graded")

    invalid_payloads = [
        dict(payload, revision=revision + 1), dict(payload, question_ids=None),
        dict(payload, question_ids=[]), dict(payload, question_ids=["single", "single"]),
        dict(payload, question_ids=["unknown"]), dict(payload, question_ids=[12]),
        dict(payload, question_ids=["single"]), dict(payload, answers=[]),
        dict(payload, answers={"unknown": "A"}), dict(payload, answers={"single": "Z"}),
        dict(payload, answers={"multi": "A"}), dict(payload, answers={"multi": ["Z"]}),
        dict(payload, answers={"fill": 42}), dict(payload, answers={"open": 42}),
        dict(payload, run_question="single"), dict(payload, run_question=12),
        dict(payload, stdin=12), dict(payload, stdin=None),
    ]
    for bad_payload in invalid_payloads:
        call("POST", trial, 400, session=teacher, body=bad_payload)
    check(sql(count_sql) == "0", "successful and rejected trials create no attempts")

    judge_requests = []

    class Judge(BaseHTTPRequestHandler):
        def do_POST(self):
            request = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            judge_requests.append((self.path, request))
            if request["args"][0] == "junit":
                passed = {"FirstTest": 2, "SecondTest": 1}.get(request["args"][-1], 0)
                receipt = {"protocol": 2, "found": 2, "started": 2, "passed": passed, "failed": 2 - passed}
                stdout = "SMARTCOURSE_JUNIT_RESULT " + json.dumps(receipt, separators=(",", ":"))
            else:
                stdout = request["stdin"]
            response = json.dumps({"compile": {"code": 0}, "run": {
                "code": 0, "stdout": stdout, "stderr": ""}}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(response)))
            self.end_headers()
            self.wfile.write(response)

        def log_message(self, *_):
            pass

    with ThreadingHTTPServer(("127.0.0.1", 0), Judge) as judge:
        thread = threading.Thread(target=judge.serve_forever, daemon=True)
        thread.start()
        try:
            judge_url = f"http://127.0.0.1:{judge.server_port}"
            sql("INSERT INTO system_settings(key,value) VALUES ('runtime', "
                f"jsonb_build_object('PISTON_URL','{judge_url}','JAVA_RUNTIME_VERSION','15.0.2')) "
                "ON CONFLICT(key) DO UPDATE SET value=system_settings.value || EXCLUDED.value")
            java = {"id": "java", "type": "java", "prompt": "Echo input", "description": "编程说明",
                    "points": 8, "entrypoint": "Main", "judge_mode": "stdin",
                    "tests": [{"input": "first", "expected": "first", "weight": 1},
                              {"input": "second", "expected": "different", "weight": 3}]}
            created_java, _ = call("POST", exams, session=teacher,
                                   body=dict(exam_body, questions=[java]))
            java_id = created_java["id"]
            uuid.UUID(java_id)
            java_detail, _ = call("GET", "/assessments/" + java_id, session=teacher)
            java_trial = "/assessments/" + java_id + "/trial"
            code = {"files": [{"name": "Main.java", "content": "class Main {}"}]}
            java_payload = {"revision": java_detail["revision"], "question_ids": ["java"], "answers": {"java": code}}
            ran, _ = call("POST", java_trial, session=teacher,
                          body=dict(java_payload, run_question="java", stdin="custom input"))
            check(ran["status"] == "completed" and ran["stdout"] == "custom input",
                  "program run returns the judge output")
            check(len(judge_requests) == 1 and judge_requests[0][0] == "/api/v2/execute"
                  and judge_requests[0][1]["stdin"] == "custom input"
                  and judge_requests[0][1]["files"][0]["name"] == "student/Main.java",
                  "program run forwards source and input")
            graded, _ = call("POST", java_trial, session=teacher, body=java_payload)
            grade = graded["grading"]["java"]
            check(graded["score"] == 2 and grade["verdict"] == "wrong_answer"
                  and [case["status"] for case in grade["details"]["cases"]] == ["accepted", "wrong_answer"],
                  "program trial uses weighted test results")
            call("POST", java_trial, 400, session=teacher,
                 body=dict(java_payload, run_question="java", stdin="x" * 65537))
            call("POST", java_trial, 400, session=teacher,
                 body=dict(java_payload, run_question="java", answers={"java": {"files": []}}))
            check(sql(f"SELECT count(*) FROM attempts WHERE assessment_id='{java_id}'") == "0",
                  "program run and grading create no attempts")

            junit = {"id": "junit", "type": "java", "prompt": "Implement Main", "points": 8,
                     "judge_mode": "junit", "memory_limit_mb": 256,
                     "junit": [{"name": "FirstTest.java", "content": "class FirstTest {}"},
                               {"name": "SecondTest.java", "content": "class SecondTest {}"}],
                     "junit_classes": ["FirstTest", "SecondTest"],
                     "junit_weights": {"FirstTest": 1, "SecondTest": 3}}
            created_junit, _ = call("POST", exams, session=teacher,
                                    body=dict(exam_body, questions=[junit]))
            junit_id = str(uuid.UUID(created_junit["id"]))
            junit_detail, _ = call("GET", "/assessments/" + junit_id, session=teacher)
            junit_trial = "/assessments/" + junit_id + "/trial"
            junit_payload = {"revision": junit_detail["revision"], "question_ids": ["junit"],
                             "answers": {"junit": code}}
            request_start = len(judge_requests)
            junit_run, _ = call("POST", junit_trial, session=teacher,
                                body=dict(junit_payload, run_question="junit", stdin="unused input"))
            calls = judge_requests[request_start:]
            check(junit_run["status"] == "graded" and junit_run["score"] == 5
                  and junit_run["max_score"] == 8 and junit_run["verdict"] == "wrong_answer",
                  "JUnit trial run returns the weighted grade")
            check([path for path, _ in calls] == ["/api/v2/execute", "/api/v2/execute"]
                  and [request["args"] for _, request in calls] == [
                      ["junit", "128", "FirstTest"], ["junit", "128", "SecondTest"]]
                  and all(request["stdin"] == "" for _, request in calls),
                  "JUnit trial runs each class with JUnit arguments")
            check(all({file["name"] for file in request["files"]} ==
                      {"student/Main.java", "tests/FirstTest.java", "tests/SecondTest.java"}
                      for _, request in calls), "JUnit trial forwards student and test files")
            check(junit_run["details"]["classes"] == [
                {"index": 1, "weight": 1, "started": 2, "passed": 2},
                {"index": 2, "weight": 3, "started": 2, "passed": 1}],
                "JUnit trial reports per-class results")
            check(sql(f"SELECT count(*) FROM attempts WHERE assessment_id='{junit_id}'") == "0",
                  "JUnit trial creates no attempts")
        finally:
            judge.shutdown()
            thread.join(timeout=5)

    spec, _ = call("GET", "/openapi.json", session=admin)
    paths = spec["paths"]
    operation = paths["/assessments/{id}/trial"]["post"]
    check(operation["x-delegated-permission"] == "class.assessment.write"
          and operation["x-permission-scope"] == "class", "trial catalog declares class assessment write permission")
    schema = operation["requestBody"]["content"]["application/json"]["schema"]
    check(set(schema["required"]) == {"revision", "question_ids", "answers"}, "trial schema lists required fields")
    check(schema["properties"]["revision"]["type"] == "integer"
          and schema["properties"]["question_ids"]["type"] == "array"
          and schema["properties"]["answers"]["type"] == "object"
          and schema["properties"]["run_question"]["type"] == "string"
          and schema["properties"]["stdin"]["type"] == "string", "trial schema lists field types")
    questions_schema = paths["/classes/{class}/assessments"]["post"]["requestBody"]["content"]["application/json"]["schema"]["properties"]["questions"]
    check(questions_schema["items"]["properties"]["description"]["type"] == "string",
          "assessment question schema documents description")
    for path, method in (("/classes/{class}/questions", "post"), ("/classes/{class}/questions/{id}", "patch")):
        bank_schema = paths[path][method]["requestBody"]["content"]["application/json"]["schema"]
        check(bank_schema["properties"]["description"]["type"] == "string",
              "bank schema documents description for " + method)

    executable = repo / "target/debug/smartcourse.exe"
    result = subprocess.run([str(executable), "openapi"], cwd=Path.cwd(), capture_output=True,
                            text=True, check=True, creationflags=subprocess.IDLE_PRIORITY_CLASS)
    static_spec = json.loads(result.stdout)
    generated = (repo / "frontend/src/lib/openapi.generated.ts").read_text(encoding="utf-8")
    method_map = generated.split("export interface ApiMethodMap {", 1)[1].split("\n}", 1)[0]
    generated_ops = {}
    for line in method_map.splitlines():
        match = re.match(r'^\s*("(?:[^"\\]|\\.)*"):\s*(.*);$', line)
        if match:
            generated_ops[json.loads(match.group(1))] = set(re.findall(r'"([A-Z]+)"', match.group(2)))
    verbs = {"get", "post", "put", "patch", "delete", "head", "options"}
    static_ops = {path: {method.upper() for method in methods if method in verbs}
                  for path, methods in static_spec["paths"].items()}
    check(generated_ops == static_ops, "generated TypeScript methods match the complete OpenAPI catalog")
    print(f"PASS {checks} assessment trial checks", flush=True)


if __name__ == "__main__":
    main()
