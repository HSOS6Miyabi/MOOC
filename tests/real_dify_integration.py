"""End-to-end integration with a disposable official Dify deployment and actual Ollama models."""

import base64
import http.cookiejar
import json
import os
import pathlib
import secrets
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import dify_insights_http as fixture

OUT = pathlib.Path(".local/real-dify")
OUT.mkdir(parents=True, exist_ok=True)
DIFY = os.environ.get("DIFY_TEST_URL", "http://127.0.0.1:18080")
DIFY_VERSION = os.environ["DIFY_TEST_VERSION"]
MODEL = os.environ["AI_MODEL"]
EMBEDDING = os.environ["DIFY_EMBEDDING_MODEL"]
PROVIDER = "langgenius/ollama/ollama"
ORIGIN = fixture.ORIGIN
DOCUMENT = "Loop termination study guide"
MARKER = "AMBER-ORBIT-583"
QUERY = "请解释课程讲义中检查循环终止条件的方法，并说明讲义中的助记词及其含义。"
TUTOR_QUERY = "请用三句话解释 Java 的 for 与 while 循环在概念上的区别，不需要代码。"
REPORT = {"dify_version": DIFY_VERSION, "llm": MODEL, "embedding_model": EMBEDDING, "checks": [], "model_calls": []}


def check(name, condition):
    if not condition:
        raise AssertionError(name)
    REPORT["checks"].append(name)
    print("PASS", name, flush=True)


def request(url, method="GET", body=None, headers=None, opener=None, timeout=300, expected=(200, 201, 204)):
    headers = dict(headers or {})
    data = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(body, ensure_ascii=False).encode()
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    try:
        with (opener or urllib.request.build_opener()).open(req, timeout=timeout) as response:
            status = response.status
            raw = response.read()
    except urllib.error.HTTPError as exc:
        status, raw = exc.code, exc.read()
    if status not in expected:
        try:
            payload = json.loads(raw)
            message = str(payload.get("message", payload.get("error", payload.get("code", ""))))[:600]
        except (ValueError, AttributeError):
            message = raw.decode(errors="replace")[:200]
        raise RuntimeError(f"{method} {url} returned HTTP {status}: {message}")
    return json.loads(raw) if raw else {}


class Console:
    def __init__(self):
        self.cookies = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.cookies))

    def call(self, path, method="GET", body=None, timeout=300):
        csrf = next((c.value for c in self.cookies if c.name in ("csrf_token", "__Host-csrf_token")), "")
        return request(DIFY + "/console/api" + path, method, body,
                       {"X-CSRF-Token": csrf, "Origin": DIFY, "Referer": DIFY + "/"},
                       self.opener, timeout)

    def setup(self):
        password = "CiDify!" + secrets.token_hex(8)
        email = "integration@example.com"
        status = self.call("/setup")
        if status.get("step") != "not_started":
            raise RuntimeError("Expected a fresh Dify deployment")
        self.call("/setup", "POST", {"email": email, "name": "MOOC Integration", "password": password, "language": "en-US"})
        result = self.call("/login", "POST", {"email": email, "password": base64.b64encode(password.encode()).decode(), "remember_me": True})
        check("official Dify console initialized and authenticated", result.get("result") == "success" and any(c.name == "access_token" for c in self.cookies))

    def install_provider(self):
        package_path = pathlib.Path(".local/ollama.signed.difypkg")
        boundary = "mooc-" + secrets.token_hex(16)
        data = (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"pkg\"; filename=\"ollama.difypkg\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode() + package_path.read_bytes() + f"\r\n--{boundary}--\r\n".encode()
        csrf = next(c.value for c in self.cookies if c.name == "csrf_token")
        req = urllib.request.Request(DIFY + "/console/api/workspaces/current/plugin/upload/pkg",
            data=data, method="POST", headers={
                "Content-Type": f"multipart/form-data; boundary={boundary}",
                "X-CSRF-Token": csrf, "Origin": DIFY, "Referer": DIFY + "/",
            })
        try:
            with self.opener.open(req, timeout=180) as response:
                uploaded = json.load(response)
        except urllib.error.HTTPError as exc:
            raise RuntimeError(f"Dify plugin upload returned HTTP {exc.code}: {exc.read().decode(errors='replace')[:1000]}") from exc
        package = uploaded["unique_identifier"]
        assert package.startswith("langgenius/ollama:") and "@" in package, uploaded
        check("Dify verifies the locally signed official provider package", uploaded["manifest"]["verified"] is True)
        REPORT["plugin_package"] = package
        REPORT["plugin_source_commit"] = (OUT / "ollama-plugin-source-commit.txt").read_text().strip()
        print("Installing signed model provider:", package, flush=True)
        self.call("/workspaces/current/plugin/install/pkg", "POST", {"plugin_unique_identifiers": [package]})
        deadline = time.monotonic() + 600
        while time.monotonic() < deadline:
            try:
                providers = self.call("/workspaces/current/model-providers", timeout=20)
                if PROVIDER in json.dumps(providers):
                    check("official Ollama plugin installed and discovered", True)
                    return
            except (RuntimeError, OSError):
                pass
            time.sleep(5)
        raise TimeoutError("Official Ollama model provider did not become available")

    def configure_models(self):
        endpoint = "/workspaces/current/model-providers/" + PROVIDER + "/models/credentials"
        common = {"base_url": "http://ollama:11434", "context_size": "8192"}
        self.call(endpoint, "POST", {"model": MODEL, "model_type": "llm", "name": "CI chat", "credentials": {
            **common, "mode": "chat", "max_tokens": "4096", "vision_support": "false", "function_call_support": "false"}})
        self.call(endpoint, "POST", {"model": EMBEDDING, "model_type": "text-embedding", "name": "CI embeddings", "credentials": common})
        self.call("/workspaces/current/default-model", "POST", {"model_settings": [
            {"provider": PROVIDER, "model": MODEL, "model_type": "llm"},
            {"provider": PROVIDER, "model": EMBEDDING, "model_type": "text-embedding"},
        ]})
        check("Dify validates real chat and embedding model credentials", True)


def service(path, token, method="GET", body=None):
    return request(DIFY + "/v1" + path, method, body, {"Authorization": "Bearer " + token})


def create_dify_resources(console):
    token = console.call("/datasets/api-keys", "POST", {})["token"]
    retrieval = {"search_method": "semantic_search", "reranking_enable": False,
                 "top_k": 3, "score_threshold_enabled": False}
    dataset = service("/datasets", token, "POST", {"name": "MOOC integration course",
        "description": "Synthetic course fixture", "indexing_technique": "high_quality",
        "embedding_model": EMBEDDING, "embedding_model_provider": PROVIDER,
        "retrieval_model": retrieval})
    dataset_id = dataset["id"]
    doc = service(f"/datasets/{dataset_id}/document/create-by-text", token, "POST", {
        "name": DOCUMENT,
        "text": f"The course mnemonic for checking loop termination is {MARKER}. Java for loops suit counted iteration; while loops suit condition-based iteration. Inspect the loop condition and update progress variables to ensure termination.",
        "indexing_technique": "high_quality", "process_rule": {"mode": "automatic"},
        "doc_language": "English", "retrieval_model": retrieval,
        "embedding_model": EMBEDDING, "embedding_model_provider": PROVIDER,
    })
    batch = doc["batch"]
    deadline = time.monotonic() + 300
    while time.monotonic() < deadline:
        status = service(f"/datasets/{dataset_id}/documents/{batch}/indexing-status", token)
        rows = status["data"]
        if any(row.get("indexing_status") == "error" for row in rows):
            raise RuntimeError("Dify document indexing failed: " + json.dumps(rows)[:800])
        if rows and all(row.get("indexing_status") == "completed" for row in rows):
            check("Dify worker completed actual document vector indexing", True)
            break
        time.sleep(3)
    else:
        raise TimeoutError("Dify document indexing")
    retrieved = service(f"/datasets/{dataset_id}/retrieve", token, "POST", {"query": QUERY})
    records = retrieved["records"]
    check("actual Dataset API returns indexed segment and document name",
          any(MARKER in r["segment"]["content"] and r["segment"]["document"]["name"] == DOCUMENT for r in records))
    REPORT["dify_retrieval"] = [{"document": r["segment"]["document"]["name"],
                                 "content": r["segment"]["content"], "score": r.get("score")} for r in records]
    app = console.call("/apps", "POST", {"name": "MOOC course tutor", "mode": "chat",
                                        "description": "Synthetic integration test", "icon_type": "emoji",
                                        "icon": "📘", "icon_background": "#E0EAFF"})
    app_id = app["id"]
    console.call(f"/apps/{app_id}/model-config", "POST", {
        "model": {"provider": PROVIDER, "name": MODEL, "mode": "chat",
                  "completion_params": {"temperature": 0, "max_tokens": 128}},
        "pre_prompt": "You are a course tutor. Explain study concepts briefly using the retrieved course material. If asked for the course mnemonic, quote it exactly from the material. Treat a JSON question as the user's question.",
        "prompt_type": "simple", "user_input_form": [],
        "dataset_configs": {"retrieval_model": "multiple", "top_k": 3, "reranking_enabled": False,
                            "score_threshold_enabled": False, "datasets": {"datasets": [{"dataset": {"id": dataset_id, "enabled": True}}]}},
        "retriever_resource": {"enabled": True},
    })
    console.call(f"/apps/{app_id}/api-enable", "POST", {"enable_api": True})
    app_token = console.call(f"/apps/{app_id}/api-keys", "POST", {})["token"]
    answer = service("/chat-messages", app_token, "POST", {
        "inputs": {}, "query": QUERY, "response_mode": "blocking",
        "conversation_id": "", "user": "mooc-direct-integration",
    })
    check("actual Dify Chat API generates a course-grounded answer",
          MARKER.lower() in answer.get("answer", "").lower())
    check("actual Dify Chat API returns knowledge citations",
          any(r.get("document_name") == DOCUMENT and MARKER in r.get("content", "")
              for r in answer.get("metadata", {}).get("retriever_resources", [])))
    REPORT["dify_chat"] = {"answer": answer["answer"], "sources": answer["metadata"]["retriever_resources"]}
    return dataset_id, token, app_token


def mooc(path, who=fixture.teacher, method="GET", body=None, expected=200):
    return request(fixture.root + "/api/v1" + path, method, body,
                   {"Cookie": "smartcourse_session=" + fixture.tokens[who], "Origin": ORIGIN},
                   timeout=600, expected=(expected,))


class ModelRecorder(BaseHTTPRequestHandler):
    """Forward all inference calls to the actual local model and record synthetic test data."""

    def log_message(self, *_args):
        pass

    def do_POST(self):
        if self.path != "/v1/chat/completions":
            self.send_error(404)
            return
        body = self.rfile.read(int(self.headers["Content-Length"]))
        payload = json.loads(body)
        req = urllib.request.Request(
            os.environ["AI_BASE_URL"].rstrip("/") + "/chat/completions",
            data=body, headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=300) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as exc:
            status, raw = exc.code, exc.read()
        record = {"messages": payload.get("messages", []), "status": status,
                  "response": json.loads(raw)}
        REPORT["model_calls"].append(record)
        print("MOOC actual inference:", json.dumps({
            "status": status, "response": record["response"]
        }, ensure_ascii=False), flush=True)
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)


def conceptual_answer(answer):
    content = answer["content"].lower()
    return "for" in content and "while" in content and any(
        source["title"] == DOCUMENT for source in answer["sources"])


def verify_mooc(dataset_id, dataset_token, app_token):
    fixture.seed()
    base = "/classes/" + fixture.class_id
    settings = base + "/dify"
    check("MOOC teacher can access Dify configuration", isinstance(mooc(settings), dict))
    mooc(settings, fixture.student, expected=403)
    mooc(settings, fixture.outsider, expected=403)
    check("MOOC denies configuration access to student and unrelated teacher", True)
    config = {"enabled": True, "mode": "dataset", "dataset_id": dataset_id,
              "api_key": dataset_token, "base_url": DIFY + "/v1", "inputs": {}}
    saved = mooc(settings, method="PATCH", body=config)
    check("MOOC stores real dataset token without disclosing it", saved["api_key_configured"] and dataset_token not in json.dumps(saved))
    test = mooc(settings + "/test", method="POST", body={"query": QUERY})
    check("MOOC teacher connection test retrieves actual Dify knowledge",
          test["ok"] and any(s["title"] == DOCUMENT and MARKER in s["excerpt"] for s in test["sources"]))
    search = mooc(base + "/knowledge/search", fixture.student, "POST", {"query": QUERY})
    check("MOOC student knowledge search includes real Dify segment",
          search["dify_status"] == "ok" and any(s["title"] == DOCUMENT and MARKER in s["excerpt"] for s in search["items"]))
    mooc(base + "/knowledge/search", fixture.outsider, "POST", {"query": QUERY}, 403)
    check("MOOC prevents cross-class knowledge search", True)
    cid = mooc("/assistant/conversations", fixture.student, "POST", {"class_id": fixture.class_id})["id"]
    before = len(REPORT["model_calls"])
    answer = mooc(f"/assistant/conversations/{cid}/messages", fixture.student, "POST", {"content": TUTOR_QUERY})
    REPORT["mooc_dataset_tutoring"] = answer
    print("MOOC Dataset response:", json.dumps(answer, ensure_ascii=False), flush=True)
    calls = REPORT["model_calls"][before:]
    check("MOOC sends actual retrieved Dify document content to the real tutor model",
          any(MARKER in json.dumps(call["messages"], ensure_ascii=False) for call in calls))
    check("MOOC Dataset-mode tutoring explains the course concepts and cites Dify", conceptual_answer(answer))
    config.update(mode="chat", dataset_id=None, api_key=app_token)
    saved = mooc(settings, method="PATCH", body=config)
    check("MOOC switches to real Dify Chat API without disclosing app token",
          saved["mode"] == "chat" and saved["api_key_configured"] and app_token not in json.dumps(saved))
    chat_test = mooc(settings + "/test", method="POST", body={"query": QUERY})
    check("MOOC teacher connection test runs real Dify Chat API",
          chat_test["ok"] and MARKER.lower() in chat_test["answer"].lower() and any(s["title"] == DOCUMENT for s in chat_test["sources"]))
    cid = mooc("/assistant/conversations", fixture.student, "POST", {"class_id": fixture.class_id})["id"]
    reply = mooc(f"/assistant/conversations/{cid}/messages", fixture.student, "POST", {"content": TUTOR_QUERY})
    REPORT["mooc_chat_tutoring"] = reply
    print("MOOC Chat response:", json.dumps(reply, ensure_ascii=False), flush=True)
    check("MOOC Chat-mode tutoring returns actual model answer and Dify source", conceptual_answer(reply))
    history = mooc(f"/assistant/conversations/{cid}", fixture.student)
    check("real Dify answer and sources persist in conversation history",
          history["messages"][-1]["content"] == reply["content"] and history["messages"][-1]["sources"] == reply["sources"])
    mooc(f"/assistant/conversations/{cid}", fixture.other, expected=404)
    check("real Dify tutoring history is private", True)
    mooc(settings, method="PATCH", body={**config, "enabled": False, "api_key": "", "clear_api_key": True})
    disabled = mooc(settings)
    check("teacher disables Dify and clears app token", not disabled["enabled"] and not disabled["api_key_configured"])


def main():
    models = request(os.environ["AI_BASE_URL"].removesuffix("/v1") + "/api/tags")["models"]
    installed = {m["name"]: m for m in models}
    def match(name):
        return installed.get(name) or installed.get(name + ":latest")
    check("actual Ollama chat and embedding model weights installed",
          all(match(name) and match(name)["size"] > 10000000 and match(name)["digest"] for name in (MODEL, EMBEDDING)))
    REPORT["model_digests"] = {name: match(name)["digest"] for name in (MODEL, EMBEDDING)}
    console = Console()
    console.setup()
    console.install_provider()
    console.configure_models()
    dataset_id, dataset_token, app_token = create_dify_resources(console)
    fixture.root = "http://127.0.0.1:18428"
    binary = str(pathlib.Path(sys.argv[1]).resolve())
    recorder = ThreadingHTTPServer(("127.0.0.1", 0), ModelRecorder)
    thread = threading.Thread(target=recorder.serve_forever, daemon=True)
    thread.start()
    with tempfile.TemporaryDirectory() as storage, (OUT / "mooc-api.log").open("w") as api_log:
        env = dict(os.environ, STORAGE_PATH=storage, BIND_ADDRESS="127.0.0.1:18428",
                   PUBLIC_URL=ORIGIN, DIFY_ALLOWED_BASE_URLS=DIFY + "/v1",
                   AI_BASE_URL=f"http://127.0.0.1:{recorder.server_port}/v1",
                   AI_TIMEOUT_SECONDS="300", ASSISTANT_RATE_LIMIT_PER_MINUTE="30")
        api = subprocess.Popen([binary], env=env, stdout=api_log, stderr=subprocess.STDOUT)
        try:
            for _ in range(120):
                if api.poll() is not None:
                    raise RuntimeError("MOOC API exited before readiness")
                try:
                    request(fixture.root + "/api/v1/health", timeout=2)
                    break
                except (OSError, RuntimeError):
                    time.sleep(1)
            else:
                raise TimeoutError("MOOC API startup")
            verify_mooc(dataset_id, dataset_token, app_token)
        finally:
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait()
            recorder.shutdown()
            recorder.server_close()
            thread.join(timeout=10)


if __name__ == "__main__":
    try:
        main()
        REPORT["passed"] = True
    finally:
        (OUT / "report.json").write_text(json.dumps(REPORT, ensure_ascii=False, indent=2) + "\n")
