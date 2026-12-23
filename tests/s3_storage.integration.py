"""Real S3 integration: redirects, provider routing, multipart and access."""
import io
import json
import time
from concurrent.futures import ThreadPoolExecutor
import os
import pathlib
import subprocess
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

import boto3
import requests
from PIL import Image
from botocore.config import Config
from botocore.exceptions import ClientError
from generate_media_fixtures import make_fixtures, check_pdf

ORIGIN = os.environ.get("PUBLIC_URL", "http://127.0.0.1:5174")
ROOT = os.environ.get("SMARTCOURSE_API_ROOT", "http://127.0.0.1:18314")
ENDPOINT = os.environ.get("S3_TEST_ENDPOINT", "http://127.0.0.1:19000")
ACCESS = os.environ["S3_TEST_ACCESS"]
SECRET = os.environ["S3_TEST_SECRET"]
DB = os.environ["DATABASE_URL"]
s3 = boto3.client("s3", endpoint_url=ENDPOINT, aws_access_key_id=ACCESS,
                  aws_secret_access_key=SECRET, region_name="us-east-1",
                  config=Config(signature_version="s3v4", s3={"addressing_style": "path"}))
users = {name: str(uuid.uuid4()) for name in ("admin", "teacher", "student")}
tokens = {name: str(uuid.uuid4()) for name in users}
redirects = []
list_queries = []
servers = []


def sql(statement):
    return subprocess.run(["psql", DB, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", statement],
                          text=True, check=True, capture_output=True).stdout.strip()


def redirect_server(port, code, destination, xml_endpoint=False, single_part_pages=False):
    class Redirect(BaseHTTPRequestHandler):
        def handle_request(self):
            redirects.append((code, self.command))
            self.send_response(code)
            if xml_endpoint and self.command != "HEAD":
                body = ("<Error><Code>PermanentRedirect</Code><Endpoint>"
                        + urlsplit(destination).netloc
                        + "</Endpoint><Region>us-east-1</Region></Error>").encode()
                self.send_header("Content-Type", "application/xml")
            else:
                body = b""
                location = destination + urlsplit(self.path).path
                query = parse_qs(urlsplit(self.path).query)
                if single_part_pages and self.command == "GET" and "uploadId" in query:
                    list_queries.append((query.get("max-parts", [""])[0],
                                         query.get("part-number-marker", [""])[0]))
                    location += "?max-parts=1"
                self.send_header("Location", location)
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            if body:
                self.wfile.write(body)

        do_GET = do_HEAD = do_POST = do_PUT = do_DELETE = handle_request

        def log_message(self, *_):
            pass

    server = ThreadingHTTPServer(("127.0.0.1", port), Redirect)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    servers.append(server)


def call(path, method="GET", body=None, who="teacher", expected=200, raw=False, **kwargs):
    headers = {"Origin": ORIGIN}
    if who:
        headers["Cookie"] = "smartcourse_session=" + tokens[who]
    headers.update(kwargs.pop("headers", {}))
    response = requests.request(method, ROOT + "/api/v1" + path, json=body,
                                headers=headers, timeout=120, allow_redirects=False, **kwargs)
    assert response.status_code == expected, (method, path, response.status_code, response.text[:300])
    return response if raw else response.json()


def config(name, bucket, endpoint):
    return dict(name=name, endpoint=endpoint, bucket=bucket, region="us-east-1",
                key_prefix="course", path_style=True, access_key=ACCESS, secret_key=SECRET,
                direct_upload=True, direct_download=True)


def verify_provider_update_conflict(provider):
    pid = provider["id"]
    locker = subprocess.Popen(
        ["psql", DB, "-X", "-v", "ON_ERROR_STOP=1", "-Atq"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
    )
    try:
        locker.stdin.write(f"BEGIN; SELECT pg_backend_pid(); SELECT id FROM storage_providers WHERE id='{pid}' FOR UPDATE;\n")
        locker.stdin.flush()
        backend = int(locker.stdout.readline().strip())
        assert locker.stdout.readline().strip() == pid
        with ThreadPoolExecutor(max_workers=1) as pool:
            pending = pool.submit(call, "/admin/storage/" + pid, "PATCH", {"name": "Concurrent rename"}, "admin", 409)
            try:
                blocked = False
                for _ in range(120):
                    if sql(f"SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE {backend}=ANY(pg_blocking_pids(pid)))") == "t":
                        blocked = True
                        break
                    if pending.done():
                        break
                    time.sleep(0.05)
                assert blocked, "storage configuration update did not wait for provider row lock"
                locker.stdin.write(f"UPDATE storage_providers SET direct_download=false WHERE id='{pid}'; COMMIT;\n")
                locker.stdin.flush()
            finally:
                locker.stdin.close()
                assert locker.wait(timeout=10) == 0
            pending.result(timeout=20)
        actual = next(p for p in call("/admin/storage", who="admin")["providers"] if p["id"] == pid)
        assert actual["name"] == provider["name"] and actual["direct_download"] is False
        call("/admin/storage/" + pid, "PATCH", {"direct_download": True}, "admin")
        call("/admin/storage/" + pid, "PATCH", {"secret_key": 123}, "admin", expected=400)
        print("S3 provider update: concurrent changes preserved, invalid credential type rejected.")
    finally:
        if locker.poll() is None:
            locker.terminate()
            locker.wait(timeout=10)


def activate(provider):
    call("/admin/storage/default", "POST", {"provider_id": provider}, "admin")


def begin(name, content, who="teacher"):
    return call("/storage/uploads", "POST", {"name": name, "size": len(content)}, who)


def part(session, position, data, who="teacher", direct=True):
    path = f"/storage/uploads/{session['id']}/parts/{position}"
    if direct:
        signed = call(path, "POST", {}, who)["url"]
        assert signed.startswith(ENDPOINT + "/")
        response = requests.put(signed, data=data, timeout=120)
        assert response.ok, (response.status_code, response.text[:300])
    else:
        call(path, "PUT", who=who, data=data, headers={"Content-Type": "application/octet-stream"})


def finish(session, who="teacher", expected=200):
    return call(f"/storage/uploads/{session['id']}/complete", "POST", {}, who, expected)


def stored(asset):
    return sql(f"SELECT path FROM assets WHERE id='{asset['id']}'")


def download(asset, data, direct=True):
    path = "/assets/" + asset["id"]
    if direct:
        response = call(path, raw=True, expected=307)
        assert response.headers["Location"].startswith(ENDPOINT + "/")
        result = requests.get(response.headers["Location"], timeout=30)
        assert result.ok and result.content == data
    result = call(path, method="HEAD", raw=True)
    assert int(result.headers["Content-Length"]) == len(data) and not result.content
    result = call(path + "?proxy=1", raw=True)
    assert result.content == data
    result = call(path + "?proxy=1", raw=True, expected=206, headers={"Range": "bytes=1-3"})
    assert result.content == data[1:4]
    for range_value in (f"bytes={len(data)}-", "bytes=-0"):
        result = call(path + "?proxy=1", raw=True, expected=416, headers={"Range": range_value})
        assert result.headers["Content-Range"] == f"bytes */{len(data)}"


def wait_for(description, predicate, timeout=120):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = predicate()
        if result:
            return result
        time.sleep(0.5)
    raise AssertionError(f"Timeout waiting for {description}")


def upload_bytes(name, data):
    session = begin(name, data)
    for position in range(session["chunks"]):
        offset = position * session["chunk_size"]
        part(session, position, data[offset:offset + session["chunk_size"]])
    return finish(session)


def ready(asset):
    value = call("/assets/" + asset["id"] + "/metadata")
    assert value["state"] != "failed", value
    return value if value["state"] == "ready" else None


def object_bytes(asset, provider, bucket, column="path"):
    path = sql(f"SELECT {column} FROM assets WHERE id='{asset['id']}'")
    assert path.startswith(f"s3/{provider}/"), path
    key = "course/" + path.split("/", 2)[2]
    return s3.get_object(Bucket=bucket, Key=key)["Body"].read()


def test_worker(provider):
    # The worker has a separate local storage directory and can only obtain
    # these source files through the S3 interface.
    fixtures = pathlib.Path(".local/s3-media-fixtures")
    make_fixtures(fixtures)
    activate(provider["id"])
    documents = {}
    for extension in ("docx", "pptx", "xlsx"):
        name = f"sample.{extension}"
        documents[extension] = upload_bytes(name, (fixtures / name).read_bytes())
    source_file = fixtures / "source.mp4"
    subprocess.run(["ffmpeg", "-y", "-v", "error", "-f", "lavfi",
                    "-i", "testsrc2=size=160x120:rate=12", "-t", "2",
                    "-c:v", "libx264", "-pix_fmt", "yuv420p", str(source_file)], check=True)
    video = upload_bytes(source_file.name, source_file.read_bytes())
    caption_data = b"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nS3_SUBTITLE_SEARCH_MARKER\n"
    caption = upload_bytes("captions.vtt", caption_data)
    assert caption["media_type"] == "text/vtt" and caption["state"] == "ready"
    assert caption["metadata"] == {}, caption
    assert sql(f"SELECT strpos(content,'S3_SUBTITLE_SEARCH_MARKER')>0 FROM asset_subtitle_text WHERE asset_id='{caption['id']}'") == "t"
    assert object_bytes(caption, provider["id"], "smartcourse-b") == caption_data
    # Search old captions through storage, then verify cache reuse and the
    # deferred read path for large captions without changing the raw asset.
    marker = "S3_SUBTITLE_DEFERRED_MARKER"
    large_data = (b"WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n"
                  + b"x" * (300 * 1024) + b"\n" + marker.encode() + b"\n")
    large = upload_bytes("large-captions.vtt", large_data)
    class_id, collection_id, item_id, large_item_id = (str(uuid.uuid4()) for _ in range(4))
    sql(f"INSERT INTO classes(id,owner_id,name) VALUES('{class_id}','{users['teacher']}','Subtitle retrieval');"
        f"INSERT INTO members(class_id,user_id,role,status) VALUES('{class_id}','{users['teacher']}','teacher','active'),('{class_id}','{users['student']}','student','active');"
        f"INSERT INTO collections(id,owner_id,kind,name,published) VALUES('{collection_id}','{users['teacher']}','course','Caption material',true);"
        f"INSERT INTO class_collections(class_id,collection_id) VALUES('{class_id}','{collection_id}');"
        f"INSERT INTO items(id,collection_id,title,kind,asset_id,subtitle_asset_id) VALUES"
        f"('{item_id}','{collection_id}','Small caption','video','{video['id']}','{caption['id']}'),"
        f"('{large_item_id}','{collection_id}','Large caption','video','{video['id']}','{large['id']}');"
        f"DELETE FROM asset_subtitle_text WHERE asset_id='{caption['id']}';")
    def search_caption(query, item):
        results = call(f"/classes/{class_id}/knowledge/search", "POST", {"query": query}, "student")["items"]
        assert any(row.get("item_id") == item and query in row.get("excerpt", "") for row in results), results
    search_caption("S3_SUBTITLE_SEARCH_MARKER", item_id)
    assert sql(f"SELECT count(*) FROM asset_subtitle_text WHERE asset_id='{caption['id']}'") == "1"
    search_caption("S3_SUBTITLE_SEARCH_MARKER", item_id)
    search_caption(marker, large_item_id)
    assert object_bytes(large, provider["id"], "smartcourse-b") == large_data
    sql(f"UPDATE class_collections SET open_at=now()+interval '1 day' WHERE class_id='{class_id}';")
    assert call(f"/classes/{class_id}/knowledge/search", "POST",
                {"query": marker}, "student")["items"] == []
    sql(f"DELETE FROM items WHERE id IN ('{item_id}','{large_item_id}');"
        f"DELETE FROM class_collections WHERE class_id='{class_id}';"
        f"DELETE FROM collections WHERE id='{collection_id}';"
        f"DELETE FROM members WHERE class_id='{class_id}';"
        f"DELETE FROM classes WHERE id='{class_id}';")
    # Subsequent jobs must use the original provider even if the default changes.
    activate(None)
    for extension, asset in documents.items():
        value = wait_for(extension + " conversion", lambda: ready(asset))
        assert value["preview_ready"], value
        preview = call(f"/assets/{asset['id']}/preview?proxy=1", raw=True).content
        assert preview.startswith(b"%PDF-")
        assert preview == object_bytes(asset, provider["id"], "smartcourse-b", "preview_path")
        target = fixtures / f"converted-{extension}.pdf"
        target.write_bytes(preview)
        check_pdf(target, fixtures / "manifest.json", extension)
        assert object_bytes(asset, provider["id"], "smartcourse-b") == (fixtures / f"sample.{extension}").read_bytes()
    meta = wait_for("video metadata", lambda: ready(video))
    assert meta["metadata"]["width"] == 160 and meta["metadata"]["height"] == 120, meta
    download(video, source_file.read_bytes())
    job = call(f"/assets/{video['id']}/encode", "POST", {"encoder": "libvpx-vp9", "crf": 30, "cpu_used": 4})

    def job_done():
        value = call("/jobs/" + job["job_id"])
        assert value["status"] not in ("failed", "cancelled"), value
        return value if value["status"] == "completed" else None

    wait_for("VP9 encoding", job_done)
    derived = {"id": job["asset_id"]}
    data = object_bytes(derived, provider["id"], "smartcourse-b")
    assert data[:4] == b"\x1a\x45\xdf\xa3"
    download(derived, data)
    target = fixtures / "encoded.webm"
    target.write_bytes(data)
    probe = subprocess.check_output(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                                     "stream=codec_name,width,height", "-of", "json", str(target)], text=True)
    stream = json.loads(probe)["streams"][0]
    assert stream == {"codec_name": "vp9", "width": 160, "height": 120}, stream
    compatibility = call(f"/assets/{video['id']}/compatibility", "POST", {})
    assert compatibility["status"] in ("processing", "ready")
    value = wait_for("H.264 compatibility asset", lambda: (
        result if (result := call(f"/assets/{video['id']}/compatibility"))["status"] == "ready" else None
    ))
    compatible = {"id": value["asset_id"]}
    data = object_bytes(compatible, provider["id"], "smartcourse-b")
    assert data[4:8] == b"ftyp"
    download(compatible, data)
    work = pathlib.Path(os.environ["S3_WORKER_STORAGE_PATH"])
    assert not list(work.glob("object-work-*")), "remote input temporary directories remain"
    assert not list(work.glob("document-*")), "remote conversion directories remain"
    print("S3 media: independent worker, real DOCX/PPTX/XLSX conversions, FFprobe, VP9 and H.264 compatibility passed.")

    # Expiry releases both the uploaded document and its generated PDF preview.
    # A separate item keeps another document and preview alive.
    collection = call("/collections", "POST", {"kind": "resource", "name": "Recycle storage test"})["id"]
    prefix = f"/collections/{collection}/items"
    expired = documents["docx"]["id"]
    retained = documents["pptx"]["id"]
    item = call(prefix, "POST", {"title": "Expired DOCX", "kind": "document", "asset_id": expired})["id"]
    call(prefix, "POST", {"title": "Retained PPTX", "kind": "document", "asset_id": retained})
    keys = [sql(f"SELECT {column} FROM assets WHERE id='{expired}'").split("/", 2)[2]
            for column in ("path", "preview_path")]
    retained_keys = [sql(f"SELECT {column} FROM assets WHERE id='{retained}'").split("/", 2)[2]
                     for column in ("path", "preview_path")]
    call(prefix + "/" + item, "PATCH", {"deleted": True})
    call(f"/recycle-bin/item/{item}/restore", "POST", {})
    assert all(not missing_object("smartcourse-b", "course/" + key) for key in keys)
    call(prefix + "/" + item, "PATCH", {"deleted": True})
    # Expire the upload session as well; it is an independent temporary reference.
    sql(f"UPDATE storage_uploads SET updated_at=now()-interval '2 days' WHERE asset_id='{expired}';"
        f"UPDATE assets SET created_at=now()-interval '100 days' WHERE id='{expired}';"
        f"UPDATE items SET deleted_at=now()-interval '91 days' WHERE id='{item}';")
    schedule = "/admin/scheduled-tasks"
    retention = schedule + "/asset_retention"

    def retention_schedule():
        return next(task for task in call(schedule, who="admin")["items"]
                    if task["task_key"] == "asset_retention")

    inherited = retention_schedule()
    assert inherited["default_interval_seconds"] == 300
    assert inherited["interval_seconds"] is None
    # The 150-second S3 correctness gate is not a test of the five-minute
    # production cadence. Use the normal scheduler with an explicit fixture interval.
    assert call(retention, "PATCH", {"interval_seconds": 60, "run_now": True}, "admin")["ok"]
    try:
        configured = retention_schedule()
        assert configured["default_interval_seconds"] == 300
        assert configured["interval_seconds"] == 60
        assert call(schedule + "/expired_uploads", "PATCH", {"run_now": True}, "admin")["ok"]
        wait_for("expired document and preview deletion from S3",
                 lambda: all(missing_object("smartcourse-b", "course/" + key) for key in keys), timeout=150)
        assert sql(f"SELECT count(*) FROM assets WHERE id='{expired}'") == "0"
        assert all(not missing_object("smartcourse-b", "course/" + key) for key in retained_keys)
        assert retention_schedule()["interval_seconds"] == 60
    finally:
        assert call(retention, "PATCH", {"reset_interval": True}, "admin")["ok"]
    restored = retention_schedule()
    assert restored["default_interval_seconds"] == 300
    assert restored["interval_seconds"] is None
    print("S3 recycle: restored document, automatic original and preview removal, and referenced document preservation passed.")

def missing_object(bucket, key):
    try:
        s3.head_object(Bucket=bucket, Key=key)
    except ClientError as error:
        if error.response["ResponseMetadata"]["HTTPStatusCode"] == 404:
            return True
        raise
    return False


def verify_attachment_limits():
    class_id = str(uuid.uuid4())
    outsider = str(uuid.uuid4())
    sql(f"INSERT INTO classes(id,owner_id,name) VALUES('{class_id}','{users['teacher']}','Attachment limit test'),('{outsider}','{users['teacher']}','Other class');"
        f"INSERT INTO members(class_id,user_id,role,status) VALUES('{class_id}','{users['teacher']}','teacher','active'),('{class_id}','{users['student']}','student','active');")
    original = call("/admin/security/policy", who="admin")
    policy = dict(original, upload_max_mib=10)
    call("/admin/security/policy", "PATCH", {"previous": original, "policy": policy}, "admin")
    course = f"/classes/{class_id}"
    comments = course + "/comments"
    scope = {"discussion_class_id": class_id}
    session = None
    mib = 1024 * 1024
    try:
        call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": 2}, "student", 403)
        for invalid in [0, -1, 8193, 1.5, "2"]:
            call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": invalid}, expected=400)
        call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": 2})
        assert call(course, who="student")["upload_max_mib"] == 10
        assert call(comments, who="student")["attachment_max_bytes"] == 2 * mib
        for path in ["/uploads", "/storage/uploads"]:
            call(path, "POST", dict(scope, name="large.txt", size=2*mib+1), "student", 413)
            call(path, "POST", dict(scope, name="small.txt", size=3, discussion_class_id=outsider), "student", 403)
        call("/assets?discussion_class_id=" + class_id, "POST", who="student", expected=413,
             files={"file": ("large.txt", b"x" * (2*mib+1))})
        call("/assets?discussion_class_id=" + class_id, "POST", who="student", expected=400,
             files={"file": ("bad.avif", b"invalid avif", "image/avif")})
        original_png = io.BytesIO()
        Image.new("RGB", (12, 8), (20, 100, 180)).save(original_png, "PNG")
        for path in ["/assets", "/assets?discussion_class_id=" + class_id]:
            call(path, "POST", who="teacher", expected=400,
                 files={"file": ("image.png", original_png.getvalue(), "image/png")})
        call("/storage/uploads", "POST", {"name": "image.webp", "size": 1}, expected=400)
        student_asset = call("/assets?discussion_class_id=" + class_id, "POST", who="student",
                             files={"file": ("boundary.txt", b"a" * (2*mib))})
        assert student_asset["size"] == 2*mib
        comment = call(comments, "POST", {"body": "Attachment", "images": [student_asset["id"]]}, "student")
        listed = call(comments, who="teacher")["items"]
        attachment = next(c for c in listed if c["id"] == comment["id"])["images"][0]
        assert attachment["size"] == 2*mib and attachment["media_type"] == "text/plain"
        session = call("/storage/uploads", "POST", dict(scope, name="in-flight.txt", size=2*mib), "student")
        assert session["mode"] == "s3"
        for disabled in ("feature", "archive"):
            try:
                if disabled == "feature":
                    call(course + "/features", "PATCH", {"discussion": False})
                    expected = 403
                else:
                    call(course + "/settings", "PATCH", {"name": "Attachment limit test", "archived": True})
                    expected = 400
                for path in ["/uploads", "/storage/uploads"]:
                    call(path, "POST", dict(scope, name="blocked.txt", size=3), "student", expected)
                call("/assets?discussion_class_id=" + class_id, "POST", who="student", expected=expected,
                     files={"file": ("blocked.txt", b"abc")})
                call(f"/storage/uploads/{session['id']}/parts/0", "POST", {}, "student", expected)
                finish(session, "student", expected=expected)
            finally:
                if disabled == "feature":
                    call(course + "/features", "PATCH", {"discussion": True})
                else:
                    call(course + "/settings", "PATCH", {"name": "Attachment limit test", "archived": False})
        print("Discussion attachment upload respects feature controls and archived classes.")
        teacher_asset = call("/assets", "POST", files={"file": ("question.txt", b"a" * (mib+1))})
        spec = {"type": "open", "prompt": "Explain", "points": 10,
                "attachment_max_mib": 1, "attachments": [{"id": teacher_asset["id"], "size": 1}]}
        call(course + "/questions", "POST", spec, expected=413)
        spec["attachment_max_mib"] = 2
        question = call(course + "/questions", "POST", spec)
        assert question["spec"]["attachments"][0]["size"] == mib+1
        call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": 1})
        call(f"/storage/uploads/{session['id']}/parts/0", "POST", {}, "student", 413)
        finish(session, "student", expected=413)
        call(comments, "POST", {"body": "Too large", "images": [student_asset["id"]]}, "student", 400)
        call(course + "/questions", "POST", spec, expected=413)
        call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": 20})
        assert call(comments, who="student")["attachment_max_bytes"] == 10*mib
        call(course + "/settings", "PATCH", {"name": "Attachment limit test", "attachment_max_mib": None})
        assert call(course, who="student")["attachment_max_mib"] is None
        assert call(comments, who="student")["attachment_max_bytes"] == 10*mib
        print("Attachment policies: inherited bounds, permissions, AVIF-only input, in-flight sessions, discussion and question references passed.")
    finally:
        if session:
            call("/storage/uploads/" + session["id"], "DELETE", who="student")
        call("/admin/security/policy", "PATCH", {"previous": policy, "policy": original}, "admin")


def main():
    for bucket in ["smartcourse-a", "smartcourse-b", "smartcourse-ui"]:
        s3.create_bucket(Bucket=bucket)
    for index, code in enumerate([301, 302, 303, 307, 308]):
        port = 19001 + index
        redirect_server(port, code, f"http://127.0.0.1:{port+1}")
    redirect_server(19006, 301, ENDPOINT, xml_endpoint=True)
    redirect_server(19007, 307, ENDPOINT, single_part_pages=True)
    for role, user in users.items():
        sql(f"INSERT INTO users(id,username,display_name,platform_role) VALUES('{user}','s3-{user}','S3 {role}','{role}');"
            f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{tokens[role]}','{user}',now()+interval '1 day');")
    assert call("/admin/storage", who="admin")["default_provider_id"] is None
    call("/admin/storage", who="teacher", expected=403)
    local_data = b"local storage before S3"
    local = call("/assets", "POST", who="teacher", files={"file": ("local.txt", local_data)})
    assert not stored(local).startswith("s3/")
    a = call("/admin/storage", "POST", config("S3 A", "smartcourse-a", "http://127.0.0.1:19001"), "admin")
    b = call("/admin/storage", "POST", config("S3 B", "smartcourse-b", ENDPOINT), "admin")
    for result in (a, b, call("/admin/storage", who="admin")):
        assert "secret_key" not in str(result) and "access_key" not in str(result)
    call("/admin/storage/" + a["id"], "PATCH", {"bucket": "other"}, "admin", expected=400)
    verify_provider_update_conflict(a)
    activate(a["id"])
    avatar_source = io.BytesIO()
    Image.new("RGBA", (512, 512), (35, 98, 185, 255)).save(avatar_source, "AVIF", quality=95)
    profile = call("/me/profile/avatar", "POST", who="student",
                   files={"file": ("avatar.avif", avatar_source.getvalue(), "image/avif")})
    avatar = {"id": profile["avatar_asset_id"]}
    assert stored(avatar).startswith("s3/" + a["id"] + "/")
    data = object_bytes(avatar, a["id"], "smartcourse-a")
    with Image.open(io.BytesIO(data)) as decoded:
        assert decoded.format == "AVIF" and decoded.size == (512, 512)
    response = call("/avatars/" + avatar["id"], who="teacher", raw=True)
    assert response.headers["Content-Type"] == "image/avif" and response.content == data
    assert call("/me", who="student")["user"]["avatar_asset_id"] == avatar["id"]
    call("/avatars/" + avatar["id"], who=None, expected=401)
    assert call("/me/profile/avatar", "DELETE", who="student")["avatar_asset_id"] is None
    call("/avatars/" + avatar["id"], who="teacher", expected=404)
    original_policy = call("/admin/security/policy", who="admin")
    policy = dict(original_policy, upload_max_mib=1, upload_extensions=["txt"], upload_roles=["teacher"])
    call("/admin/security/policy", "PATCH", {"previous": original_policy, "policy": policy}, "admin")
    restricted = None
    try:
        call("/storage/uploads", "POST", {"name": "too-large.txt", "size": 1048577}, expected=413)
        call("/storage/uploads", "POST", {"name": "blocked.png", "size": 100}, expected=400)
        call("/storage/uploads", "POST", {"name": "blocked.txt", "size": 3}, "admin", expected=403)
        call("/assets", "POST", files={"file": ("large.txt", b"x" * 1048577)}, expected=413)
        restricted = begin("restricted.txt", b"abc")
        assert restricted["mode"] == "s3"
        updated = dict(policy, upload_roles=["admin"])
        call("/admin/security/policy", "PATCH", {"previous": policy, "policy": updated}, "admin")
        policy = updated
        call(f"/storage/uploads/{restricted['id']}/parts/0", "POST", {}, expected=403)
        finish(restricted, expected=403)
        print("S3 upload policy: size, file type, role and existing upload restrictions verified")
    finally:
        call("/admin/security/policy", "PATCH", {"previous": policy, "policy": original_policy}, "admin")
        if restricted:
            call("/storage/uploads/" + restricted["id"], "DELETE")
    # Requests for the same session serialize on its row while sharing one database
    # connection each, even when the number of requests exceeds the pool size.
    concurrent = begin("concurrent.txt", b"abc")
    barrier = threading.Barrier(36)
    def check_status(_):
        barrier.wait(timeout=15)
        return call("/storage/uploads/" + concurrent["id"])["received"]
    with ThreadPoolExecutor(max_workers=36) as executor:
        assert list(executor.map(check_status, range(36))) == [[]] * 36
    call("/storage/uploads/" + concurrent["id"], "DELETE")
    content = b"a" * (16 * 1024 * 1024) + b"second-part"
    session = begin("multipart.txt", content)
    assert session["mode"] == "s3" and session["chunks"] == 2
    part(session, 0, content[:session["chunk_size"]])
    status = call("/storage/uploads/" + session["id"])
    assert status["received"] == [0]
    call("/storage/uploads/" + session["id"], who="student", expected=403)
    finish(session, expected=400)
    activate(b["id"])
    part(session, 1, content[session["chunk_size"]:])
    first = finish(session)
    assert finish(session)["id"] == first["id"]
    assert stored(first).startswith("s3/" + a["id"] + "/")
    download(first, content)
    assert {code for code, _ in redirects} == {301, 302, 303, 307, 308}
    assert {"GET", "HEAD", "POST", "PUT", "DELETE"} <= {method for _, method in redirects}
    # A real S3 service may paginate its multipart list below the requested size.
    paginated = call("/admin/storage", "POST",
                     config("Paged S3", "smartcourse-a", "http://127.0.0.1:19007"), "admin")
    activate(paginated["id"])
    paginated_content = b"p" * (32 * 1024 * 1024) + b"last"
    multi = begin("paged.txt", paginated_content)
    assert multi["chunks"] == 3
    for position in (0, 1):
        offset = position * multi["chunk_size"]
        part(multi, position, paginated_content[offset:offset+multi["chunk_size"]])
    list_queries.clear()
    signed_part = call(f"/storage/uploads/{multi['id']}/parts/2", "POST", {})["url"]
    assert list_queries == [("1", "")], list_queries
    signed_query = parse_qs(urlsplit(signed_part).query)
    assert "max-parts" not in signed_query and "part-number-marker" not in signed_query
    assert requests.put(signed_part, data=paginated_content[2*multi["chunk_size"]:], timeout=120).ok
    list_queries.clear()
    assert call("/storage/uploads/" + multi["id"])["received"] == [0, 1, 2]
    assert [marker for _, marker in list_queries] == ["0", "1", "2"], list_queries
    paginated_asset = finish(multi)
    download(paginated_asset, paginated_content)
    print("S3 multipart pagination: three pages read; signing needs one bounded listing")
    activate(b["id"])
    verify_attachment_limits()
    second_data = b"proxy upload to second provider"
    second = call("/assets", "POST", files={"file": ("proxy.txt", second_data)})
    assert stored(second).startswith("s3/" + b["id"] + "/")
    download(second, second_data)
    multipart_barrier = threading.Barrier(8)

    def upload_buffered(index):
        payload = f"parallel multipart {index}".encode()
        multipart_barrier.wait(timeout=30)
        asset = call("/assets", "POST", files={"file": (f"buffered-{index}.txt", payload)})
        return asset, payload

    with ThreadPoolExecutor(max_workers=8) as executor:
        buffered = list(executor.map(upload_buffered, range(8)))
    assert len({asset["id"] for asset, _ in buffered}) == 8
    for asset, payload in buffered:
        download(asset, payload)
    print("Concurrent buffered multipart and proxy part uploads preserve file contents.")

    signed = call("/assets/" + second["id"], raw=True, expected=307).headers["Location"]
    response = requests.get(signed, headers={"Range": "bytes=1-3"}, timeout=30)
    assert response.status_code == 206 and response.content == second_data[1:4]
    call("/storage/uploads", "POST", {"name": "forbidden.txt", "size": 3}, "student", expected=403)
    buffer = io.BytesIO()
    Image.new("RGB", (12, 8), (20, 100, 180)).save(buffer, format="AVIF", quality=95)
    png = buffer.getvalue()
    image_session = begin("student.avif", png, "student")
    part(image_session, 0, png, "student", direct=False)
    image = finish(image_session, "student")
    assert image["media_type"] == "image/avif" and image["metadata"]["width"] == 12
    # Parallel image completions must not require a second database connection.
    call("/admin/runtime-settings", "PATCH", {"values": {"IMAGE_CONCURRENCY": 2}}, "admin")
    sessions = [begin(f"parallel-{i}.avif", png, "student") for i in range(32)]
    upload_barrier = threading.Barrier(len(sessions))

    def upload_image_part(upload):
        upload_barrier.wait(timeout=30)
        part(upload, 0, png, "student", direct=False)

    with ThreadPoolExecutor(max_workers=len(sessions)) as executor:
        pending_uploads = [executor.submit(upload_image_part, upload) for upload in sessions]
        assert call("/me", who="student")["user"]["username"]
        for pending in pending_uploads:
            pending.result(timeout=120)

    completion_barrier = threading.Barrier(len(sessions))

    def complete_image(upload):
        completion_barrier.wait(timeout=30)
        return finish(upload, "student")

    with ThreadPoolExecutor(max_workers=len(sessions)) as executor:
        completed = list(executor.map(complete_image, sessions))
    assert len({item["id"] for item in completed}) == len(sessions)
    assert all(item["media_type"] == "image/avif" for item in completed)
    call("/admin/runtime-settings", "PATCH", {"reset": ["IMAGE_CONCURRENCY"]}, "admin")
    result = call("/assets/" + image["id"], who="student", raw=True)
    assert result.content == png and result.content[4:12] == b"ftypavif"
    invalid = begin("bad.avif", b"not an image", "student")
    part(invalid, 0, b"not an image", "student")
    finish(invalid, "student", expected=422)
    call("/storage/uploads/" + invalid["id"], "DELETE", who="student")
    pdf = pathlib.Path("frontend/tests/fixtures/pdfjs-preview-sample.pdf").read_bytes()
    pdf_session = begin("preview.pdf", pdf)
    part(pdf_session, 0, pdf)
    pdf_asset = finish(pdf_session)
    result = call("/assets/" + pdf_asset["id"] + "/preview?proxy=1", raw=True)
    assert result.content == pdf
    call("/assets/" + first["id"], who=None, expected=401)
    # An incomplete session whose multipart upload was removed externally must
    # return 404 so the browser can start again.
    expired = begin("expired.txt", b"expired")
    upload_id = sql(f"SELECT multipart_id FROM storage_uploads WHERE id='{expired['id']}'")
    key = "course/" + expired["id"] + ".txt"
    s3.abort_multipart_upload(Bucket="smartcourse-b", Key=key, UploadId=upload_id)
    call("/storage/uploads/" + expired["id"], expected=404)
    call("/storage/uploads/" + expired["id"], "DELETE")
    # Saved retention settings apply to both direct and server-side upload sessions.
    call("/admin/runtime-settings", "PATCH", {"values": {"UPLOAD_SESSION_RETENTION_HOURS": 1}}, "admin")
    stale = begin("stale-runtime.txt", b"old upload")
    unavailable_provider, unavailable_session = str(uuid.uuid4()), str(uuid.uuid4())
    sql(f"""
        BEGIN;
        INSERT INTO storage_providers(id,name,endpoint,bucket,region,key_prefix,path_style,access_key,secret_key,session_token,direct_upload,direct_download,student_direct_download)
        SELECT '{unavailable_provider}','Unavailable cleanup fixture','http://127.0.0.1:1',bucket,region,key_prefix,path_style,access_key,secret_key,session_token,direct_upload,direct_download,student_direct_download
        FROM storage_providers WHERE id='{b["id"]}';
        INSERT INTO storage_uploads(id,owner_id,storage_path,multipart_id,name,size,updated_at)
        VALUES('{unavailable_session}','{users["teacher"]}','s3/{unavailable_provider}/{unavailable_session}.txt',
               'unavailable','unavailable.txt',3,now()-interval '3 hours');
        UPDATE storage_uploads SET updated_at=now()-interval '2 hours' WHERE id='{stale["id"]}';
        COMMIT;
    """)
    try:
        wait_for("configured S3 upload session retention",
                 lambda: sql(f"SELECT count(*) FROM storage_uploads WHERE id='{stale['id']}'") == "0", timeout=100)
        assert sql(f"SELECT (cleanup_retry_at>now())::text FROM storage_uploads WHERE id='{unavailable_session}'") == "true"
        print("Unavailable provider cleanup is deferred without blocking healthy upload expiry.")
    finally:
        sql(f"DELETE FROM storage_uploads WHERE id='{unavailable_session}';"
            f"DELETE FROM storage_providers WHERE id='{unavailable_provider}';")
    # The API and media worker intentionally have different local storage roots.
    activate(None)
    abandoned = call("/uploads", "POST", {"name": "abandoned.txt", "size": 3})
    call(f"/uploads/{abandoned['id']}/chunks/0", "PUT", data=b"abc",
         headers={"Content-Type": "application/octet-stream"})
    abandoned_work = pathlib.Path(os.environ["STORAGE_PATH"]) / "upload-work" / abandoned["id"]
    assert abandoned_work.is_dir()
    (abandoned_work / "untracked.part").write_bytes(b"interrupted write")
    # Simulate interruption after publishing the local file, before committing
    # the asset row. The media worker cannot access this API-local file.
    abandoned_final = abandoned_work.parent.parent / (abandoned["id"] + ".txt")
    abandoned_final.write_bytes(b"abc")
    (abandoned_work / "local-destination").write_text(abandoned_final.name, encoding="utf-8")
    sql(f"UPDATE uploads SET updated_at=now()-interval '2 hours' WHERE id='{abandoned['id']}'")
    wait_for("abandoned API upload workspace cleanup",
             lambda: not abandoned_work.exists(), timeout=150)
    assert sql(f"SELECT count(*) FROM uploads WHERE id='{abandoned['id']}'") == "0"
    assert not abandoned_final.exists()
    activate(b["id"])
    call("/admin/runtime-settings", "PATCH", {"reset": ["UPLOAD_SESSION_RETENTION_HOURS"]}, "admin")
    # Legacy server-side multipart uploads retain their original S3 destination.
    call("/admin/storage/" + b["id"], "PATCH", {"direct_upload": False}, "admin")
    assert begin("legacy.txt", b"abc")["mode"] == "proxy"
    legacy_data = b"b" * (16 * 1024 * 1024) + b"legacy"
    for endpoint in ("/uploads", "/storage/uploads"):
        assert call(endpoint, "POST", {"name": "empty.txt", "size": 0}, expected=400)["error"] == "文件不能为空"
        assert call(endpoint, "POST", {"name": "invalid.txt", "size": -1}, expected=400)["error"] == "文件大小无效"
    assert call("/assets", "POST", files={"file": ("empty.txt", b"")}, expected=400)["error"] == "文件不能为空"
    legacy = call("/uploads", "POST", {"name": "legacy.txt", "size": len(legacy_data)})
    for position in range(legacy["chunks"]):
        offset = position * legacy["chunk_size"]
        call(f"/uploads/{legacy['id']}/chunks/{position}", "PUT",
             data=legacy_data[offset:offset+legacy["chunk_size"]],
             headers={"Content-Type": "application/octet-stream"})
    legacy_work = pathlib.Path(os.environ["STORAGE_PATH"]) / "upload-work" / legacy["id"]
    assert legacy_work.is_dir()
    next(legacy_work.glob("0-*.part")).unlink()
    next(legacy_work.glob("2-*.part")).write_bytes(b"")
    call(f"/uploads/{legacy['id']}/complete", "POST", {}, expected=409)
    assert call(f"/uploads/{legacy['id']}")["received"] == [1]
    for position in (0, 2):
        offset = position * legacy["chunk_size"]
        call(f"/uploads/{legacy['id']}/chunks/{position}", "PUT",
             data=legacy_data[offset:offset+legacy["chunk_size"]],
             headers={"Content-Type": "application/octet-stream"})
    (legacy_work / "assembled.txt").write_bytes(b"incomplete previous assembly")
    (legacy_work / "untracked.part").write_bytes(b"interrupted write")
    activate(None)
    legacy_asset = call(f"/uploads/{legacy['id']}/complete", "POST", {})
    assert not legacy_work.exists()
    assert stored(legacy_asset).startswith("s3/" + b["id"] + "/")
    download(legacy_asset, legacy_data)
    call("/admin/storage/" + b["id"], "PATCH", {"direct_upload": True}, "admin")
    test_worker(b)
    # Same bytes on one provider share a physical object, while equal content
    # on an independent provider retains that provider's storage and routing.
    activate(b["id"])
    duplicate_data = ("s3-dedup-" + uuid.uuid4().hex).encode()
    duplicate1 = upload_bytes("dedup-first.txt", duplicate_data)
    duplicate2 = upload_bytes("dedup-second.txt", duplicate_data)
    wait_for("S3 same-owner content deduplication",
             lambda: stored(duplicate1) == stored(duplicate2), timeout=180)
    download(duplicate1, duplicate_data)
    download(duplicate2, duplicate_data)
    usage = next(row for row in call("/admin/storage", who="admin")["providers"] if row["id"] == b["id"])
    assert usage["logical_bytes"] - usage["stored_bytes"] >= len(duplicate_data), usage
    activate(a["id"])
    independent = upload_bytes("dedup-other-provider.txt", duplicate_data)
    assert stored(independent).startswith("s3/" + a["id"] + "/")
    download(independent, duplicate_data)
    print("S3 deduplication: independent asset downloads, provider isolation and capacity verified")
    activate(None)
    download(local, local_data, direct=False)
    download(first, content)
    download(second, second_data)
    assert call("/storage/uploads", "POST", {"name":"local.txt","size":3})["mode"] == "proxy"
    first_key = "course/" + stored(first).split("/", 2)[2]
    second_key = "course/" + stored(second).split("/", 2)[2]
    assert s3.get_object(Bucket="smartcourse-a", Key=first_key)["Body"].read() == content
    assert s3.get_object(Bucket="smartcourse-b", Key=second_key)["Body"].read() == second_data
    # The worker must eventually delete rejected image uploads from the actual bucket.
    invalid_key = "course/" + invalid["id"] + ".avif"
    wait_for("cancelled object deletion", lambda: missing_object("smartcourse-b", invalid_key), timeout=90)
    print("S3 integration: concurrent sessions, multipart, redirects, provider switching, authorization, HEAD, Range, image validation and object deletion passed.")


try:
    main()
finally:
    for server in servers:
        server.shutdown()
        server.server_close()
