"""Real S3 integration: redirects, provider routing, multipart and access."""
import io
import os
import pathlib
import subprocess
import threading
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlsplit

import boto3
import requests
from PIL import Image
from botocore.config import Config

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
servers = []


def sql(statement):
    return subprocess.run(["psql", DB, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", statement],
                          text=True, check=True, capture_output=True).stdout.strip()


def redirect_server(port, code, destination, xml_endpoint=False):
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
                self.send_header("Location", destination + urlsplit(self.path).path)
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
    result = call(path + "?proxy=1", raw=True)
    assert result.content == data
    result = call(path + "?proxy=1", raw=True, expected=206, headers={"Range": "bytes=1-3"})
    assert result.content == data[1:4]


def main():
    for bucket in ["smartcourse-a", "smartcourse-b", "smartcourse-ui"]:
        s3.create_bucket(Bucket=bucket)
    for index, code in enumerate([301, 302, 303, 307, 308]):
        port = 19001 + index
        redirect_server(port, code, f"http://127.0.0.1:{port+1}")
    redirect_server(19006, 301, ENDPOINT, xml_endpoint=True)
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
    activate(a["id"])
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
    second_data = b"proxy upload to second provider"
    second = call("/assets", "POST", files={"file": ("proxy.txt", second_data)})
    assert stored(second).startswith("s3/" + b["id"] + "/")
    download(second, second_data)
    signed = call("/assets/" + second["id"], raw=True, expected=307).headers["Location"]
    response = requests.get(signed, headers={"Range": "bytes=1-3"}, timeout=30)
    assert response.status_code == 206 and response.content == second_data[1:4]
    call("/storage/uploads", "POST", {"name": "forbidden.txt", "size": 3}, "student", expected=403)
    buffer = io.BytesIO()
    Image.new("RGB", (12, 8), (20, 100, 180)).save(buffer, format="PNG")
    png = buffer.getvalue()
    image_session = begin("student.png", png, "student")
    part(image_session, 0, png, "student", direct=False)
    image = finish(image_session, "student")
    assert image["media_type"] == "image/webp" and image["metadata"]["width"] == 12
    result = call("/assets/" + image["id"], who="student", raw=True)
    assert result.content[:4] == b"RIFF" and result.content[8:12] == b"WEBP"
    invalid = begin("bad.png", b"not an image", "student")
    part(invalid, 0, b"not an image", "student")
    finish(invalid, "student", expected=400)
    call("/storage/uploads/" + invalid["id"], "DELETE", who="student")
    pdf = pathlib.Path("frontend/tests/fixtures/pdfjs-preview-sample.pdf").read_bytes()
    pdf_session = begin("preview.pdf", pdf)
    part(pdf_session, 0, pdf)
    pdf_asset = finish(pdf_session)
    result = call("/assets/" + pdf_asset["id"] + "/preview?proxy=1", raw=True)
    assert result.content == pdf
    call("/assets/" + first["id"], who=None, expected=401)
    activate(None)
    download(local, local_data, direct=False)
    download(first, content)
    download(second, second_data)
    assert call("/storage/uploads", "POST", {"name":"local.txt","size":3})["mode"] == "proxy"
    first_key = "course/" + stored(first).split("/", 2)[2]
    second_key = "course/" + stored(second).split("/", 2)[2]
    assert s3.get_object(Bucket="smartcourse-a", Key=first_key)["Body"].read() == content
    assert s3.get_object(Bucket="smartcourse-b", Key=second_key)["Body"].read() == second_data
    print("S3 integration: multipart, redirects, provider switching, authorization, Range and image validation passed.")


try:
    main()
finally:
    for server in servers:
        server.shutdown()
        server.server_close()
