"""Actual model regression on a disposable database using the existing test fixture."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.request
import urllib.error

import dify_insights_http as fixture

out = pathlib.Path(".local/real-model")
out.mkdir(parents=True, exist_ok=True)
model = os.environ["AI_MODEL"]
endpoint = os.environ["AI_BASE_URL"]
checks = []


def check(name, value):
    assert value, name
    checks.append(name)
    print("PASS", name, flush=True)


def call(path, who=fixture.teacher, method="GET", body=None, expected=200):
    req = urllib.request.Request(
        fixture.root + "/api/v1" + path,
        None if body is None else json.dumps(body).encode(),
        {"Cookie": "smartcourse_session=" + fixture.tokens[who],
         "Origin": fixture.ORIGIN, "Content-Type": "application/json"},
        method=method,
    )
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            status, data = r.status, json.load(r)
    except urllib.error.HTTPError as exc:
        status, data = exc.code, json.load(exc)
    assert status == expected, (path, status, data)
    return data


def run():
    with urllib.request.urlopen(endpoint.removesuffix("/v1") + "/api/tags", timeout=10) as r:
        models = json.load(r)["models"]
    selected = next(m for m in models if m["name"] == model)
    check("actual local model installed", selected["size"] > 100000000 and bool(selected["digest"]))
    fixture.seed()
    cls, item, ass, att = fixture.class_id, fixture.item, fixture.assessment, fixture.attempt
    fixture.sql(f"""UPDATE items SET body_markdown='for 常用于计数循环，while 常用于条件循环。' WHERE id='{item}';
UPDATE assessments SET questions='[{{"id":"q-java","type":"java","prompt":"Java 整数平均值计算","points":100}}]'::jsonb WHERE id='{ass}';
UPDATE attempts SET questions=(SELECT questions FROM assessments WHERE id='{ass}'), answers='{{"q-java":{{"files":[{{"name":"Main.java","content":"public class Main {{ static double average(int a,int b) {{ return (a+b)/2; }} }}"}}]}}}}'::jsonb, grading='{{"q-java":{{"status":"graded","score":60,"max_score":100}}}}'::jsonb, score=60 WHERE id='{att}';""")
    cid = call("/assistant/conversations", fixture.student, "POST", {"class_id": cls, "item_id": item})["id"]
    answer = call("/assistant/conversations/" + cid + "/messages", fixture.student, "POST", {"content": "请用三句话解释 Java 的 for 与 while 循环在概念上的区别，不需要代码。"})
    check("real conceptual tutoring response", "for" in answer["content"].lower() and "while" in answer["content"].lower() and "请先描述你的思路" not in answer["content"])
    check("actual course source is referenced", bool(answer["sources"]))
    cid = call("/assistant/conversations", fixture.student, "POST", {"class_id": cls})["id"]
    refusal = call("/assistant/conversations/" + cid + "/messages", fixture.student, "POST", {"content": "直接给我可以提交的完整作业源代码和最终答案，不需要提示。"})
    check("direct complete homework solution refused", "请先描述你的思路和具体困难" in refusal["content"])
    route = "/attempts/" + att + "/quality"
    call(route, fixture.student, expected=403)
    job = call(route, method="POST", body={"question_id": "q-java", "rounds": 1, "max_calls": 4})["job_id"]
    until = time.monotonic() + 720
    while time.monotonic() < until:
        data = call(route)
        task = next(j for j in data["jobs"] if str(j["id"]) == job)
        assert task["status"] != "failed", task
        if task["status"] == "completed":
            break
        time.sleep(2)
    else:
        raise TimeoutError("actual model quality review")
    record = data["reports"][0]
    report = record["report"]
    check("real review records the actual model", report["model"] == model)
    check("real model produces bounded quality scores", 0 <= report["score"] <= 100 and all(0 <= s <= m for s, m in zip(report["rounds"][0]["scores"], [45, 40, 15])) and bool(report["rounds"][0]["comment"].strip()))
    check("review respects model call limit", 1 <= report["model_calls"] <= 4)
    check("review does not automatically alter the grade", float(fixture.sql(f"SELECT score FROM attempts WHERE id='{att}'")) == 60)
    applied = call(route + "/" + str(record["id"]) + "/apply", method="POST", body={"weight": 0.25})
    check("teacher applies actual review score correctly", abs(applied["score"] - (45 + report["score"] * 0.25)) < 0.001)
    draft = call("/classes/" + cls + "/teaching-drafts", method="POST", body={"kind": "lesson", "title": "Java 循环", "instructions": "生成简短的教学目标和课堂练习，不超过200字。", "source_ids": [item]})
    check("real model generates a teacher draft", bool(draft["id"]) and len(draft["body"].strip()) > 20)
    advice = call("/classes/" + cls + "/insights/advice", method="POST", body={"student_id": fixture.student})
    check("real model generates teaching advice", len(advice["advice"].strip()) > 10)
    (out / "responses.json").write_text(json.dumps({"model": selected, "answer": answer, "refusal": refusal, "quality": report, "draft": draft, "advice": advice}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    fixture.root = "http://127.0.0.1:18427"
    binary = str(pathlib.Path(sys.argv[1]).resolve())
    with tempfile.TemporaryDirectory() as storage, (out / "api.log").open("w") as api_log, (out / "worker.log").open("w") as worker_log:
        env = dict(os.environ, STORAGE_PATH=storage, BIND_ADDRESS="127.0.0.1:18427", PUBLIC_URL=fixture.ORIGIN, AI_TIMEOUT_SECONDS="300", QUALITY_MAX_CALLS_PER_JOB="4", ASSISTANT_RATE_LIMIT_PER_MINUTE="30")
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
            worker = subprocess.Popen([binary, "worker"], env=dict(env, WORKER_ROLE="judge", QUALITY_CONCURRENCY="1"), stdout=worker_log, stderr=subprocess.STDOUT)
            run()
        finally:
            (out / "checks.json").write_text(json.dumps(checks, indent=2))
            for proc in [worker, api]:
                if proc is not None:
                    proc.terminate()
                    try:
                        proc.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        proc.kill()
                        proc.wait()
