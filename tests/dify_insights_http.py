"""Integration regression for class-scoped Dify and learning interventions."""
import json
import os
import pathlib
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DB = os.environ["DATABASE_URL"]
ORIGIN = "http://localhost:5173"
uid = lambda: str(uuid.uuid4())
teacher, student, other, outsider, class_id, second_class, collection, item, assessment, attempt, dataset = [uid() for _ in range(11)]
admin = uid()
tokens = {key: uid() for key in (teacher, student, other, outsider, admin)}
state = {"retrieval": 0, "chat": 0, "model_context": False}
retrieval_started = threading.Event()
retrieval_resume = threading.Event()


def sql(statement):
    return subprocess.run(["psql", DB, "-v", "ON_ERROR_STOP=1", "-A", "-t", "-q"], input=statement, text=True, check=True, capture_output=True).stdout.strip()


class Mock(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        assert self.path.startswith("/v1/datasets/" + dataset + "/documents?")
        assert self.headers["Authorization"] == "Bearer dataset-key"
        data = json.dumps({"data": [
            {"id": "doc-ready", "name": "Dify Ready", "indexing_status": "completed", "display_status": "available", "enabled": True},
            {"id": "doc-error", "name": "Dify Error", "indexing_status": "error", "display_status": "error", "enabled": True, "error": "Private upstream detail"}
        ], "total": 2, "has_more": False}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        status = 200
        if self.path == "/v1/chat/completions":
            messages = data["messages"]
            system = messages[0]["content"]
            all_text = json.dumps(messages, ensure_ascii=False)
            if "academic integrity classifier" in system:
                content = json.dumps({"allowed": "FORCE_DENY" not in all_text})
            elif "Review tutoring output" in system:
                review_input = json.loads(messages[1]["content"])
                content = json.dumps({"safe": "UNSAFE_DIFY" not in all_text, "reasoning_safe": "UNSAFE_REASONING_FIXTURE" not in review_input.get("reasoning", "")})
            elif "教学数据分析助手" in system:
                assert student not in all_text and "学生甲" not in all_text
                state["advice_requests"] = state.get("advice_requests", 0) + 1
                input_data = json.loads(messages[1]["content"])
                candidates = input_data["candidates"]
                assert all(set(c) == {"kind", "actual", "threshold", "severity", "choices"} for c in candidates)
                assert "循环" not in all_text
                if state.get("invalid_advice"):
                    content = json.dumps({"plan": [{"kind": "invented", "choice": "C"}], "summary": "FAKE_METRIC_999"})
                else:
                    content = json.dumps({"plan": [{"kind": c["kind"], "choice": "B"} for c in candidates]})
            else:
                state["model_context"] = "DIFY_MARKER" in all_text
                content = "可以通过例子理解概念。"
            payload = {"choices": [{"message": {"content": content}}]}
            if "教学数据分析助手" in system and data.get("reasoning_effort") == "high":
                payload["choices"][0]["message"]["reasoning_content"] = "ADVICE_REASONING_FIXTURE"
        elif self.path == "/v1/datasets/" + dataset + "/retrieve":
            assert self.headers["Authorization"] == "Bearer dataset-key"
            assert isinstance(data["query"], str) and len(data["query"]) <= 250
            state["retrieval"] += 1
            if data["query"] == "permission-change-regression":
                retrieval_started.set()
                assert retrieval_resume.wait(timeout=15)
            payload = {"records": [{"segment": {"id": "segment-1", "position": 2, "content": "DIFY_MARKER 循环的基本概念", "document": {"name": "Dify讲义"}}}]}
        elif self.path == "/v1/chat-messages":
            assert self.headers["Authorization"] == "Bearer app-key"
            assert data["response_mode"] == "blocking" and data["conversation_id"] == ""
            assert uuid.UUID(data["user"])
            assert data["inputs"].get("course") == "Java"
            assert set(data["inputs"]) <= {"course", "reasoning_effort"}
            state["dify_effort"] = data["inputs"].get("reasoning_effort")
            state["chat"] += 1
            payload = {"answer": "可以独立分析循环的终止条件。", "metadata": {"retriever_resources": [{"document_name": "应用讲义", "content": "循环条件"}]}}
            if state["dify_effort"] == "high":
                payload["reasoning_content"] = "UNSAFE_REASONING_FIXTURE" if "UNSAFE_REASONING_TEST" in data["query"] else "DIFY_REASONING_FIXTURE"
        else:
            status, payload = 404, {"error": "unexpected route"}
        encoded = json.dumps(payload, ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)


def call(path, who=teacher, method="GET", body=None, expected=200):
    headers = {"Cookie": "smartcourse_session=" + tokens[who], "Origin": ORIGIN}
    if body is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(root + "/api/v1" + path, None if body is None else json.dumps(body).encode(), headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=20) as response:
            status, result = response.status, json.load(response)
    except urllib.error.HTTPError as exc:
        status = exc.code
        result = json.loads(exc.read())
    assert status == expected, (method, path, expected, status, result)
    return result


def conversation(who=student):
    return call("/assistant/conversations", who, "POST", {"class_id": class_id})["id"]


def ask(cid, question, who=student):
    return call("/assistant/conversations/" + cid + "/messages", who, "POST", {"content": question})


def seed():
    sql(f"""
INSERT INTO users(id,username,display_name,platform_role) VALUES
 ('{teacher}','insight-teacher-{teacher}','教师','teacher'),
 ('{student}','insight-student-{student}','学生甲','student'),
 ('{other}','insight-other-{other}','学生乙','student'),
 ('{outsider}','insight-outsider-{outsider}','其他班教师','teacher'),
 ('{admin}','insight-admin-{admin}','管理员','admin');
INSERT INTO sessions(token,user_id,expires_at) VALUES
 {','.join("('%s','%s',now()+interval '1 day')" % (token,key) for key,token in tokens.items())};
INSERT INTO classes(id,owner_id,name) VALUES ('{class_id}','{teacher}','智慧学情专项'),('{second_class}','{outsider}','隔离班级');
INSERT INTO members(class_id,user_id,role,status,joined_at) VALUES
 ('{class_id}','{teacher}','teacher','active',now()-interval '40 days'),
 ('{class_id}','{student}','student','active',now()-interval '40 days'),
 ('{class_id}','{other}','student','active',now()-interval '40 days'),
 ('{second_class}','{outsider}','teacher','active',now()-interval '40 days');
INSERT INTO collections(id,owner_id,kind,name,published,created_at)
 VALUES('{collection}','{teacher}','course','测试课程',true,now()-interval '40 days');
INSERT INTO class_collections(class_id,collection_id,linked_at) VALUES('{class_id}','{collection}',now()-interval '40 days');
INSERT INTO items(id,collection_id,title,kind,body_markdown,reading_seconds,created_at)
 VALUES('{item}','{collection}','循环','content','课程正文',0,now()-interval '40 days');
INSERT INTO assessments(id,class_id,title,mode,published,config,questions)
 VALUES('{assessment}','{class_id}','过期实验','lab',true,
 jsonb_build_object('closes_at',now()-interval '1 day','release_scores',false),
 '[{{"id":"q1","type":"fill","points":10,"topics":["循环"],"prompt":"题目"}}]');
INSERT INTO attempts(id,assessment_id,user_id,status,questions,grading,score,deadline,started_at,submitted_at,session_token)
 SELECT '{attempt}',id,'{student}','graded',questions,'{{"q1":{{"status":"graded","score":2,"max_score":10}}}}',2,now()-interval '2 days',now()-interval '3 days',now()-interval '2 days','fixture' FROM assessments WHERE id='{assessment}';
INSERT INTO progress(class_id,user_id,item_id,revision,completed,active_seconds)
 VALUES('{class_id}','{other}','{item}',1,true,600);
INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload)
 VALUES('{uid()}','{class_id}','{other}','{item}',1,'{{"active_seconds":10,"completed":true}}');
""")


def cleanup():
    ids = ",".join("'" + x + "'" for x in (teacher, student, other, outsider, admin))
    sql(f"""
DELETE FROM ai_messages WHERE conversation_id IN (SELECT id FROM ai_conversations WHERE class_id='{class_id}');
DELETE FROM ai_conversations WHERE class_id='{class_id}';
DELETE FROM attempts WHERE assessment_id='{assessment}';
DELETE FROM assessments WHERE id='{assessment}';
DELETE FROM learning_events WHERE class_id='{class_id}';
DELETE FROM progress WHERE class_id='{class_id}';
DELETE FROM audit_log WHERE class_id IN ('{class_id}','{second_class}');
DELETE FROM class_collections WHERE class_id='{class_id}';
DELETE FROM items WHERE id='{item}';
DELETE FROM collections WHERE id='{collection}';
DELETE FROM members WHERE class_id IN ('{class_id}','{second_class}');
DELETE FROM classes WHERE id IN ('{class_id}','{second_class}');
DELETE FROM sessions WHERE user_id IN ({ids});
DELETE FROM users WHERE id IN ({ids});
""")


def verify_concurrent_dify_update(path, cfg):
    # Hold the same class lock used by an earlier configuration update while
    # a second request changes inputs without supplying an API key.
    locker = subprocess.Popen(
        ["psql", DB, "-X", "-Atq", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
    )
    try:
        locker.stdin.write(
            f"BEGIN; SELECT id FROM classes WHERE id='{class_id}' FOR UPDATE; "
            f"UPDATE class_dify_settings SET api_key='rotated-key' WHERE class_id='{class_id}'; "
            "SELECT 'locked:'||pg_backend_pid();\n"
        )
        locker.stdin.flush()
        assert locker.stdout.readline().strip() == class_id
        ready = locker.stdout.readline().strip()
        assert ready.startswith("locked:")
        pid = int(ready.split(":")[1])
        second = {key: value for key, value in cfg.items() if key != "api_key"}
        second["inputs"] = {"course": "concurrent"}
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(call, path, teacher, "PATCH", second)
            try:
                for _ in range(80):
                    if int(sql(f"SELECT count(*) FROM pg_stat_activity WHERE {pid}=ANY(pg_blocking_pids(pid))")):
                        break
                    time.sleep(0.1)
                else:
                    raise AssertionError("concurrent configuration update did not wait for its predecessor")
            finally:
                locker.stdin.write("COMMIT;\n")
                locker.stdin.flush()
            result = future.result(timeout=20)
            assert result["inputs"] == second["inputs"] and result["api_key_configured"]
        assert sql(f"SELECT api_key FROM class_dify_settings WHERE class_id='{class_id}'") == "rotated-key"
        print("Concurrent Dify update preserves the current API key")
    finally:
        if locker.stdin:
            locker.stdin.close()
        try:
            locker.wait(timeout=5)
        except subprocess.TimeoutExpired:
            locker.kill()
            locker.wait()
        locker.stdout.close()
    call(path, teacher, "PATCH", cfg)


def run():
    base = "/classes/" + class_id
    dify = base + "/dify"
    insight = base + "/insights"
    call(dify, student, expected=403)
    call(dify, outsider, expected=403)
    cfg = {"enabled": True, "base_url": mock_url + "/v1", "mode": "dataset", "dataset_id": dataset, "api_key": "dataset-key", "inputs": {}}
    call(dify, teacher, "PATCH", {**cfg, "base_url": "http://unapproved.invalid/v1"}, 400)
    saved = call(dify, teacher, "PATCH", cfg)
    assert saved["api_key_configured"] and "dataset-key" not in json.dumps(saved)
    verify_concurrent_dify_update(dify, cfg)
    call("/admin/knowledge/dify", teacher, expected=403)
    inventory = call("/admin/knowledge/dify?search=" + dataset, admin)
    assert len(inventory["items"]) == 1 and inventory["items"][0]["class_id"] == class_id
    remote = call("/admin/knowledge/dify/" + class_id, admin)
    assert remote["total"] == 2 and remote["items"][1]["indexing_status"] == "error"
    assert "Private upstream detail" not in json.dumps(remote) and "dataset-key" not in json.dumps(remote)
    print("Dify document inventory and failed index diagnostics passed")
    result = call(dify + "/test", teacher, "POST", {"query": "循环"})
    assert result["count"] == 1
    faq = base + "/faq"
    knowledge = base + "/knowledge"
    call(faq, outsider, expected=403)
    call(faq, student, "POST", {"question": "非法", "answer": "非法", "published": True}, 403)
    created = call(faq, teacher, "POST", {"question": "FAQ_UNIQUE_913 循环如何终止？", "answer": "FAQ_REFERENCE_913 检查条件是否趋向假。", "keywords": "循环 终止", "published": False})["id"]
    assert call(faq, student)["items"] == []
    assert call(faq, teacher)["total"] == 1
    call(faq + "/" + created, other, "PATCH", {"question": "无权修改", "answer": "无权修改", "published": True}, 403)
    call(faq + "/" + created, teacher, "PATCH", {"question": "FAQ_UNIQUE_913 循环如何终止？", "answer": "FAQ_REFERENCE_913 检查条件是否趋向假。", "keywords": "循环 终止", "published": True})
    assert call(faq, student)["published_count"] == 1
    assert call(faq + "?q=FAQ_REFERENCE_913", student)["items"][0]["id"] == created
    imported = call(faq + "/import", teacher, "POST", {"items": [{"question": f"草稿问答{i}", "answer": "待审核", "published": True} for i in range(19)]})
    assert imported["count"] == 19 and call(faq, teacher)["total"] == 20 and call(faq, student)["total"] == 1
    call(faq + "/import", teacher, "POST", {"items": [{"question": "不能部分写入", "answer": "有效"}, {"question": "", "answer": "无效"}]}, 400)
    assert call(faq, teacher)["total"] == 20
    local = call(knowledge + "/search", student, "POST", {"query": "FAQ_UNIQUE_913"})
    assert local["dify_status"] == "ok"
    assert any(s["faq_id"] == created and "FAQ_REFERENCE_913" in s["excerpt"] for s in local["items"] if s.get("faq_id"))
    assert any(s["title"] == "Dify讲义" for s in local["items"])
    call(knowledge + "/search", outsider, "POST", {"query": "循环"}, 403)
    for expected in (401, 403):
        retrieval_started.clear()
        retrieval_resume.clear()
        with ThreadPoolExecutor(max_workers=1) as pool:
            future = pool.submit(
                call, knowledge + "/search", student, "POST",
                {"query": "permission-change-regression"}, expected,
            )
            try:
                assert retrieval_started.wait(timeout=10)
                if expected == 401:
                    sql(f"UPDATE sessions SET expires_at=now()-interval '1 second' WHERE token='{tokens[student]}'")
                else:
                    call(base + "/features", teacher, "PATCH", {"knowledge": False})
            finally:
                retrieval_resume.set()
            try:
                future.result(timeout=20)
            finally:
                if expected == 401:
                    sql(f"UPDATE sessions SET expires_at=now()+interval '1 day' WHERE token='{tokens[student]}'")
                else:
                    call(base + "/features", teacher, "PATCH", {"knowledge": True})
    print("Knowledge search rechecks session and feature permissions before returning retrieval results")
    assert any(s["id"] == item and s["included"] for s in call(knowledge, student)["items"])
    call(knowledge + "/items/" + item, student, "PATCH", {"included": False}, 403)
    call(knowledge + "/items/" + item, teacher, "PATCH", {"included": False})
    assert not any(s["id"] == item for s in call(knowledge, student)["items"])
    assert not any(s.get("item_id") == item for s in call(knowledge + "/search", student, "POST", {"query": "课程正文"})["items"])
    call(knowledge + "/items/" + item, teacher, "PATCH", {"included": True})
    assert any(s.get("item_id") == item for s in call(knowledge + "/search", student, "POST", {"query": "课程正文"})["items"])
    cid = conversation()
    reply = ask(cid, "解释循环")
    assert state["model_context"] and any(s["title"] == "Dify讲义" for s in reply["sources"]), reply
    faq_reply = ask(cid, "解释 FAQ_UNIQUE_913")
    assert any(s.get("faq_id") == created for s in faq_reply["sources"]), faq_reply
    history_path = "/assistant/conversations"
    listing = history_path + "?class_id=" + class_id
    assert any(c["id"] == cid for c in call(listing, student)["items"])
    assert not any(c["id"] == cid for c in call(listing, other)["items"])
    call(listing, outsider, expected=403)
    detail = history_path + "/" + cid
    call(detail, other, expected=404)
    call(detail, other, "PATCH", {"title": "越权"}, 404)
    call(detail, other, "DELETE", expected=404)
    call(detail, student, "PATCH", {"title": "循环复习记录"})
    assert call(detail, student)["title"] == "循环复习记录"
    assert call(listing + "&q=FAQ_UNIQUE_913", student)["items"][0]["id"] == cid
    paged = conversation()
    sql(f"""INSERT INTO ai_messages(id,conversation_id,role,content,reasoning,created_at)
        SELECT gen_random_uuid(),'{paged}',CASE WHEN n%2=0 THEN 'assistant' ELSE 'user' END,'message-'||n,CASE WHEN n%2=0 THEN 'reasoning-'||n ELSE '' END,now()-interval '1 day'+n*interval '1 second' FROM generate_series(1,54) n""")
    first = call(history_path + "/" + paged, student)
    older = call(history_path + "/" + paged + "?offset=50", student)
    assert len(first["messages"]) == 50 and first["has_more"]
    assert len(older["messages"]) == 4 and not older["has_more"]
    assert older["messages"][0]["content"] == "message-1" and first["messages"][-1]["content"] == "message-54"
    call(history_path + "/" + paged, student, "DELETE")
    call(history_path + "/" + paged, student, expected=404)
    assert not any(c["id"] == paged for c in call(listing, student)["items"])
    assert sql(f"SELECT count(*) FROM ai_messages WHERE conversation_id='{paged}'").strip() == "54"
    assert any(c["id"] == paged for c in call("/recycle-bin?kind=conversation", student)["items"])
    call("/recycle-bin/conversation/" + paged + "/restore", student, "POST", {})
    recovered = call(history_path + "/" + paged, student)
    assert len(recovered["messages"]) == 50 and recovered["has_more"]
    assert recovered["messages"][-1]["content"] == "message-54"
    assert recovered["messages"][-1]["reasoning"] == "reasoning-54"
    call(history_path + "/" + paged, student, "DELETE")
    sql(f"UPDATE ai_messages SET content='' WHERE conversation_id='{paged}' AND reasoning='reasoning-54'; UPDATE ai_conversations SET deleted_at=now()-interval '91 days' WHERE id='{paged}'; SELECT maintain_asset_retention(24,90)")
    assert sql(f"SELECT count(*) FROM ai_messages WHERE conversation_id='{paged}' AND (content<>'' OR reasoning<>'' OR sources<>'[]'::jsonb OR context<>'{{}}'::jsonb)").strip() == "0"
    assert sql(f"SELECT count(*) FROM ai_messages WHERE conversation_id='{paged}' AND role='user'").strip() == "27"
    assert not any(c["id"] == paged for c in call("/recycle-bin?kind=conversation", student)["items"])
    previous = state["retrieval"]
    ask(cid, "FORCE_DENY")
    assert state["retrieval"] == previous
    cfg.update(mode="chat", api_key="app-key", inputs={"course": "Java"})
    saved = call(dify, teacher, "PATCH", cfg)
    assert saved["mode"] == "chat" and "app-key" not in json.dumps(saved)
    assert call(dify + "/test", teacher, "POST", {"query": "循环"})["ok"]
    cid = conversation()
    reply = ask(cid, "请解释另一个循环概念")
    assert state["chat"] == 2 and "终止条件" in reply["content"]
    assert any(s["title"] == "应用讲义" for s in reply["sources"])
    message_path = history_path + "/" + cid + "/messages"
    call(message_path, student, "POST", {"content": "请解释概念", "reasoning_effort": "high"}, 400)
    assert state["chat"] == 2
    cfg["inputs"] = {"course": "Java", "reasoning_effort": "off"}
    call(dify, teacher, "PATCH", cfg)
    tested = call(dify + "/test", teacher, "POST", {"query": "循环", "reasoning_effort": "high"})
    assert tested["reasoning"] == "DIFY_REASONING_FIXTURE" and state["dify_effort"] == "high"
    reply = call(message_path, student, "POST", {"content": "请解释概念", "reasoning_effort": "high"})
    assert reply["reasoning"] == "DIFY_REASONING_FIXTURE" and "DIFY_REASONING_FIXTURE" not in reply["content"]
    assert call(history_path + "/" + cid, student)["messages"][-1]["reasoning"] == "DIFY_REASONING_FIXTURE"
    reply = call(message_path, student, "POST", {"content": "UNSAFE_REASONING_TEST", "reasoning_effort": "high"})
    assert reply["reasoning"] == "" and "终止条件" in reply["content"]
    call(dify, teacher, "PATCH", {**cfg, "enabled": False, "clear_api_key": True, "api_key": ""})
    call(insight, outsider, expected=403)
    all_data = call(insight)
    assert len(all_data["profiles"]) == 2
    assert len(all_data["courses"]) == 1 and all_data["courses"][0]["completion_pct"] == 50
    assert all_data["teachers"][0]["id"] == teacher
    p = next(p for p in all_data["profiles"] if p["id"] == student)
    assert p["grade_pct"] == 20 and p["topics"][0]["rate"] == 20 and p["completion_pct"] == 0, p
    own = call(insight, student)
    assert own["courses"] == [] and own["teachers"] == []
    assert len(own["profiles"]) == 1 and own["profiles"][0]["grade_pct"] is None and own["profiles"][0]["topics"] == []
    call(insight + "/rules", student, expected=403)
    rules = call(insight + "/rules")["rules"]
    rules.update(enabled=True, grace_days=0, min_topic_samples=1, inactivity_days=0, min_activity_minutes=0)
    call(insight + "/rules", teacher, "PATCH", {**rules, "min_grade_pct": 101}, 400)
    call(insight + "/rules", teacher, "PATCH", rules)
    for _ in range(60):
        if call(insight)["last_scan_at"]:
            break
        time.sleep(0.2)
    else:
        raise AssertionError("automatic alert scan did not run")
    assert call(insight + "/scan", teacher, "POST", {})["created"] == 0
    data = call(insight)
    p_alerts = [a for a in data["alerts"] if a["student_id"] == student]
    assert {"completion", "grade", "topic"} <= {a["kind"] for a in p_alerts}, p_alerts
    assert any(a["student_id"] == other and a["kind"] == "missed" for a in data["alerts"])
    assert data["trends"]
    advice_path = insight + "/advice"
    call(advice_path, student, "POST", {"student_id": student}, 403)
    call(advice_path, outsider, "POST", {"student_id": student}, 403)
    call(advice_path, teacher, "POST", {"student_id": outsider}, 404)
    advice = call(advice_path, teacher, "POST", {"student_id": student, "reasoning_effort": "high"})
    assert advice["source"] == "model", advice
    assert advice["reasoning"] == "ADVICE_REASONING_FIXTURE"
    assert "ADVICE_REASONING_FIXTURE" not in json.dumps(advice["items"])
    items = {item["kind"]: item for item in advice["items"]}
    assert set(items) == {"completion", "grade", "topic"}, advice
    assert items["completion"]["actual"] == 0 and items["grade"]["actual"] == 20
    assert items["topic"]["topics"][0]["topic"] == "循环" and items["topic"]["actual"] == 20
    assert all(item["choice"] == "B" and item["threshold"] == 60 and item["follow_up"] for item in items.values())
    state["invalid_advice"] = True
    fallback = call(advice_path, teacher, "POST", {"student_id": student})
    assert fallback["source"] == "rules" and len(fallback["items"]) == 3
    assert "FAKE_METRIC_999" not in json.dumps(fallback) and all(i["choice"] == "A" for i in fallback["items"])
    state["invalid_advice"] = False
    other_advice = call(advice_path, teacher, "POST", {"student_id": other})
    assert {i["kind"] for i in other_advice["items"]} == {"missed"} and any("暂无已评分成绩" in n for n in other_advice["notes"])
    alert = next(a for a in p_alerts if a["kind"] == "completion")["id"]
    path = insight + "/alerts/" + alert
    call(path, student, expected=404)
    call(path, other, expected=404)
    call("/classes/" + second_class + "/insights/alerts/" + alert, outsider, expected=404)
    call(path, student, "PATCH", {"action": "record", "note": "forbidden"}, 403)
    detail = call(path, teacher, "PATCH", {"action": "start", "note": "PRIVATE_TEACHER_NOTE", "student_message": "请完成循环课程。"})
    assert detail["alert"]["status"] == "in_progress" and detail["alert"]["responded_at"] and len(detail["events"]) == 2
    assert call(insight)["teachers"][0]["supported_students"] == 1
    own = call(insight, student)
    assert own["alerts"][0]["message"] == "请完成循环课程。"
    own_history = call(path, student)
    assert "PRIVATE_TEACHER_NOTE" not in json.dumps(own_history)
    assert len(own_history["events"]) == 1 and own_history["events"][0]["student_message"] == "请完成循环课程。"
    assert set(own_history["events"][0]) == {"id", "student_message", "created_at"}, "student history must remain message-only"
    call(path + "/ack", other, "POST", {}, 403)
    call(path + "/ack", student, "POST", {})
    call(path + "/ack", student, "POST", {})
    detail = call(path)
    assert len([e for e in detail["events"] if e["action"] == "acknowledge"]) == 1
    call(base + "/items/" + item + "/learning", student, "POST", {"event_id": uid(), "revision": 1, "active_seconds": 0, "confirm": True})
    call(insight + "/scan", teacher, "POST", {})
    detail = call(path)
    assert detail["alert"]["cleared_at"] and detail["alert"]["latest_profile"]["completion_pct"] == 100
    detail = call(path, teacher, "PATCH", {"action": "resolve", "note": "已完成课程，复查通过。"})
    assert detail["alert"]["status"] == "resolved"
    call(path, teacher, "PATCH", {"action": "record", "note": "closed"}, 400)
    after = call(advice_path, teacher, "POST", {"student_id": student})
    assert {i["kind"] for i in after["items"]} == {"grade", "topic"}, after
    before = state["advice_requests"]
    call(insight + "/rules", teacher, "PATCH", {**rules, "grace_days": 90})
    observed = call(advice_path, teacher, "POST", {"student_id": student})
    assert observed["source"] == "observed" and not observed["items"]
    assert any("宽限期" in n for n in observed["notes"]) and state["advice_requests"] == before
    print("Grounded teaching advice: exact metrics, authorization, invalid output, missing grades, recovery and grace period passed")
    print("Dify retrieval/chat, permissions, profile aggregation, alert deduplication, intervention, student acknowledgment and recovery passed")
    test_large_scan(rules)


def test_large_scan(rules):
    scale_class, scale_collection, scale_item = uid(), uid(), uid()
    prefix = "insight-scale-" + scale_class + "-"
    settings = json.dumps({**rules, "enabled": True, "grace_days": 0,
                           "inactivity_days": 7, "min_completion_pct": 60,
                           "min_activity_minutes": 0, "min_grade_pct": 0,
                           "missed_threshold": 0, "min_topic_pct": 0})
    path = "/classes/" + scale_class + "/insights/scan"
    try:
        sql(f"""
        BEGIN;
        INSERT INTO classes(id,owner_id,name) VALUES('{scale_class}','{teacher}','Scale insights');
        INSERT INTO members(class_id,user_id,role,status) VALUES('{scale_class}','{teacher}','teacher','active');
        INSERT INTO users(id,username,display_name)
        SELECT gen_random_uuid(),'{prefix}'||n,'Scale student '||n FROM generate_series(1,1000) n;
        INSERT INTO members(class_id,user_id,role,status,joined_at)
        SELECT '{scale_class}',id,'student','active',now()-interval '40 days' FROM users WHERE username LIKE '{prefix}%';
        INSERT INTO collections(id,owner_id,kind,name,published,created_at)
        VALUES('{scale_collection}','{teacher}','course','Scale course',true,now()-interval '40 days');
        INSERT INTO items(id,collection_id,title,kind,created_at)
        VALUES('{scale_item}','{scale_collection}','Scale lesson','content',now()-interval '40 days');
        INSERT INTO class_collections(class_id,collection_id,linked_at)
        VALUES('{scale_class}','{scale_collection}',now()-interval '40 days');
        INSERT INTO class_insight_settings(class_id,enabled,rules,last_scan_at)
        VALUES('{scale_class}',true,'{settings}'::jsonb,now());
        COMMIT;
        """)
        started = time.perf_counter()
        first = call(path, teacher, "POST", {})
        first_ms = (time.perf_counter() - started) * 1000
        assert first["created"] == 2000, first
        assert sql(f"SELECT count(*) FROM learning_profile_snapshots WHERE class_id='{scale_class}'") == "1000"
        assert sql(f"SELECT count(*) FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id WHERE a.class_id='{scale_class}' AND i.action='opened'") == "2000"
        started = time.perf_counter()
        assert call(path, teacher, "POST", {})["created"] == 0
        repeat_ms = (time.perf_counter() - started) * 1000
        assert sql(f"SELECT count(*) FROM learning_alerts WHERE class_id='{scale_class}'") == "2000"
        assert sql(f"SELECT count(*) FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id WHERE a.class_id='{scale_class}'") == "2000"
        sql(f"""
        INSERT INTO progress(class_id,user_id,item_id,revision,completed,active_seconds)
        SELECT '{scale_class}',user_id,'{scale_item}',1,true,60 FROM members WHERE class_id='{scale_class}' AND role='student';
        INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload)
        SELECT gen_random_uuid(),'{scale_class}',user_id,'{scale_item}',1,'{{"active_seconds":60}}'::jsonb
        FROM members WHERE class_id='{scale_class}' AND role='student';
        """)
        started = time.perf_counter()
        assert call(path, teacher, "POST", {})["created"] == 0
        recover_ms = (time.perf_counter() - started) * 1000
        assert sql(f"SELECT count(*) FROM learning_alerts WHERE class_id='{scale_class}' AND cleared_at IS NOT NULL") == "2000"
        assert sql(f"SELECT count(*) FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id WHERE a.class_id='{scale_class}' AND i.action='recovered'") == "2000"
        assert call(path, teacher, "POST", {})["created"] == 0
        assert sql(f"SELECT count(*) FROM learning_interventions i JOIN learning_alerts a ON a.id=i.alert_id WHERE a.class_id='{scale_class}'") == "4000"
        print(f"Learning alert scale: students=1000 alerts=2000 first_ms={first_ms:.2f} repeat_ms={repeat_ms:.2f} recover_ms={recover_ms:.2f}")
        assert max(first_ms, repeat_ms, recover_ms) < 5000
    finally:
        sql(f"""
        BEGIN;
        DELETE FROM learning_events WHERE class_id='{scale_class}';
        DELETE FROM progress WHERE class_id='{scale_class}';
        DELETE FROM class_collections WHERE class_id='{scale_class}';
        DELETE FROM items WHERE collection_id='{scale_collection}';
        DELETE FROM collections WHERE id='{scale_collection}';
        DELETE FROM members WHERE class_id='{scale_class}';
        DELETE FROM classes WHERE id='{scale_class}';
        DELETE FROM users WHERE username LIKE '{prefix}%';
        COMMIT;
        """)


if __name__ == "__main__":
    mock = ThreadingHTTPServer(("127.0.0.1", 0), Mock)
    threading.Thread(target=mock.serve_forever, daemon=True).start()
    mock_url = "http://127.0.0.1:" + str(mock.server_port)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    root = "http://127.0.0.1:" + str(port)
    env = os.environ.copy()
    env.update(BIND_ADDRESS="127.0.0.1:" + str(port), PUBLIC_URL=ORIGIN, AI_BASE_URL=mock_url + "/v1", AI_MODEL="mock", AI_API_KEY="test-model-key", DIFY_ALLOWED_BASE_URLS=mock_url + "/v1", ASSISTANT_RATE_LIMIT_PER_MINUTE="30", INSIGHTS_POLL_SECONDS="1", RUST_LOG="smartcourse=debug")
    binary = pathlib.Path(sys.argv[1] if len(sys.argv) > 1 else "target/debug/smartcourse").resolve()
    with tempfile.TemporaryDirectory() as storage, tempfile.TemporaryFile(mode="w+") as log:
        env["STORAGE_PATH"] = storage
        process = subprocess.Popen([str(binary)], env=env, stdout=log, stderr=subprocess.STDOUT)
        seeded = False
        previous_ai = None
        settings_isolated = False
        try:
            for _ in range(100):
                if process.poll() is not None:
                    raise RuntimeError("API terminated")
                try:
                    with urllib.request.urlopen(root + "/api/v1/health", timeout=1):
                        break
                except OSError:
                    time.sleep(0.2)
            else:
                raise RuntimeError("API not ready")
            previous_ai = sql("SELECT row_to_json(s)::text FROM system_settings s WHERE key='ai'")
            sql("DELETE FROM system_settings WHERE key='ai'")
            settings_isolated = True
            seeded = True
            seed()
            run()
        except BaseException:
            log.seek(0)
            print(log.read()[-18000:], file=sys.stderr)
            raise
        finally:
            process.terminate()
            try:
                process.wait(timeout=10)
            except subprocess.TimeoutExpired:
                process.kill()
                process.wait()
            mock.shutdown()
            try:
                if seeded:
                    cleanup()
            finally:
                if settings_isolated:
                    sql("DELETE FROM system_settings WHERE key='ai'")
                    if previous_ai:
                        literal = "'" + previous_ai.replace("'", "''") + "'"
                        sql("INSERT INTO system_settings SELECT * FROM jsonb_populate_record(NULL::system_settings," + literal + "::jsonb)")
