"""Run all AI workflows through the actual API and judge worker using strict protocol fixtures."""

import json
import os
import pathlib
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import dify_insights_http as fixture
from real_reasoning_integration import call, check

OUT = pathlib.Path(".local/real-reasoning")
OUT.mkdir(parents=True, exist_ok=True)
CALLS = []
ERRORS = []
LOCK = threading.Lock()
EFFORTS = {"off": "none", "low": "low", "high": "high", "xhigh": "max"}
ANSWER = "请先理解循环条件，再用独立的例子检查退出条件。"
TRACE = "REASONING_ONLY_913"
UNSAFE_TRACE = "UNSAFE_REASONING_913"
QUALITY = {"comment": "检查输入边界和循环条件。", "scores": [40, 35, 12]}
QUESTIONS = {"questions": [{
    "type": "single", "prompt": "哪一个是 Java 基本类型？",
    "options": [{"id": "A", "text": "int"}, {"id": "B", "text": "String"}],
    "answer": "A", "points": 5, "difficulty": "easy",
    "topics": ["Java"], "explanation": "int 是基本类型。",
}]}


class StrictModel(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def reply(self, status, payload, mime="application/json"):
        if not isinstance(payload, bytes):
            payload = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        self.wfile.write(payload)

    def do_POST(self):
        try:
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            self.handle_completion(body)
        except Exception as error:
            with LOCK:
                ERRORS.append(repr(error))
            self.reply(400, {"error": str(error)})

    def handle_completion(self, body):
        assert self.path in ("/v1/chat/completions", "/v1/responses"), self.path
        response_api = self.path.endswith("/responses")
        protocol = "responses" if response_api else "chat_completions"
        if response_api:
            assert isinstance(body["input"], list) and body["store"] is False
            assert "messages" not in body and "response_format" not in body
            assert isinstance(body["max_output_tokens"], int)
            messages = body["input"]
            effort = body["reasoning"]["effort"]
            structured = body.get("text", {}).get("format", {}).get("type") == "json_object"
        else:
            assert isinstance(body["messages"], list) and "input" not in body
            assert isinstance(body["max_tokens"], int)
            messages = body["messages"]
            effort = body["reasoning_effort"]
            assert body["thinking"]["type"] == ("disabled" if effort == "none" else "enabled")
            structured = body.get("response_format", {}).get("type") == "json_object"
            if effort != "none":
                assert body["stream_options"]["include_usage"] is True
        assert effort in EFFORTS.values(), effort
        assert bool(body.get("stream")) == (effort != "none")
        if effort != "none":
            assert "temperature" not in body
        model = body["model"]
        system = "\n".join(m["content"] for m in messages if m["role"] == "system")
        user = messages[-1]["content"]
        trace = TRACE if effort != "none" else ""
        if "academic integrity classifier" in system:
            kind, content = "classification", json.dumps({"allowed": True})
            assert structured
        elif "Review tutoring output for academic integrity" in system:
            kind = "review"
            audit = json.loads(user)
            assert TRACE not in json.dumps(audit["history"], ensure_ascii=False)
            assert UNSAFE_TRACE not in json.dumps(audit["history"], ensure_ascii=False)
            content = json.dumps({"safe": True, "reasoning_safe": UNSAFE_TRACE not in audit.get("reasoning", "")})
            assert structured
        elif "SmartCourse 教师备课工作台" in system:
            if "生成 JSON 对象" in system:
                kind, content = "questions", json.dumps(QUESTIONS, ensure_ascii=False)
                assert structured
            else:
                kind, content = "lesson", "## 教学目标\n理解 Java 循环。"
                assert not structured
        elif "Java 代码审阅教师" in system:
            kind, content = "quality", json.dumps(QUALITY, ensure_ascii=False)
            assert structured
        elif "教学数据分析助手" in system:
            kind = "insights"
            candidates = json.loads(user)["candidates"]
            content = json.dumps({"plan": [{"kind": c["kind"], "choice": "B"} for c in candidates]})
            assert structured
        elif system:
            kind, content = "assistant", ANSWER
            if "UNSAFE_REASONING_TEST" in user and trace:
                trace = UNSAFE_TRACE
            assert not structured
        else:
            kind, content = "connection", "OK"
            assert not structured
        with LOCK:
            CALLS.append({"protocol": protocol, "effort": effort, "kind": kind, "model": model})
        usage = ({"input_tokens": 10, "output_tokens": 20, "total_tokens": 30}
                 if response_api else
                 {"prompt_tokens": 10, "completion_tokens": 20, "total_tokens": 30})
        incomplete = model == "strict-incomplete"
        if response_api:
            output = []
            if trace:
                output.append({"type": "reasoning", "content": [{"type": "reasoning_text", "text": trace}]})
            output.append({"type": "message", "role": "assistant",
                           "content": [{"type": "output_text", "text": content}]})
            response = {"status": "incomplete" if incomplete else "completed", "output": output, "usage": usage}
            if body.get("stream"):
                events = []
                if trace:
                    for delta in (trace[:8], trace[8:]):
                        events.append({"type": "response.reasoning_text.delta", "output_index": 0,
                                       "content_index": 0, "delta": delta})
                for delta in (content[:5], content[5:]):
                    events.append({"type": "response.output_text.delta", "output_index": 1,
                                   "content_index": 0, "delta": delta})
                events.append({"type": "response.incomplete" if incomplete else "response.completed",
                               "response": response})
                self.reply(200, "".join("event: " + e["type"] + "\r\ndata: " +
                                        json.dumps(e, ensure_ascii=False) + "\r\n\r\n" for e in events).encode(),
                           "text/event-stream")
            else:
                self.reply(200, response)
        else:
            finish = "length" if incomplete else "stop"
            if body.get("stream"):
                events = []
                if trace:
                    for delta in (trace[:8], trace[8:]):
                        events.append({"choices": [{"index": 0, "delta": {"reasoning_content": delta},
                                                   "finish_reason": None}]})
                for delta in (content[:5], content[5:]):
                    events.append({"choices": [{"index": 0, "delta": {"content": delta},
                                               "finish_reason": None}]})
                events.append({"choices": [{"index": 0, "delta": {}, "finish_reason": finish}]})
                events.append({"choices": [], "usage": usage})
                self.reply(200, ("".join("data: " + json.dumps(e, ensure_ascii=False) + "\r\n\r\n" for e in events)
                                 + "data: [DONE]\r\n\r\n").encode(), "text/event-stream")
            else:
                self.reply(200, {"choices": [{"index": 0, "message": {"role": "assistant",
                                  "content": content, "reasoning_content": trace},
                                  "finish_reason": finish}], "usage": usage})


def assistant_stream(conversation, effort, text):
    request = urllib.request.Request(
        fixture.root + "/api/v1/assistant/conversations/" + conversation + "/messages/stream",
        json.dumps({"content": text, "reasoning_effort": effort}).encode(),
        {"Cookie": "smartcourse_session=" + fixture.tokens[fixture.student],
         "Origin": fixture.ORIGIN, "Content-Type": "application/json"},
        method="POST",
    )
    events = []
    with urllib.request.urlopen(request, timeout=45) as response:
        assert response.headers["Content-Type"].startswith("text/event-stream")
        event = None
        for line in response:
            line = line.decode().strip()
            if line.startswith("event:"):
                event = line[6:].strip()
            elif line.startswith("data:"):
                events.append((event, json.loads(line[5:].strip())))
    assert events[0][0] == "meta" and events[-1][0] == "done", events
    content = "".join(data["content"] for kind, data in events if kind == "delta")
    reasoning = "".join(data["content"] for kind, data in events if kind == "reasoning_delta")
    return {"id": events[-1][1]["id"], "content": content, "reasoning": reasoning}


def get_quality(path, job):
    deadline = time.monotonic() + 45
    while time.monotonic() < deadline:
        result = call(path, fixture.teacher)
        state = next(j for j in result["jobs"] if j["id"] == job)
        assert state["status"] not in ("failed", "cancelled"), state
        if state["status"] == "completed":
            job_result = call("/jobs/" + job, fixture.teacher)["result"]
            return next(r for r in result["reports"] if r["id"] == job_result["report_id"])
        time.sleep(0.3)
    raise TimeoutError("quality review did not complete")


def check_calls(start, protocol, kind, effort):
    with LOCK:
        matching = [c for c in CALLS[start:] if c["kind"] == kind]
        errors = list(ERRORS)
    assert not errors, errors
    check(f"{protocol}/{kind}/{effort}: request mapping",
          len(matching) == 1 and matching[0]["protocol"] == protocol
          and matching[0]["effort"] == EFFORTS[effort])


def run(endpoint):
    fixture.seed()
    cls = fixture.class_id
    teaching = f"/classes/{cls}/teaching-drafts"
    insights = f"/classes/{cls}/insights"
    quality = f"/attempts/{fixture.attempt}/quality"
    fixture.sql(f"""UPDATE assessments SET questions='[{{"id":"q-java","type":"java","prompt":"Java 循环","points":100}}]'::jsonb WHERE id='{fixture.assessment}';
    UPDATE attempts SET questions=(SELECT questions FROM assessments WHERE id='{fixture.assessment}'),
    answers='{{"q-java":{{"files":[{{"name":"Main.java","content":"public class Main {{}}"}}]}}}}'::jsonb,
    grading='{{"q-java":{{"status":"graded","score":20,"max_score":100}}}}'::jsonb,
    score=20 WHERE id='{fixture.attempt}';""")
    rules = call(insights + "/rules", fixture.teacher)["rules"]
    call(insights + "/rules", fixture.teacher, "PATCH",
         {**rules, "enabled": True, "grace_days": 0, "min_topic_samples": 1})
    for protocol in ("chat_completions", "responses"):
        config = {"base_url": endpoint, "model": "strict-model", "protocol": protocol,
                  "reasoning_style": "deepseek", "timeout_seconds": 30,
                  "assistant_rate_limit_per_minute": 30, "quality_max_calls_per_job": 4}
        call("/admin/ai-settings", method="PATCH", body=config)
        for route, user in ((teaching, fixture.teacher), (quality, fixture.teacher),
                            (insights, fixture.teacher), (f"/classes/{cls}/assistant", fixture.student)):
            check(f"{protocol}: {route.split('/')[-1]} capability list",
                  call(route, user)["reasoning_efforts"] == list(EFFORTS))
        conversation = call("/assistant/conversations", fixture.student, "POST",
                            {"class_id": cls})["id"]
        for effort in EFFORTS:
            expected_trace = "" if effort == "off" else TRACE
            start = len(CALLS)
            reply = assistant_stream(conversation, effort, "解释循环条件的概念。")
            check_calls(start, protocol, "assistant", effort)
            check(f"{protocol}/assistant/{effort}: separate audited SSE",
                  reply["content"] == ANSWER and reply["reasoning"] == expected_trace)
            saved = call("/assistant/conversations/" + conversation, fixture.student)["messages"][-1]
            check(f"{protocol}/assistant/{effort}: persisted SSE",
                  saved["content"] == reply["content"] and saved["reasoning"] == expected_trace)
            start = len(CALLS)
            draft = call(teaching, fixture.teacher, "POST",
                         {"kind": "questions", "title": "Java quiz", "reasoning_effort": effort})
            check_calls(start, protocol, "questions", effort)
            check(f"{protocol}/questions/{effort}: structured answer independent of reasoning",
                  len(json.loads(draft["body"])["questions"]) == 1
                  and TRACE not in draft["body"] and draft["context"]["reasoning"] == expected_trace)
            start = len(CALLS)
            result = call(insights + "/advice", fixture.teacher, "POST",
                          {"student_id": fixture.student, "reasoning_effort": effort})
            check_calls(start, protocol, "insights", effort)
            check(f"{protocol}/insights/{effort}: independent advice",
                  result["source"] == "model" and result["reasoning"] == expected_trace
                  and TRACE not in json.dumps(result["items"]))
            start = len(CALLS)
            job = call(quality, fixture.teacher, "POST",
                       {"question_id": "q-java", "rounds": 1, "max_calls": 1,
                        "reasoning_effort": effort})["job_id"]
            report = get_quality(quality, job)
            check_calls(start, protocol, "quality", effort)
            review = report["report"]["rounds"][0]
            check(f"{protocol}/quality/{effort}: independent review",
                  review["comment"] == QUALITY["comment"] and review["scores"] == QUALITY["scores"]
                  and review["reasoning"] == expected_trace and report["report"]["score"] == 87)
        reply = assistant_stream(conversation, "high", "UNSAFE_REASONING_TEST")
        check(f"{protocol}: unsafe reasoning not exposed",
              reply["content"] == ANSWER and reply["reasoning"] == "")
        call("/assistant/conversations/" + conversation, fixture.other, expected=404)
        call(quality, fixture.student, expected=403)
        call(insights + "/advice", fixture.student, "POST", {"student_id": fixture.student}, 403)
        start = len(CALLS)
        for route, who, payload in (
            (teaching, fixture.teacher, {"kind": "lesson", "title": "Invalid"}),
            (quality, fixture.teacher, {"question_id": "q-java"}),
            (insights + "/advice", fixture.teacher, {"student_id": fixture.student}),
            ("/assistant/conversations/" + conversation + "/messages", fixture.student, {"content": "Test"}),
        ):
            call(route, who, "POST", {**payload, "reasoning_effort": "invalid"}, 400)
        check(f"{protocol}: invalid effort rejected before upstream calls", len(CALLS) == start)
        provider = call("/admin/ai-providers", method="POST", body={
            "name": "Strict " + protocol, "base_url": endpoint, "model": "strict-incomplete",
            "protocol": protocol, "reasoning_style": "deepseek", "timeout_seconds": 30, "enabled": True,
        })["id"]
        call("/admin/ai-providers/" + provider + "/test", method="POST",
             body={"reasoning_effort": "high"}, expected=502)
        count = fixture.sql(f"""SELECT count(*) FROM ai_model_usage WHERE provider_id='{provider}'
            AND status='failed' AND total_tokens=30""")
        check(f"{protocol}: truncated response rejected and charged usage recorded", count == "1")
    check("quality never changes functional score", fixture.sql(
        f"SELECT score::integer FROM attempts WHERE id='{fixture.attempt}'") == "20")
    check("strict model received only valid requests", not ERRORS)
    print("REASONING_PROTOCOL_INTEGRATION_PASSED", flush=True)


if __name__ == "__main__":
    server = ThreadingHTTPServer(("127.0.0.1", 0), StrictModel)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    endpoint = f"http://127.0.0.1:{server.server_port}/v1"
    fixture.root = "http://127.0.0.1:18429"
    binary = str(pathlib.Path(sys.argv[1]).resolve())
    with tempfile.TemporaryDirectory() as storage, \
         (OUT / "protocol-api.log").open("w") as api_log, \
         (OUT / "protocol-worker.log").open("w") as worker_log:
        env = dict(os.environ, STORAGE_PATH=storage, BIND_ADDRESS="127.0.0.1:18429",
                   PUBLIC_URL=fixture.ORIGIN, AI_BASE_URL=endpoint, AI_MODEL="strict-model",
                   AI_REASONING_STYLE="deepseek", AI_TIMEOUT_SECONDS="30",
                   ASSISTANT_RATE_LIMIT_PER_MINUTE="30", QUALITY_MAX_CALLS_PER_JOB="4")
        api = subprocess.Popen([binary], env=env, stdout=api_log, stderr=subprocess.STDOUT)
        worker = None
        try:
            for _ in range(120):
                if api.poll() is not None:
                    raise RuntimeError("API terminated")
                try:
                    urllib.request.urlopen(fixture.root + "/api/v1/health", timeout=1).close()
                    break
                except OSError:
                    time.sleep(1)
            else:
                raise TimeoutError("API startup")
            worker = subprocess.Popen([binary, "worker"], env=dict(env, WORKER_ROLE="judge", QUALITY_CONCURRENCY="1"),
                                      stdout=worker_log, stderr=subprocess.STDOUT)
            run(endpoint)
        finally:
            (OUT / "protocol-calls.json").write_text(json.dumps({"calls": CALLS, "errors": ERRORS}, indent=2))
            for proc in (worker, api):
                if proc is not None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
            server.shutdown()
