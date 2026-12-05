"""Exercise real model action selection against database-derived student metrics."""
import json
import os
import pathlib
import subprocess
import sys
import tempfile
import time
import urllib.request

import dify_insights_http as fixture

out = pathlib.Path(".local/real-insight-advice")
out.mkdir(parents=True, exist_ok=True)
checks = []
responses = {}


def check(name, condition):
    assert condition, name
    checks.append(name)
    print("PASS", name, flush=True)


def run():
    model = os.environ["AI_MODEL"]
    endpoint = os.environ["AI_BASE_URL"].removesuffix("/v1")
    with urllib.request.urlopen(endpoint + "/api/tags", timeout=10) as r:
        selected = next(m for m in json.load(r)["models"] if m["name"] == model)
    check("actual model weights installed", selected["size"] > 100_000_000 and bool(selected["digest"]))
    responses["model"] = selected
    fixture.seed()
    base = "/classes/" + fixture.class_id + "/insights"
    rules = fixture.call(base + "/rules")["rules"]
    rules.update(grace_days=0, min_topic_samples=1, inactivity_days=0,
                 min_activity_minutes=0, min_grade_pct=60, min_topic_pct=60,
                 min_completion_pct=60, missed_threshold=1)
    fixture.call(base + "/rules", fixture.teacher, "PATCH", rules)
    profiles = {p["id"]: p for p in fixture.call(base)["profiles"]}
    profile = profiles[fixture.student]
    check("fixture metrics are independently calculated", profile["completion_pct"] == 0
          and profile["grade_pct"] == 20 and profile["topics"][0]["rate"] == 20)
    route = base + "/advice"
    result = fixture.call(route, fixture.teacher, "POST", {"student_id": fixture.student})
    responses["initial"] = result
    check("actual Qwen model returns a valid complete action plan", result["source"] == "model")
    items = {i["kind"]: i for i in result["items"]}
    check("model plan covers exactly the actual weak indicators", set(items) == {"completion", "grade", "topic"})
    check("numeric facts and thresholds equal the current learning profile",
          items["completion"]["actual"] == profile["completion_pct"]
          and items["grade"]["actual"] == profile["grade_pct"]
          and items["topic"]["actual"] == profile["topics"][0]["rate"]
          and all(i["threshold"] == 60 for i in items.values()))
    check("weak topic name and sample counts are retained from the database",
          items["topic"]["topics"] == profile["topics"])
    check("every model-selected action has a server-defined measure and follow-up",
          all(i["choice"] in {"A", "B"} and i["suggestion"] and i["follow_up"] for i in items.values()))
    other = fixture.call(route, fixture.teacher, "POST", {"student_id": fixture.other})
    responses["ungraded"] = other
    check("actual model selects action for the missing assignment",
          other["source"] == "model" and {i["kind"] for i in other["items"]} == {"missed"})
    check("ungraded student has no fabricated grade or topic diagnosis",
          profiles[fixture.other]["grade_pct"] is None and any("暂无已评分成绩" in n for n in other["notes"]))
    fixture.call("/classes/" + fixture.class_id + "/items/" + fixture.item + "/learning",
                 fixture.student, "POST", {"event_id": fixture.uid(), "revision": 1,
                 "active_seconds": 0, "confirm": True})
    after = fixture.call(route, fixture.teacher, "POST", {"student_id": fixture.student})
    responses["after_completion"] = after
    check("recovered completion indicator is no longer recommended",
          after["source"] == "model" and {i["kind"] for i in after["items"]} == {"grade", "topic"})
    fixture.call(base + "/rules", fixture.teacher, "PATCH", {**rules, "grace_days": 90})
    observed = fixture.call(route, fixture.teacher, "POST", {"student_id": fixture.student})
    responses["grace_period"] = observed
    check("grace period suppresses all unsupported risk recommendations",
          observed["source"] == "observed" and observed["items"] == [] and any("宽限期" in n for n in observed["notes"]))
    fixture.call(route, fixture.student, "POST", {"student_id": fixture.other}, 403)
    fixture.call(route, fixture.outsider, "POST", {"student_id": fixture.student}, 403)
    check("student and other classroom teacher cannot access recommendations", True)


if __name__ == "__main__":
    fixture.root = "http://127.0.0.1:18429"
    binary = str(pathlib.Path(sys.argv[1]).resolve())
    # Real local CPU inference can exceed the timeout of the protocol fixture.
    original_urlopen = urllib.request.urlopen

    def long_urlopen(req, *args, **kwargs):
        if isinstance(req, urllib.request.Request) and req.full_url.startswith(fixture.root):
            kwargs["timeout"] = 600
        return original_urlopen(req, *args, **kwargs)

    urllib.request.urlopen = long_urlopen
    with tempfile.TemporaryDirectory() as storage, (out / "api.log").open("w") as log:
        env = dict(os.environ, STORAGE_PATH=storage, BIND_ADDRESS="127.0.0.1:18429",
                   PUBLIC_URL=fixture.ORIGIN, AI_TIMEOUT_SECONDS="300")
        api = subprocess.Popen([binary], env=env, stdout=log, stderr=subprocess.STDOUT)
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
            run()
            print(f"REAL_INSIGHT_ADVICE_PASSED {len(checks)} checks", flush=True)
        finally:
            (out / "result.json").write_text(json.dumps({"checks": checks, "responses": responses}, ensure_ascii=False, indent=2))
            api.terminate()
            try:
                api.wait(timeout=10)
            except subprocess.TimeoutExpired:
                api.kill()
                api.wait()
