"""Exercise the recycle bin API and actual local-file deletion on a migrated database."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request
import uuid
import zipfile

ROOT = sys.argv[1].rstrip("/") + "/api/v1"
STORAGE = pathlib.Path(sys.argv[2]).resolve()
BINARY = pathlib.Path(sys.argv[3]).resolve()
ORIGIN = "http://localhost:5173"
DB = os.environ["DATABASE_URL"]
users = {role: str(uuid.uuid4()) for role in ("teacher", "student", "outsider", "admin")}
tokens = {role: uuid.uuid4().hex for role in users}
ids = {kind: str(uuid.uuid4()) for kind in ("class", "collection", "item", "comment", "assessment", "question", "faq", "draft", "conversation", "message", "shared_item", "ordinary_exam", "ordinary_attempt", "media_job", "queue_high", "queue_low", "source_item", "source_collection")}
files = []
pending_write_files = []
worker = None
checks = 0


def sql(statement):
    return subprocess.check_output(["psql", DB, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", statement], text=True).strip()


def check(condition, label):
    global checks
    assert condition, label
    checks += 1
    print("PASS", label, flush=True)


def call(path, who="teacher", method="GET", body=None, expected=200, raw=None, content_type=None):
    headers = {"Cookie": "smartcourse_session=" + tokens[who], "Origin": ORIGIN}
    if body is not None:
        raw = json.dumps(body).encode()
        content_type = "application/json"
    if content_type:
        headers["Content-Type"] = content_type
    req = urllib.request.Request(ROOT + path, data=raw, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=20)
    except urllib.error.HTTPError as error:
        response = error
    with response:
        data = response.read()
        check(response.status == expected, f"{method} {path}: {response.status}, expected {expected}, {data[:200]}")
        return json.loads(data) if data and response.headers.get("Content-Type", "").startswith("application/json") else data


def upload(name, content=None):
    content = content if content is not None else name
    boundary = "retention-" + uuid.uuid4().hex
    raw = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
           f"Content-Type: text/plain\r\n\r\n{content}\r\n"
           f"--{boundary}--\r\n").encode()
    asset = call("/assets", method="POST", raw=raw, content_type="multipart/form-data; boundary=" + boundary)
    path = sql(f"SELECT path FROM assets WHERE id='{asset['id']}'")
    file = STORAGE / path
    files.append((asset["id"], file))
    check(file.is_file(), "uploaded file exists in actual local storage")
    check(sql(f"SELECT count(*) FROM storage_deletions WHERE path='{path}'") == "0",
          "successful upload clears its pending deletion")
    return asset["id"]


def verify_failed_upload():
    name = "failed-publication-" + uuid.uuid4().hex + ".txt"
    marker = "uncommitted-content-" + uuid.uuid4().hex
    boundary = "retention-" + uuid.uuid4().hex
    raw = (f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
           f"Content-Type: text/plain\r\n\r\n{marker}\r\n--{boundary}--\r\n").encode()
    before = set(sql("SELECT path FROM storage_deletions").splitlines())
    sql(f"""
        CREATE FUNCTION reject_test_asset_publication() RETURNS trigger LANGUAGE plpgsql AS $fixture$
        BEGIN
            IF NEW.name='{name}' THEN RAISE EXCEPTION 'test publication failure'; END IF;
            RETURN NEW;
        END; $fixture$;
        CREATE TRIGGER reject_test_asset_publication BEFORE INSERT ON assets
            FOR EACH ROW EXECUTE FUNCTION reject_test_asset_publication();
    """)
    try:
        call("/assets", method="POST", raw=raw, content_type="multipart/form-data; boundary=" + boundary,
             expected=500)
    finally:
        sql("DROP TRIGGER reject_test_asset_publication ON assets; DROP FUNCTION reject_test_asset_publication();")
    check(sql(f"SELECT count(*) FROM assets WHERE name='{name}'") == "0", "failed publication leaves no asset")
    new_paths = set(sql("SELECT path FROM storage_deletions").splitlines()) - before
    candidates = [path for path in new_paths if (STORAGE / path).is_file()
                  and (STORAGE / path).read_bytes() == marker.encode()]
    check(len(candidates) == 1, "uncommitted uploaded object is recorded in the durable deletion queue")
    path = candidates[0]
    pending_write_files.append(STORAGE / path)
    sql(f"UPDATE storage_deletions SET created_at=now()-interval '1 second' WHERE path='{path}'")
    return path


def listed(who, kind):
    return {entry["id"]: entry for entry in call("/recycle-bin?kind=" + kind, who=who)["items"]}


def restore(kind, who="teacher", expected=200):
    return call(f"/recycle-bin/{kind}/{ids[kind]}/restore", who=who, method="POST", body={}, expected=expected)


def main():
    global worker
    for role, user in users.items():
        platform = "teacher" if role == "outsider" else role
        sql(f"INSERT INTO users(id,username,display_name,platform_role) VALUES('{user}','recycle-{user}','Recycle {role}','{platform}');"
            f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{tokens[role]}','{user}',now()+interval '1 hour');")
    sql(f"""
        INSERT INTO classes(id,owner_id,name) VALUES('{ids['class']}','{users['teacher']}','Recycle integration');
        INSERT INTO members(class_id,user_id,role) VALUES
            ('{ids['class']}','{users['teacher']}','teacher'),('{ids['class']}','{users['student']}','student');
        INSERT INTO collections(id,owner_id,kind,name,published) VALUES
            ('{ids['collection']}','{users['teacher']}','resource','Recycle resources',true);
        INSERT INTO class_collections(class_id,collection_id) VALUES('{ids['class']}','{ids['collection']}');
        INSERT INTO comments(id,class_id,author_id,body,target_kind) VALUES
            ('{ids['comment']}','{ids['class']}','{users['student']}','Recycle discussion','class');
        INSERT INTO assessments(id,class_id,title,mode) VALUES('{ids['assessment']}','{ids['class']}','Recycle assessment','homework');
        INSERT INTO question_bank(id,class_id,spec) VALUES('{ids['question']}','{ids['class']}','{{"prompt":"Recycle question"}}');
        INSERT INTO class_faq(id,class_id,question,answer,published) VALUES
            ('{ids['faq']}','{ids['class']}','Recycle FAQ','Answer',true);
        INSERT INTO teaching_drafts(id,class_id,author_id,kind,title,body) VALUES
            ('{ids['draft']}','{ids['class']}','{users['teacher']}','lesson','Recycle draft','Draft body');
        INSERT INTO ai_conversations(id,user_id,class_id,title) VALUES
            ('{ids['conversation']}','{users['student']}','{ids['class']}','Recycle conversation');
        INSERT INTO ai_messages(id,conversation_id,role,content,response_status) VALUES
            ('{ids['message']}','{ids['conversation']}','user','Original private message','answered');
    """)
    unique = upload("recycle-unique.txt")
    shared = upload("recycle-shared.txt")
    failed_path = verify_failed_upload()
    sql(f"""
        INSERT INTO items(id,collection_id,title,kind,asset_id,body_markdown) VALUES
            ('{ids['item']}','{ids['collection']}','Recycle item','file','{unique}','[Shared](/api/v1/assets/{shared})'),
            ('{ids['shared_item']}','{ids['collection']}','Shared item','file','{shared}','');
        INSERT INTO item_revisions(item_id,revision,asset_id) VALUES('{ids['item']}',1,'{unique}');
    """)
    class_path = "/classes/" + ids["class"]
    collection_path = "/collections/" + ids["collection"]
    item_path = collection_path + "/items/" + ids["item"]
    comment_path = class_path + "/comments/" + ids["comment"]
    routes = {
        "collection": (collection_path, "PATCH", {"deleted": True}, "teacher"),
        "item": (item_path, "PATCH", {"deleted": True}, "teacher"),
        "comment": (comment_path, "PATCH", {"deleted": True}, "student"),
        "assessment": ("/assessments/" + ids["assessment"], "PATCH", {"deleted": True}, "teacher"),
        "question": (class_path + "/questions/" + ids["question"], "DELETE", None, "teacher"),
        "faq": (class_path + "/faq/" + ids["faq"], "DELETE", None, "teacher"),
        "draft": (class_path + "/teaching-drafts/" + ids["draft"], "DELETE", {"version": 1}, "teacher"),
        "conversation": ("/assistant/conversations/" + ids["conversation"], "DELETE", None, "student"),
    }
    initial = call("/recycle-bin")
    check(initial["retention_days"] == 90, "default retention is 90 days")
    call("/admin/runtime-settings", "teacher", "PATCH", {"values": {"ASSET_RECYCLE_DAYS": 2}}, 403)
    call("/admin/runtime-settings", "admin", "PATCH", {"values": {"ASSET_RECYCLE_DAYS": 30}})
    check(call("/recycle-bin", "student")["retention_days"] == 30, "administrator setting applies to every account")
    call("/admin/runtime-settings", "admin", "PATCH", {"reset": ["ASSET_RECYCLE_DAYS"]})

    # Independent item deletion can be restored after the containing collection.
    for kind, (path, method, body, who) in routes.items():
        call(path, who, method, body)
        check(ids[kind] in listed(who, kind), kind + " appears in its owner's recycle bin")
        check(ids[kind] not in listed("outsider", kind), kind + " hidden from unrelated account")
        restore(kind, "outsider", 404)
    check(ids["comment"] in listed("teacher", "comment"), "class teacher can restore a class comment")
    check(ids["conversation"] not in listed("teacher", "conversation"), "private AI messages remain owner-only")
    check(ids["conversation"] not in listed("admin", "conversation"), "administrator cannot inspect private AI conversations")
    # Ordinary examinations also disable the AI conversation interface.
    sql(f"""
        INSERT INTO assessments(id,class_id,title,mode,config,published)
        VALUES('{ids['ordinary_exam']}','{ids['class']}','Ordinary exam','exam','{{"restrict_browser":false}}',true);
        INSERT INTO attempts(id,assessment_id,user_id,status,questions,deadline,session_token)
        VALUES('{ids['ordinary_attempt']}','{ids['ordinary_exam']}','{users['student']}','working','[]',now()+interval '1 hour','retention-test');
    """)
    check(not listed("student", "conversation"), "AI conversation titles are hidden during ordinary exams")
    restore("conversation", "student", 400)
    check(ids["comment"] in listed("student", "comment"), "ordinary exams retain non-AI recycle access")
    sql(f"DELETE FROM attempts WHERE id='{ids['ordinary_attempt']}'; DELETE FROM assessments WHERE id='{ids['ordinary_exam']}';")
    check(not listed("teacher", "item")[ids["item"]]["restorable"], "child cannot be restored before its collection")
    restore("item", expected=400)
    check(ids["collection"] in {e["id"] for e in call("/recycle-bin?search=Recycle%20resources")["items"]}, "recycle search matches collection")
    batch = {"items": [{"kind": "item", "id": ids["item"]}, {"kind": "collection", "id": ids["collection"]}, {"kind": "item", "id": ids["item"]}]}
    denied = call("/recycle-bin/restore-batch", "outsider", "POST", batch)
    check(all(not row["ok"] for row in denied["items"]), "bulk restore checks every record's permission")
    restored = call("/recycle-bin/restore-batch", "teacher", "POST", batch)
    check(len(restored["items"]) == 2 and all(row["ok"] for row in restored["items"]), "bulk restore deduplicates selection and restores parents before children")
    restore("comment", "student")
    restore("assessment")
    restore("question")
    restore("faq")
    # Concurrent restore requests must only change the draft revision once.
    draft_path = f"/recycle-bin/draft/{ids['draft']}/restore"
    def restore_draft(_):
        req = urllib.request.Request(ROOT + draft_path, method="POST", data=b"{}",
            headers={"Cookie": "smartcourse_session=" + tokens["teacher"],
                     "Origin": ORIGIN, "Content-Type": "application/json"})
        try:
            with urllib.request.urlopen(req, timeout=20) as response:
                return response.status
        except urllib.error.HTTPError as error:
            return error.code
    with ThreadPoolExecutor(max_workers=2) as executor:
        statuses = sorted(executor.map(restore_draft, range(2)))
    check(statuses == [200, 404], "concurrent restoration succeeds exactly once")
    check(sql(f"SELECT version FROM teaching_drafts WHERE id='{ids['draft']}'") == "3",
          "concurrent restoration increments draft version once")
    restore("conversation", "student")
    check(sql(f"SELECT content FROM ai_messages WHERE id='{ids['message']}'") == "Original private message",
          "restored conversation retains messages")
    check(not call("/recycle-bin", "student")["items"], "student recycle bin empty after restore")
    check(not call("/recycle-bin", "teacher")["items"], "teacher recycle bin empty after restore")

    # Manual cleanup uses the same reference protection as expiry.
    call(routes["faq"][0], "teacher", "DELETE")
    cleanup = {"items": [{"kind": "faq", "id": ids["faq"]}]}
    call("/admin/recycle-bin/cleanup", "teacher", "POST", cleanup, expected=403)
    call("/admin/recycle-bin/cleanup", "admin", "POST", cleanup)
    check(sql(f"SELECT count(*) FROM class_faq WHERE id='{ids['faq']}'") == "0", "administrator permanently cleans selected deleted FAQ")
    call("/admin/recycle-bin/cleanup", "admin", "POST", {"items": []})
    call("/admin/jobs/scheduling", "teacher", expected=403)
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "document", "paused": True})
    check("document" in call("/admin/jobs/scheduling", "admin")["paused_kinds"], "category pause persists")
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "*", "paused": True})
    check("*" in call("/admin/jobs/scheduling", "admin")["paused_kinds"], "global pause persists")
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "*", "paused": False})
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "document", "paused": False})
    sql(f"INSERT INTO jobs(id,kind,payload,owner_id,status,available_at) VALUES('{ids['media_job']}','document','{{}}','{users['teacher']}','queued',now()+interval '1 day')")
    call(f"/admin/jobs/{ids['media_job']}/priority", "teacher", "PATCH", {"priority": 5}, expected=403)
    call(f"/admin/jobs/{ids['media_job']}/priority", "admin", "PATCH", {"priority": 11}, expected=400)
    call(f"/admin/jobs/{ids['media_job']}/priority", "admin", "PATCH", {"priority": 5})
    jobs = call("/admin/jobs?filter=queued&secondary_filter=document&sort=priority&direction=desc&page_size=500", "admin")["items"]
    check(any(row["id"] == ids["media_job"] and row["priority"] == 5 for row in jobs), "priority is persisted and exposed through filtered job listing")
    sql(f"DELETE FROM jobs WHERE id='{ids['media_job']}'")
    directory = call("/admin/directory?search=Recycle&sort=name&direction=asc&secondary_filter=enabled&page_size=500", "admin")
    check(directory["total"] == 4 and len(directory["items"]) == 4, "combined directory filters and larger page")
    check(sql("SELECT count(*) FROM timescaledb_information.hypertables "
              "WHERE hypertable_schema='public' AND hypertable_name='storage_usage_history'") == "1",
          "storage HTTP integration uses the real TimescaleDB history hypertable")
    storage = call("/admin/storage", "admin")
    check(storage["local_stored_bytes"] > 0 and len(storage["history"]) > 0, "storage usage and daily history available")
    points = storage["history"]
    point_keys = [(row["day"], row["provider_key"]) for row in points]
    check(point_keys == sorted(set(point_keys)), "storage history preserves unique chronological provider order")
    latest_day = point_keys[-1][0]
    local_today = next(row for row in points if row["day"] == latest_day and row["provider_key"] == "local")
    for field in ("asset_count", "logical_bytes", "stored_bytes", "recycled_bytes"):
        check(storage["local_" + field] == local_today[field],
              "storage statistics and latest history share the same snapshot for " + field)

    # Expire just the resource item; another live item retains the shared file.
    call(item_path, method="PATCH", body={"deleted": True})
    sql(f"UPDATE items SET deleted_at=now()-interval '91 days' WHERE id='{ids['item']}';"
        f"UPDATE assets SET created_at=now()-interval '100 days' WHERE id IN ('{unique}','{shared}');")
    sql("SELECT maintain_asset_retention(24,90)")
    check(sql(f"SELECT count(*) FROM assets WHERE id='{unique}'") == "0", "expired unique attachment database record removed")
    check(sql(f"SELECT count(*) FROM assets WHERE id='{shared}'") == "1", "shared attachment retained")
    restore("item", expected=404)
    sql(f"INSERT INTO jobs(id,kind,payload,owner_id,status) VALUES('{ids['media_job']}','document',jsonb_build_object('asset_id','{unique}'),'{users['teacher']}','failed')")
    retry = call(f"/jobs/{ids['media_job']}/retry", method="POST", body={}, expected=400)
    check("文件" in retry["error"], "retry rejects expired attachment with a useful error")
    check(sql(f"SELECT status FROM jobs WHERE id='{ids['media_job']}'") == "failed", "expired attachment task remains failed")
    # Verify the live dispatch loop separately from the scheduling settings API.
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "*", "paused": True})
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "probe", "paused": True})
    sql(f"""INSERT INTO jobs(id,kind,payload,owner_id,status,priority,created_at)
        VALUES('{ids['queue_low']}','probe','{{}}','{users['teacher']}','queued',0,now()-interval '1 hour'),
              ('{ids['queue_high']}','probe','{{}}','{users['teacher']}','queued',9,now())""")
    duplicate_a = upload("dedup-a.txt", "verified duplicate payload")
    duplicate_b = upload("dedup-b.txt", "verified duplicate payload")
    different = upload("dedup-c.txt", "verified duplicate payloae")
    with open(STORAGE.parent / "recycle-worker.log", "wb") as log:
        worker = subprocess.Popen([str(BINARY), "worker"], env=dict(os.environ, WORKER_ROLE="media", STORAGE_PATH=str(STORAGE)),
                                  stdout=log, stderr=subprocess.STDOUT)
        deadline = time.monotonic() + 80
        while files[0][1].exists() and time.monotonic() < deadline:
            if worker.poll() is not None:
                raise RuntimeError("media worker stopped before deleting the file")
            time.sleep(0.5)
        check(not files[0][1].exists(), "worker physically removed the expired local attachment")
        check(files[1][1].is_file(), "worker preserved shared physical file")
        deadline = time.monotonic() + 30
        while time.monotonic() < deadline:
            if (not (STORAGE / failed_path).exists()
                    and sql(f"SELECT count(*) FROM storage_deletions WHERE path='{failed_path}'") == "0"):
                break
            time.sleep(0.25)
        check(not (STORAGE / failed_path).exists(), "worker removes an object from a failed upload")
        check(sql(f"SELECT count(*) FROM storage_deletions WHERE path='{failed_path}'") == "0",
              "failed upload deletion is completed durably")
        deadline = time.monotonic() + 150
        while time.monotonic() < deadline:
            if sql(f"SELECT count(DISTINCT path) FROM assets WHERE id IN ('{duplicate_a}','{duplicate_b}')") == "1":
                break
            if worker.poll() is not None:
                raise RuntimeError("media worker stopped during deduplication")
            time.sleep(1)
        check(sql(f"SELECT count(DISTINCT path) FROM assets WHERE id IN ('{duplicate_a}','{duplicate_b}')") == "1", "same-owner identical files share one storage object")
        check(sql(f"SELECT count(DISTINCT path) FROM assets WHERE id IN ('{duplicate_a}','{different}')") == "2", "different content remains independent")
        check(call("/admin/storage", "admin")["local_logical_bytes"] > call("/admin/storage", "admin")["local_stored_bytes"], "deduplication reduces independent object capacity")
        check(call(f"/assets/{duplicate_a}") == call(f"/assets/{duplicate_b}"), "both asset identifiers still download identical content")
        queue_ids = f"'{ids['queue_high']}','{ids['queue_low']}'"
        check(sql(f"SELECT sum(tries) FROM jobs WHERE id IN ({queue_ids})") == "0", "global pause prevents worker claims")
        call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "*", "paused": False})
        time.sleep(2)
        check(sql(f"SELECT sum(tries) FROM jobs WHERE id IN ({queue_ids})") == "0", "category pause persists after global resume")
        call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "probe", "paused": False})
        if subprocess.run(["sh", "-c", "command -v ffprobe"], capture_output=True).returncode == 0:
            deadline = time.monotonic() + 15
            while time.monotonic() < deadline:
                if sql(f"SELECT count(*) FROM jobs WHERE id IN ({queue_ids}) AND tries>0") == "2":
                    break
                time.sleep(0.2)
            check(sql(f"SELECT count(*) FROM jobs WHERE id IN ({queue_ids}) AND tries>0") == "2", "resumed dispatch claims both queued jobs")
            check(sql(f"SELECT (SELECT locked_at FROM jobs WHERE id='{ids['queue_high']}') <= (SELECT locked_at FROM jobs WHERE id='{ids['queue_low']}')") == "t", "higher priority task dispatched first")
    caption = upload("knowledge-" + uuid.uuid4().hex + ".vtt", "WEBVTT\n\n00:00:00.000 --> 00:00:02.000\nIndexed caption fixture\n")
    source_item = ids["source_item"]
    source_collection = ids["source_collection"]
    sql(f"INSERT INTO collections(id,owner_id,kind,name,published) VALUES('{source_collection}','{users['teacher']}','resource','Knowledge indexing',true);")
    sql(f"INSERT INTO items(id,collection_id,title,kind,subtitle_asset_id) VALUES('{source_item}','{source_collection}','Caption indexing fixture','content','{caption}');")
    call("/admin/knowledge", "teacher", expected=403)
    call("/admin/knowledge/reindex", "student", "POST", {"asset_ids": [caption]}, 403)
    sql(f"DELETE FROM asset_subtitle_text WHERE asset_id='{caption}'")
    result = call("/admin/knowledge?search=" + caption, "admin")
    check(result["items"][0]["index_status"] == "missing", "knowledge inventory identifies missing caption index")
    result = call("/admin/knowledge/reindex", "admin", "POST", {"asset_ids": [caption, caption]})
    check(result["queued"] == 1, "reindex request deduplicates selected assets")
    job = result["job_ids"][0]
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = sql(f"SELECT status FROM jobs WHERE id='{job}'")
        if state in ("completed", "failed"):
            break
        time.sleep(0.25)
    check(state == "completed", "media worker rebuilds actual caption index")
    check("Indexed caption fixture" in sql(f"SELECT content FROM asset_subtitle_text WHERE asset_id='{caption}'"), "rebuilt caption is available to knowledge search")
    check(call("/admin/knowledge?search=" + caption, "admin")["items"][0]["index_status"] == "ready", "knowledge inventory reports rebuilt index")
    # File names are editable independently of the uploaded MIME type.
    office = str(uuid.uuid4())
    office_item = str(uuid.uuid4())
    office_path = STORAGE / (office + ".docx")
    with zipfile.ZipFile(office_path, "w") as archive:
        archive.writestr("[Content_Types].xml", '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
        archive.writestr("word/document.xml", '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Office index fixture</w:t></w:r></w:p></w:body></w:document>')
    files.append((office, office_path))
    sql(f"INSERT INTO assets(id,owner_id,name,path,media_type,size,state) VALUES('{office}','{users['teacher']}','fixture.docx','{office_path.name}','application/vnd.openxmlformats-officedocument.wordprocessingml.document',{office_path.stat().st_size},'ready');")
    sql(f"INSERT INTO items(id,collection_id,title,kind,asset_id) VALUES('{office_item}','{source_collection}','Office index fixture','document','{office}');")
    call(f"/admin/files/{office}", "admin", "PATCH", {"name": "Renamed document", "expected_name": "fixture.docx"})
    check(call("/admin/knowledge?search=" + office, "admin")["items"][0]["index_kind"] == "office", "renaming an Office file preserves indexing eligibility")
    call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "knowledge_index", "paused": True})
    try:
        previous = str(uuid.uuid4())
        sql(f"INSERT INTO jobs(id,kind,payload,status,owner_id,created_at,updated_at) VALUES('{previous}','knowledge_index',jsonb_build_object('asset_id','{office}'),'failed','{users['admin']}',now()-interval '1 hour',now()-interval '1 hour')")
        active = call("/admin/knowledge/reindex", "admin", "POST", {"asset_ids": [office]})["job_ids"][0]
        check(call("/admin/knowledge/reindex", "admin", "POST", {"asset_ids": [office]})["queued"] == 0, "duplicate active rebuild is coalesced")
        error = call(f"/jobs/{previous}/retry", "admin", "POST", {}, 400)
        check("索引任务" in error["error"], "retry of older job reports active index rebuild")
        check(call("/admin/knowledge?search=" + office, "admin")["items"][0]["job_id"] == active, "inventory reports the active rebuild")
    finally:
        call("/admin/jobs/scheduling", "admin", "PATCH", {"kind": "knowledge_index", "paused": False})
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        state = sql(f"SELECT status FROM jobs WHERE id='{active}'")
        if state in ("completed", "failed"):
            break
        time.sleep(0.25)
    check(state == "completed", "renamed Office document is actually reindexed")
    check("Office index fixture" in sql(f"SELECT metadata->>'text' FROM assets WHERE id='{office}'"), "Office text cache is restored from original file")
    print(f"PASS {checks} recycle bin API and local storage checks", flush=True)


try:
    main()
finally:
    if worker is not None:
        worker.terminate()
        worker.wait(timeout=15)
    sql(f"""
        DELETE FROM system_settings WHERE updated_by='{users['admin']}';
        DELETE FROM ai_messages WHERE conversation_id='{ids['conversation']}';
        DELETE FROM ai_conversations WHERE id='{ids['conversation']}';
        DELETE FROM teaching_drafts WHERE id='{ids['draft']}';
        DELETE FROM class_faq WHERE id='{ids['faq']}';
        DELETE FROM question_bank WHERE id='{ids['question']}';
        DELETE FROM jobs WHERE id IN ('{ids['media_job']}','{ids['queue_high']}','{ids['queue_low']}');
        DELETE FROM job_scheduling WHERE kind IN ('*','document','probe','knowledge_index');
        DELETE FROM attempts WHERE id='{ids['ordinary_attempt']}';
        DELETE FROM assessments WHERE id IN ('{ids['assessment']}','{ids['ordinary_exam']}');
        DELETE FROM comment_images WHERE comment_id='{ids['comment']}';
        DELETE FROM comments WHERE id='{ids['comment']}';
        DELETE FROM item_images WHERE item_id IN ('{ids['item']}','{ids['shared_item']}');
        DELETE FROM item_revisions WHERE item_id IN ('{ids['item']}','{ids['shared_item']}');
        DELETE FROM items WHERE collection_id='{ids['collection']}';
        DELETE FROM class_collections WHERE collection_id='{ids['collection']}';
        DELETE FROM collections WHERE id='{ids['collection']}';
        DELETE FROM members WHERE class_id='{ids['class']}';
        DELETE FROM audit_log WHERE actor_id IN ({','.join("'" + value + "'" for value in users.values())});
        DELETE FROM classes WHERE id='{ids['class']}';
        DELETE FROM jobs WHERE kind='knowledge_index' AND owner_id='{users['admin']}';
        DELETE FROM items WHERE collection_id='{ids['source_collection']}';
        DELETE FROM collections WHERE id='{ids['source_collection']}';
        DELETE FROM assets WHERE owner_id='{users['teacher']}';
        DELETE FROM sessions WHERE user_id IN ({','.join("'" + value + "'" for value in users.values())});
        DELETE FROM users WHERE id IN ({','.join("'" + value + "'" for value in users.values())});
    """)
    for _, path in files:
        path.unlink(missing_ok=True)
    for path in pending_write_files:
        sql(f"DELETE FROM storage_deletions WHERE path='{path.relative_to(STORAGE).as_posix()}'")
        path.unlink(missing_ok=True)


if __name__ == "__main__":
    subprocess.run([sys.executable, str(pathlib.Path(__file__).with_name("academic_management.integration.py")), sys.argv[1]], check=True)
