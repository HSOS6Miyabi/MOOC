"""Exercise the deployed API against a local, non-cloud reasoning model."""

import json
import os
import pathlib
import re
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

import dify_insights_http as fixture

OUT = pathlib.Path(".local/real-reasoning")
OUT.mkdir(parents=True, exist_ok=True)
MODEL = os.environ["AI_MODEL"]
ENDPOINT = os.environ["AI_BASE_URL"].rstrip("/")
RESULTS = []


def check(name, condition):
    assert condition, name
    print("PASS", name, flush=True)


def call(path, who=fixture.admin, method="GET", body=None, expected=200):
    request = urllib.request.Request(
        fixture.root + "/api/v1" + path,
        None if body is None else json.dumps(body).encode(),
        {"Cookie": "smartcourse_session=" + fixture.tokens[who],
         "Origin": fixture.ORIGIN, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(request, timeout=360) as response:
            status, value = response.status, json.load(response)
    except urllib.error.HTTPError as error:
        status, value = error.code, json.load(error)
    assert status == expected, (path, body, status, value)
    return value


def model_info():
    base = ENDPOINT.removesuffix("/v1")
    with urllib.request.urlopen(base + "/api/version", timeout=10) as response:
        version = json.load(response)
    with urllib.request.urlopen(base + "/api/tags", timeout=10) as response:
        models = json.load(response)["models"]
    model = next(m for m in models if m["name"] == MODEL)
    check("actual local model weights", model["size"] > 100_000_000 and bool(model["digest"]))
    request = urllib.request.Request(
        base + "/api/show",
        json.dumps({"model": MODEL}).encode(),
        {"Content-Type": "application/json"},
    )
    with urllib.request.urlopen(request, timeout=10) as response:
        capabilities = json.load(response)
    (OUT / "model.json").write_text(json.dumps({
        "version": version, "model": model,
        "capabilities": capabilities.get("capabilities"),
        "thinking": capabilities.get("thinking"),
    }, ensure_ascii=False, indent=2))
    check("actual reasoning model", "thinking" in capabilities.get("capabilities", []))


def verify_usage():
    count = fixture.sql(f"""
        SELECT count(*) FROM ai_model_usage
        WHERE user_id='{fixture.admin}' AND status='success'
            AND total_tokens>0 AND model='{MODEL}'
    """)
    check("actual token usage recorded", int(count) > 0)


def run():
    model_info()
    fixture.seed()
    class_id = fixture.class_id
    draft_path = f"/classes/{class_id}/teaching-drafts"
    for protocol in ("chat_completions", "responses"):
        settings = call("/admin/ai-settings", method="PATCH", body={
            "base_url": ENDPOINT, "model": MODEL, "protocol": protocol,
            "reasoning_style": "compatible", "timeout_seconds": 300,
            "assistant_rate_limit_per_minute": 30,
        })
        check(f"{protocol}: protocol saved", settings["protocol"] == protocol)
        check(f"{protocol}: four compatible request options",
              settings["reasoning_efforts"] == ["off", "low", "high", "xhigh"])
        for effort in ("off", "low", "high", "xhigh"):
            result = call("/admin/ai-test", method="POST", body={"reasoning_effort": effort})
            RESULTS.append({"protocol": protocol, "effort": effort, "result": result})
            check(f"{protocol}/{effort}: actual inference succeeded", result["ok"])
            reasoning = result.get("reasoning")
            check(f"{protocol}/{effort}: reasoning field is text", isinstance(reasoning, str))
            if effort == "off":
                check(f"{protocol}/{effort}: thinking disabled", not reasoning.strip())
        # The educational endpoint must persist the answer separately from reasoning.
        draft = call(draft_path, fixture.teacher, "POST", {
            "kind": "lesson", "title": "Java 循环",
            "instructions": "请只生成两行简短教学目标，每行不超过20个字。",
            "source_ids": [fixture.item], "reasoning_effort": "low",
        })
        RESULTS.append({"protocol": protocol, "draft": draft})
        body = draft["body"]
        reasoning = draft["context"]["reasoning"]
        check(f"{protocol}: generated draft body", bool(body.strip()))
        check(f"{protocol}: actual reasoning returned", bool(reasoning.strip()))
        check(f"{protocol}: separate content",
              reasoning not in body and not re.search(r"</?think>", body, re.I))
        saved = call(draft_path + "/" + draft["id"], fixture.teacher)
        check(f"{protocol}: persisted reasoning and body",
              saved["body"] == body and saved["context"]["reasoning"] == reasoning)
        call(draft_path + "/" + draft["id"], fixture.student, expected=403)
        call(draft_path, fixture.teacher, "POST", {
            "kind": "lesson", "title": "Invalid", "reasoning_effort": "invalid",
        }, expected=400)
    verify_usage()
    print("REAL_REASONING_INTEGRATION_PASSED", flush=True)


if __name__ == "__main__":
    fixture.root = "http://127.0.0.1:18428"
    binary = str(pathlib.Path(sys.argv[1]).resolve())
    with tempfile.TemporaryDirectory() as storage, (OUT / "api.log").open("w") as log:
        env = dict(os.environ, STORAGE_PATH=storage, BIND_ADDRESS="127.0.0.1:18428",
                   PUBLIC_URL=fixture.ORIGIN, AI_TIMEOUT_SECONDS="300",
                   AI_REASONING_STYLE="compatible")
        proc = subprocess.Popen([binary], env=env, stdout=log, stderr=subprocess.STDOUT)
        try:
            for _ in range(120):
                if proc.poll() is not None:
                    raise RuntimeError("API terminated")
                try:
                    with urllib.request.urlopen(fixture.root + "/api/v1/health", timeout=1):
                        break
                except OSError:
                    time.sleep(1)
            else:
                raise TimeoutError("API startup")
            run()
        finally:
            (OUT / "results.json").write_text(json.dumps(RESULTS, ensure_ascii=False, indent=2))
            proc.terminate()
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()
