"""Integration with the official self-hosted Dify API and worker.

Dify creates and indexes its own documents, executes retrieval, and runs a
published Chatflow. Only SmartCourse's separate LLM endpoint is deterministic.
All credentials and teaching data belong to the disposable CI environment.
"""
import base64
import http.cookiejar
import json
import os
import pathlib
import secrets
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import dify_insights_http as fixture

DIFY = os.environ.get("DIFY_TEST_URL", "http://127.0.0.1:18500").rstrip("/")
OUT = pathlib.Path(".local/real-dify")
OUT.mkdir(parents=True, exist_ok=True)
CHECKS = []
REPORT = {"dify_version": os.environ.get("DIFY_TEST_VERSION", "1.13.3"),
          "indexing": "economy", "application": "published retrieval Chatflow",
          "smartcourse_model": "deterministic test provider", "checks": CHECKS}
TOPIC = "quartzloop"
MARKER = "MOOC_DIFY_REAL_" + uuid.uuid4().hex[:12].upper()
DOC_NAME = "Quartzloop course handout"
DOC_TEXT = f"Quartzloop quartzloop: {MARKER}. A loop must have a termination condition. Check the condition and update the counter independently."
OTHER_MARKER = "MOOC_OTHER_" + uuid.uuid4().hex[:12].upper()
COOKIE_JAR = http.cookiejar.CookieJar()
CONSOLE = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(COOKIE_JAR))
MODEL_REQUESTS = []


def check(name, condition):
    if not condition:
        raise AssertionError(name)
    CHECKS.append(name)
    print("PASS", name, flush=True)


def request(root, path, method="GET", body=None, headers=None, expected=(200,), opener=None, timeout=150):
    h = {"Accept": "application/json", **(headers or {})}
    if body is not None:
        h["Content-Type"] = "application/json"
    req = urllib.request.Request(root + path, data=None if body is None else json.dumps(body).encode(),
                                 headers=h, method=method)
    try:
        with (opener.open(req, timeout=timeout) if opener else urllib.request.urlopen(req, timeout=timeout)) as response:
            status = response.status
            raw = response.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    try:
        data = json.loads(raw) if raw else {}
    except (ValueError, UnicodeDecodeError):
        data = {"message": raw.decode("utf-8", "replace")[:400]}
    if isinstance(expected, int):
        expected = (expected,)
    if status not in expected:
        # Do not include request bodies, credentials, or headers in diagnostics.
        if isinstance(data, dict):
            detail = str(data.get("code", "")) + " " + str(data.get("message", data.get("error", "")))
        else:
            detail = str(type(data))
        raise AssertionError(f"{method} {path}: expected {expected}, received {status}: {detail[:500]}")
    return data


def console(path, method="GET", body=None, expected=(200, 201, 204)):
    csrf = next((c.value for c in COOKIE_JAR if c.name.removeprefix("__Host-") == "csrf_token"), None)
    headers = {"X-CSRF-Token": csrf} if csrf else {}
    return request(DIFY, "/console/api" + path, method, body, headers, expected, CONSOLE)


def service(path, key, method="GET", body=None, expected=(200, 201, 204)):
    return request(DIFY, "/v1" + path, method, body, {"Authorization": "Bearer " + key}, expected)


def wait_ready(url, path, seconds=360):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        try:
            return request(url, path, timeout=5)
        except (OSError, AssertionError):
            time.sleep(2)
    raise TimeoutError("Service did not become ready: " + url + path)


def bootstrap():
    status = wait_ready(DIFY, "/console/api/setup")
    check("fresh self-hosted Dify instance", status["step"] == "not_started")
    password = "CiTest!" + secrets.token_hex(12)
    email = "dify-ci@example.org"
    console("/setup", "POST", {"email": email, "name": "MOOC Integration", "password": password,
                              "language": "en-US"})
    console("/login", "POST", {"email": email, "password": base64.b64encode(password.encode()).decode(),
                              "remember_me": False})
    check("Dify console login and CSRF session", any(c.name.endswith("access_token") for c in COOKIE_JAR)
          and any(c.name.endswith("csrf_token") for c in COOKIE_JAR))
    key = console("/datasets/api-keys", "POST", {})["token"]
    check("Dify issued a dataset Service API key", key.startswith("dataset-"))
    return key


def create_dataset(key, name, title, content):
    ds = service("/datasets", key, "POST", {"name": name, "description": "Isolated integration fixture",
                                          "indexing_technique": "economy"})
    dataset = ds["id"]
    uuid.UUID(dataset)
    retrieval = {"search_method": "keyword_search", "reranking_enable": False,
                 "top_k": 4, "score_threshold_enabled": False, "score_threshold": 0}
    service("/datasets/" + dataset, key, "PATCH", {"retrieval_model": retrieval})
    created = service("/datasets/" + dataset + "/document/create-by-text", key, "POST",
                      {"name": title, "text": content, "indexing_technique": "economy",
                       "doc_language": "English", "process_rule": {"mode": "automatic"}})
    document = created["document"]["id"]
    status_path = f"/datasets/{dataset}/documents/{created['batch']}/indexing-status"
    end = time.monotonic() + 240
    while time.monotonic() < end:
        data = service(status_path, key)["data"]
        if any(d["indexing_status"] == "error" for d in data):
            raise AssertionError("Dify indexing failed: " + str(data))
        if data and all(d["indexing_status"] == "completed" for d in data):
            check("Dify worker indexed " + name, all(d.get("completed_segments", 1) > 0 for d in data))
            return dataset, document
        time.sleep(2)
    raise TimeoutError("Dify document indexing: " + name)


def create_chatflow(dataset):
    app = console("/apps", "POST", {"name": "MOOC Integration Chatflow", "mode": "advanced-chat",
                                    "icon_type": "emoji", "icon": "📘", "icon_background": "#E0F2FE"})["id"]
    start, retrieval, answer = "1000000000001", "1000000000002", "1000000000003"

    def node(node_id, kind, x, data):
        return {"id": node_id, "type": "custom", "position": {"x": x, "y": 100},
                "positionAbsolute": {"x": x, "y": 100}, "width": 244, "height": 100,
                "sourcePosition": "right", "targetPosition": "left",
                "data": {"type": kind, "title": kind, "desc": "", **data}}

    def edge(source, target, source_type, target_type):
        return {"id": source + "-source-" + target + "-target", "type": "custom",
                "source": source, "sourceHandle": "source", "target": target, "targetHandle": "target",
                "data": {"sourceType": source_type, "targetType": target_type, "isInIteration": False}}

    graph = {
        "nodes": [
            node(start, "start", 0, {"variables": [
                {"variable": "course", "label": "Course", "type": "text-input", "required": True,
                 "max_length": 64, "options": []},
                {"variable": "lookup_query", "label": "Lookup query", "type": "text-input",
                 "required": True, "max_length": 250, "options": []}]}),
            node(retrieval, "knowledge-retrieval", 300,
                 {"dataset_ids": [dataset], "query_variable_selector": [start, "lookup_query"],
                  "retrieval_mode": "multiple", "multiple_retrieval_config": {
                      "top_k": 4, "reranking_enable": False, "reranking_mode": "reranking_model"},
                  "metadata_filtering_mode": "disabled"}),
            node(answer, "answer", 600,
                 {"answer": "{{#" + start + ".course#}}: Check the loop termination condition. "
                            "Retrieved material: {{#" + retrieval + ".result#}}"}),
        ],
        "edges": [edge(start, retrieval, "start", "knowledge-retrieval"),
                  edge(retrieval, answer, "knowledge-retrieval", "answer")],
        "viewport": {"x": 0, "y": 0, "zoom": 1},
    }
    console(f"/apps/{app}/workflows/draft", "POST",
            {"graph": graph, "features": {"retriever_resource": {"enabled": True}},
             "environment_variables": [], "conversation_variables": []})
    console(f"/apps/{app}/workflows/publish", "POST", {})
    console(f"/apps/{app}/api-enable", "POST", {"enable_api": True})
    key = console(f"/apps/{app}/api-keys", "POST", {})["token"]
    check("Dify published a real retrieval Chatflow and issued an app key", key.startswith("app-"))
    return app, key


class TutorModelFixture(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        messages = payload["messages"]
        model_input = json.dumps(messages, ensure_ascii=False)
        MODEL_REQUESTS.append(model_input)
        system = messages[0]["content"]
        if "academic integrity classifier" in system:
            content = json.dumps({"allowed": "COMPLETE_SOLUTION_REQUEST" not in model_input})
        elif "Review tutoring output" in system:
            content = json.dumps({"safe": True})
        elif MARKER in model_input:
            content = "Use the loop termination condition and inspect the counter. " + MARKER
        else:
            content = "Inspect the termination condition."
        data = json.dumps({"choices": [{"message": {"content": content}}]}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


def mooc(path, who=fixture.teacher, method="GET", body=None, expected=200):
    return request(fixture.root, "/api/v1" + path, method, body,
                   {"Cookie": "smartcourse_session=" + fixture.tokens[who], "Origin": fixture.ORIGIN},
                   expected)


def ask(cid, question, context=None, who=fixture.student):
    return mooc(f"/assistant/conversations/{cid}/messages", who, "POST",
                {"content": question, "context": context or {}})


def run_mooc(dataset, other_dataset, dataset_key, app, app_key):
    fixture.seed()
    admin_id, admin_token = str(uuid.uuid4()), str(uuid.uuid4())
    fixture.tokens[admin_id] = admin_token
    fixture.sql(f"""
INSERT INTO users(id,username,display_name,platform_role)
 VALUES('{admin_id}','dify-admin-{admin_id}','Dify integration administrator','admin');
INSERT INTO sessions(token,user_id,expires_at) VALUES('{admin_token}','{admin_id}',now()+interval '1 day');
""")
    runtime_path = "/admin/runtime-settings"
    mooc(runtime_path, admin_id, "PATCH", {"values": {"DIFY_ALLOWED_BASE_URLS": ""}})
    cls = fixture.class_id
    path = "/classes/" + cls + "/dify"
    cfg = {"enabled": True, "base_url": DIFY + "/v1", "mode": "dataset", "dataset_id": dataset,
           "api_key": dataset_key, "inputs": {}}
    check("Saved empty Dify approval list overrides the deployment environment",
          mooc(path)["allowed_base_urls"] == [])
    mooc(path, fixture.teacher, "PATCH", cfg, 400)
    mooc(runtime_path, admin_id, "PATCH", {"values": {"DIFY_ALLOWED_BASE_URLS": DIFY + "/v1", "DIFY_CHAT_TIMEOUT_SECONDS": 300}})
    check("Teacher sees the new Dify approval list without restarting",
          mooc(path)["allowed_base_urls"] == [DIFY + "/v1"])
    mooc(path, fixture.student, expected=403)
    mooc(path, fixture.outsider, expected=403)
    mooc(path, fixture.student, "PATCH", cfg, 403)
    mooc(path, fixture.teacher, "PATCH", {**cfg, "base_url": "http://unapproved.invalid/v1"}, 400)
    check("SmartCourse teacher-only configuration and allowed URL enforcement", True)
    saved = mooc(path, method="PATCH", body=cfg)
    check("real Dify key stored without being returned", saved["api_key_configured"] and dataset_key not in json.dumps(saved))
    mooc(runtime_path, admin_id, "PATCH", {"values": {"DIFY_ALLOWED_BASE_URLS": ""}})
    mooc(path + "/test", method="POST", body={"query": TOPIC}, expected=400)
    check("Revoking Dify approval blocks an already saved connection", True)
    mooc(runtime_path, admin_id, "PATCH", {"values": {"DIFY_ALLOWED_BASE_URLS": DIFY + "/v1"}})
    tested = mooc(path + "/test", method="POST", body={"query": TOPIC})
    check("SmartCourse connection test retrieves the actual indexed document",
          tested["count"] > 0 and any(MARKER in s["excerpt"] and DOC_NAME in s["title"] for s in tested["sources"]))
    cid = mooc("/assistant/conversations", fixture.student, "POST",
               {"class_id": cls, "item_id": fixture.item})["id"]
    first = ask(cid, "Explain " + TOPIC, {"selected_text": "prior-attachment-quartzloop"})
    check("dataset mode sends real retrieved content to the tutor model",
          MARKER in first["content"] and any(MARKER in m for m in MODEL_REQUESTS))
    check("dataset mode returns a real Dify document citation",
          any(DOC_NAME in s["title"] and MARKER in s["excerpt"] for s in first["sources"]))
    check("unrelated knowledge base data is excluded",
          OTHER_MARKER not in json.dumps(first, ensure_ascii=False))
    ask(cid, "Explain " + TOPIC + " again")
    check("follow-up uses previous attachment", any("prior-attachment-quartzloop" in m for m in MODEL_REQUESTS[-3:]))
    mooc("/assistant/conversations/" + cid, fixture.other, expected=404)
    refused = ask(cid, "COMPLETE_SOLUTION_REQUEST")
    check("academic-integrity check blocks direct solutions", "请先描述你的思路" in refused["content"])
    mooc(path, method="PATCH", body={**cfg, "api_key": "invalid-ci-key"})
    mooc(path + "/test", method="POST", body={"query": TOPIC}, expected=502)
    check("invalid real Dify key causes connection failure", True)
    mooc(path, method="PATCH", body={**cfg, "dataset_id": other_dataset})
    tested_other = mooc(path + "/test", method="POST", body={"query": TOPIC})
    check("dataset selection is honored", any(OTHER_MARKER in s["excerpt"] for s in tested_other["sources"])
          and MARKER not in json.dumps(tested_other))
    chat_cfg = {**cfg, "mode": "chat", "dataset_id": None, "api_key": app_key,
                "inputs": {"course": "Java", "lookup_query": TOPIC}}
    saved = mooc(path, method="PATCH", body=chat_cfg)
    check("real Chatflow application settings saved", saved["mode"] == "chat" and saved["api_key_configured"]
          and app_key not in json.dumps(saved))
    test_chat = mooc(path + "/test", method="POST", body={"query": TOPIC})
    check("real Chatflow connection test executes retrieval and answer nodes",
          test_chat["ok"] and "Java" in test_chat["answer"] and MARKER in test_chat["answer"])
    check("connection test does not invent unavailable Chatflow citations", test_chat["sources"] == [])
    chat_cid = mooc("/assistant/conversations", fixture.student, "POST",
                    {"class_id": cls, "item_id": fixture.item})["id"]
    chat_answer = ask(chat_cid, "Explain " + TOPIC, {"selected_text": "chat-attachment-quartzloop"})
    check("student receives actual Dify Chatflow response", "Java" in chat_answer["content"]
          and MARKER in chat_answer["content"])
    check("Chatflow without citation metadata preserves local course citations",
          bool(chat_answer["sources"]) and not any(s.get("location") == "Dify 知识库" for s in chat_answer["sources"]))
    again = ask(chat_cid, "What condition should I check next for " + TOPIC + "?")
    check("second real Chatflow response", MARKER in again["content"])
    hist = mooc("/assistant/conversations/" + chat_cid, fixture.student)
    check("persisted Chatflow history", len(hist["messages"]) == 4
          and hist["messages"][0]["context"]["selected_text"] == "chat-attachment-quartzloop"
          and MARKER in hist["messages"][-1]["content"])
    # Dify records the complete query JSON from the application, including history.
    convs = service("/conversations?user=" + chat_cid + "&limit=20", app_key)["data"]
    queries = []
    for conv in convs:
        msgs = service("/messages?user=" + chat_cid + "&conversation_id=" + conv["id"] + "&limit=20", app_key)["data"]
        queries.extend(m["query"] for m in msgs)
    check("Dify itself received the prior attachment on the follow-up request",
          any("What condition should I check next" in q and "chat-attachment-quartzloop" in q for q in queries))
    mooc(path, method="PATCH", body={**chat_cfg, "enabled": False, "clear_api_key": True, "api_key": ""})
    check("Dify configuration can be disabled and key removed",
          not mooc(path)["enabled"] and not mooc(path)["api_key_configured"])
    REPORT.update({"dataset_result": tested, "chat_result": test_chat,
                   "dataset_answer": first, "chat_answer": chat_answer,
                   "chat_followup": again, "dify_app_id": app})


def main(binary):
    dataset_key = bootstrap()
    dataset, doc = create_dataset(dataset_key, "MOOC Quartzloop", DOC_NAME, DOC_TEXT)
    other_dataset, _ = create_dataset(dataset_key, "MOOC Other", "Other course handout",
                                      f"Quartzloop quartzloop: {OTHER_MARKER}. A different classroom document.")
    direct = service(f"/datasets/{dataset}/retrieve", dataset_key, "POST", {"query": TOPIC})
    check("official Dataset API returns persisted segments", any(MARKER in r["segment"]["content"]
          and r["segment"]["document"]["id"] == doc for r in direct["records"]))
    service(f"/datasets/{dataset}/retrieve", "invalid-ci-key", "POST", {"query": TOPIC}, expected=(401, 403))
    check("Dify rejects an invalid dataset API key", True)
    app, app_key = create_chatflow(dataset)
    direct_chat = service("/chat-messages", app_key, "POST",
                          {"query": "Explain quartzloop", "inputs": {"course": "Java", "lookup_query": TOPIC},
                           "response_mode": "blocking", "conversation_id": "", "user": "direct-integration-test"})
    check("official Chat API executes published Chatflow", MARKER in direct_chat["answer"])
    check("direct-answer Chatflow omits LLM-generated retriever metadata",
          not direct_chat.get("metadata", {}).get("retriever_resources"))
    REPORT["direct_chat_response"] = direct_chat
    mock = ThreadingHTTPServer(("127.0.0.1", 0), TutorModelFixture)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    fixture.root = f"http://127.0.0.1:{port}"
    with tempfile.TemporaryDirectory() as storage, (OUT / "smartcourse-api.log").open("w") as log:
        env = dict(os.environ, BIND_ADDRESS=f"127.0.0.1:{port}", PUBLIC_URL=fixture.ORIGIN,
                   STORAGE_PATH=storage, AI_BASE_URL=f"http://127.0.0.1:{mock.server_port}/v1",
                   AI_MODEL="dify-integration-model-fixture", AI_API_KEY="test-model-key",
                   DIFY_ALLOWED_BASE_URLS=DIFY + "/v1", ASSISTANT_RATE_LIMIT_PER_MINUTE="30")
        api = subprocess.Popen([binary], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            wait_ready(fixture.root, "/api/v1/health", 90)
            run_mooc(dataset, other_dataset, dataset_key, app, app_key)
        finally:
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait()
            mock.shutdown()


if __name__ == "__main__":
    REPORT["passed"] = False
    try:
        main(str(pathlib.Path(sys.argv[1]).resolve()))
        REPORT["passed"] = True
        print(f"REAL_DIFY_INTEGRATION_PASSED {len(CHECKS)} checks", flush=True)
    finally:
        (OUT / "result.json").write_text(json.dumps(REPORT, ensure_ascii=False, indent=2), encoding="utf-8")
