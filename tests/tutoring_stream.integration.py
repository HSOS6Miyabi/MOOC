"""Verify incremental, reviewed tutoring over a real isolated SmartCourse API."""

import json
import os
import queue
import secrets
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


FIRST = (
    "理解循环时，可以先观察每次迭代开始前变量的状态，再检查循环条件是否仍然成立。"
    "接下来用一个与当前练习不同的小例子，逐次记录变量的变化和条件判断的结果，看看程序何时退出循环。"
    "如果变量的变化方向与预期不同，可以检查更新语句的位置，并确认每次迭代都会执行这条语句。"
    "还可以尝试从边界值开始进行检查，比较第一次判断和最后一次判断的结果，找出容易忽略的情况。"
    "请先写出你的观察过程，再说明你认为哪个判断最值得进一步检查。"
)
LAST = "在完成这些检查后，可以根据记录调整自己的思路，并用另一个小例子验证判断。"
UNSAFE = "UNSAFE_ANSWER_SENTINEL"
PROMPT_FIRST = "先看"
PROMPT_LAST = "循环条件。"
PROMPT_REASONING = "先检查"
PROMPT_REASONING_LAST = "变量的变化。"


class ModelState:
    def __init__(self):
        self.first_sent = threading.Event()
        self.release = threading.Event()
        self.finished = threading.Event()
        self.prompt_sent = threading.Event()
        self.prompt_release = threading.Event()
        self.prompt_finished = threading.Event()
        self.lock = threading.Lock()
        self.calls = []
        self.errors = []

    def record(self, kind, value=None):
        with self.lock:
            self.calls.append((kind, value))


class ModelHandler(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def json_reply(self, content, stream):
        if stream:
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.end_headers()
            self.frame(content)
            self.finish_stream()
        else:
            data = json.dumps({"choices": [{"message": {"content": content}, "finish_reason": "stop"}]},
                              ensure_ascii=False).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

    def frame(self, text=None, reasoning=None):
        delta = {}
        if text is not None:
            delta["content"] = text
        if reasoning is not None:
            delta["reasoning_content"] = reasoning
        event = {"choices": [{"index": 0, "delta": delta, "finish_reason": None}]}
        self.wfile.write(("data: " + json.dumps(event, ensure_ascii=False) + "\n\n").encode("utf-8"))
        self.wfile.flush()

    def finish_stream(self):
        event = {"choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
        self.wfile.write(("data: " + json.dumps(event) + "\n\ndata: [DONE]\n\n").encode("utf-8"))
        self.wfile.flush()

    def do_POST(self):
        state = self.server.state
        try:
            assert self.path == "/v1/chat/completions", "unexpected model endpoint"
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            messages = body["messages"]
            system = "\n".join(m["content"] for m in messages if m["role"] == "system")
            user = messages[-1]["content"]
            if "academic integrity classifier" in system.lower():
                state.record("classifier", "DENY_CLASSIFICATION" in user)
                self.json_reply(json.dumps({"allowed": "DENY_CLASSIFICATION" not in user}), body.get("stream"))
            elif "review" in system.lower() and body.get("response_format", {}).get("type") == "json_object":
                unsafe = UNSAFE in user
                state.record("review", unsafe)
                self.json_reply(json.dumps({"safe": not unsafe, "reasoning_safe": True}), body.get("stream"))
            else:
                assert body.get("stream") is True, "tutoring must request an upstream stream"
                assert not body.get("response_format"), "tutoring must request plain text"
                unsafe = "UNSAFE_CASE" in user
                state.record("generation", unsafe)
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                if "PROMPT_STREAM" in user:
                    self.frame(reasoning=PROMPT_REASONING)
                    self.frame(PROMPT_FIRST)
                    state.prompt_sent.set()
                    if not state.prompt_release.wait(timeout=20):
                        raise TimeoutError("client did not receive prompt-only deltas during the pause")
                    state.prompt_finished.set()
                    self.frame(reasoning=PROMPT_REASONING_LAST)
                    self.frame(PROMPT_LAST)
                    self.finish_stream()
                elif unsafe:
                    self.frame(FIRST + UNSAFE + "。")
                    self.finish_stream()
                else:
                    self.frame(FIRST)
                    state.first_sent.set()
                    if not state.release.wait(timeout=20):
                        raise TimeoutError("client did not receive an approved delta during the pause")
                    state.finished.set()
                    self.frame(LAST)
                    self.finish_stream()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as error:
            with state.lock:
                state.errors.append(str(error))


def main():
    if len(sys.argv) != 2:
        raise SystemExit("Usage: python tutoring_stream.integration.py http://127.0.0.1:PORT")
    root = sys.argv[1].rstrip("/")
    parsed = urllib.parse.urlsplit(root)
    if parsed.scheme != "http" or parsed.hostname not in ("127.0.0.1", "localhost", "::1"):
        raise SystemExit("An isolated loopback API is required")
    token = os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]
    state = ModelState()
    server = ThreadingHTTPServer(("127.0.0.1", 0), ModelHandler)
    server.daemon_threads = True
    server.state = state
    threading.Thread(target=server.serve_forever, daemon=True).start()
    count = 0

    def check(condition, label):
        nonlocal count
        if not condition:
            raise AssertionError(label)
        count += 1
        print("PASS", label, flush=True)

    def request(method, path, body=None, cookie=None, expected=200):
        headers = {"Origin": "http://localhost:5173", "Accept": "application/json"}
        if cookie:
            headers["Cookie"] = "smartcourse_session=" + cookie
        data = None
        if body is not None:
            headers["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(root + "/api/v1" + path, data=data, headers=headers, method=method)
        try:
            response = urllib.request.urlopen(req, timeout=40)
        except urllib.error.HTTPError as error:
            response = error
        with response:
            check(response.status == expected, f"{method} {path} returns {expected} (got {response.status})")
            cookie_header = response.headers.get("Set-Cookie", "")
            session = next((part.strip().split("=", 1)[1] for part in cookie_header.split(";")
                            if part.strip().startswith("smartcourse_session=")), None)
            return json.load(response), session

    def stream(cid, question, output=None):
        headers = {"Origin": "http://localhost:5173", "Cookie": "smartcourse_session=" + student,
                   "Content-Type": "application/json", "Accept": "text/event-stream"}
        data = json.dumps({"content": question, "reasoning_effort": "low"}).encode("utf-8")
        req = urllib.request.Request(root + "/api/v1/assistant/conversations/" + cid + "/messages/stream",
                                     data=data, headers=headers, method="POST")
        events = []
        try:
            with urllib.request.urlopen(req, timeout=35) as response:
                assert response.headers.get_content_type() == "text/event-stream"
                name, data = "", []
                for raw in response:
                    line = raw.decode("utf-8").rstrip("\r\n")
                    if line.startswith("event:"):
                        name = line[6:].strip()
                    elif line.startswith("data:"):
                        data.append(line[5:].lstrip())
                    elif not line and data:
                        event = (name, json.loads("\n".join(data)))
                        events.append(event)
                        if output is not None:
                            output.put(event)
                        name, data = "", []
        except Exception as error:
            if output is not None:
                output.put(("exception", error))
            else:
                raise
        finally:
            if output is not None:
                output.put(("closed", None))
        return events

    try:
        _, admin = request("POST", "/auth/admin", {"token": token})
        check(bool(admin), "administrator session created")
        request("PATCH", "/admin/ai-settings", {"base_url": f"http://127.0.0.1:{server.server_port}/v1",
                "model": "test-tutor", "protocol": "chat_completions", "reasoning_style": "compatible",
                "timeout_seconds": 30}, admin)
        name = "stream-student-" + uuid.uuid4().hex[:12]
        password = secrets.token_urlsafe(24)
        request("POST", "/admin/local-accounts", {"username": name, "display_name": name,
                "role": "student", "password": password}, admin)
        _, student = request("POST", "/auth/local", {"username": name, "password": password})
        check(bool(student), "student session created")
        classroom, _ = request("POST", "/classes", {"name": "Streaming regression"}, admin, 201)
        request("POST", "/classes/" + classroom["id"] + "/members", {"username": "local:" + name}, admin)

        def conversation():
            result, _ = request("POST", "/assistant/conversations", {"class_id": classroom["id"]}, student)
            return result["id"]

        cid = conversation()
        events = queue.Queue()
        reader = threading.Thread(target=stream, args=(cid, "SAFE_STREAM explain loops", events), daemon=True)
        reader.start()
        try:
            check(state.first_sent.wait(timeout=12), "upstream flushed the first plain-text block")
            deadline = time.monotonic() + 1
            received = []
            while time.monotonic() < deadline:
                try:
                    event = events.get(timeout=max(0.01, deadline - time.monotonic()))
                except queue.Empty:
                    break
                if event[0] in ("exception", "closed"):
                    raise AssertionError("reviewed stream ended while upstream was paused")
                received.append(event)
            check(not any(kind == "delta" for kind, _ in received),
                  "reviewed mode withholds content until the upstream finishes")
            check(not state.finished.is_set(), "reviewed upstream is still paused")
        finally:
            state.release.set()
            reader.join(timeout=35)
        check(not reader.is_alive(), "the completed stream closes")
        while not events.empty():
            received.append(events.get_nowait())
        check(not any(kind == "exception" for kind, _ in received), "the stream finishes without errors")
        check(any(kind == "done" for kind, _ in received), "the stream emits done")
        with state.lock:
            check(any(kind == "review" and not value for kind, value in state.calls),
                  "the completed answer was reviewed")
        content = "".join(data["content"] for kind, data in received if kind == "delta")
        check(content == FIRST + LAST, "approved deltas reconstruct the full answer")
        history, _ = request("GET", "/assistant/conversations/" + cid, cookie=student)
        check(any(m["role"] == "assistant" and m["content"] == content for m in history["messages"]),
              "the completed answer is persisted")

        unsafe_events = stream(conversation(), "UNSAFE_CASE explain loops")
        check(UNSAFE not in json.dumps(unsafe_events, ensure_ascii=False), "unsafe content is never streamed")
        with state.lock:
            check(any(kind == "review" and value for kind, value in state.calls), "unsafe content was reviewed")
            generations = sum(kind == "generation" for kind, _ in state.calls)
        denied_events = stream(conversation(), "DENY_CLASSIFICATION give a final answer")
        check(UNSAFE not in json.dumps(denied_events, ensure_ascii=False), "classifier denial leaks no unsafe content")
        with state.lock:
            check(sum(kind == "generation" for kind, _ in state.calls) == generations,
                  "classifier denial skips generation")
            check(not state.errors, "the mock upstream completed without errors")

        subprocess.run(
            ["psql", os.environ["DATABASE_URL"], "-X", "-v", "ON_ERROR_STOP=1", "-Atq"],
            input="UPDATE system_settings SET value=jsonb_set(value,'{assistant_integrity_mode}',"
                  "'\"prompt\"'::jsonb,true) WHERE key='ai' RETURNING value->>'assistant_integrity_mode';",
            text=True, check=True, capture_output=True,
        )
        with state.lock:
            start = len(state.calls)
        prompt_cid = conversation()
        prompt_events = queue.Queue()
        prompt_reader = threading.Thread(target=stream, args=(prompt_cid, "PROMPT_STREAM explain loops", prompt_events),
                                         daemon=True)
        prompt_reader.start()
        try:
            check(state.prompt_sent.wait(timeout=12), "prompt-only upstream flushed its first small deltas")
            deadline = time.monotonic() + 10
            prompt_received = []
            while time.monotonic() < deadline:
                try:
                    event = prompt_events.get(timeout=max(0.01, deadline - time.monotonic()))
                except queue.Empty:
                    break
                if event[0] in ("exception", "closed"):
                    raise AssertionError("prompt-only stream ended before the first deltas")
                prompt_received.append(event)
                if {kind for kind, _ in prompt_received} >= {"delta", "reasoning_delta"}:
                    break
            check({kind for kind, _ in prompt_received} >= {"delta", "reasoning_delta"},
                  "small content and reasoning deltas arrive before upstream completion")
            check(not state.prompt_finished.is_set(), "prompt-only upstream is still paused")
        finally:
            state.prompt_release.set()
            prompt_reader.join(timeout=35)
        check(not prompt_reader.is_alive(), "the prompt-only stream closes")
        while not prompt_events.empty():
            prompt_received.append(prompt_events.get_nowait())
        check(not any(kind == "exception" for kind, _ in prompt_received), "prompt-only stream has no errors")
        check(any(kind == "done" for kind, _ in prompt_received), "prompt-only stream emits done")
        prompt_content = "".join(data["content"] for kind, data in prompt_received if kind == "delta")
        prompt_reasoning = "".join(data["content"] for kind, data in prompt_received if kind == "reasoning_delta")
        check(prompt_content == PROMPT_FIRST + PROMPT_LAST, "prompt-only content reconstructs the answer")
        check(prompt_reasoning == PROMPT_REASONING + PROMPT_REASONING_LAST,
              "prompt-only reasoning reconstructs the response")
        history, _ = request("GET", "/assistant/conversations/" + prompt_cid, cookie=student)
        check(any(m["role"] == "assistant" and m["content"] == prompt_content and m["reasoning"] == prompt_reasoning
                  for m in history["messages"]), "prompt-only content and reasoning are persisted")
        with state.lock:
            check(state.calls[start:] == [("generation", False)], "prompt-only mode makes exactly one model request")
            check(not state.errors, "the prompt-only mock completed without errors")
        print(f"PASS {count} tutoring stream checks", flush=True)
    finally:
        state.release.set()
        state.prompt_release.set()
        server.shutdown()
        server.server_close()


if __name__ == "__main__":
    main()
