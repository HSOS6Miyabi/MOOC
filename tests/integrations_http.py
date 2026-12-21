"""Integration credentials, REST authorization and MCP over actual HTTP/PostgreSQL."""
import base64
import hashlib
import http.client
import json
import os
from pathlib import Path
import subprocess
import sys
import urllib.error
import urllib.parse
import urllib.request
import uuid

ROOT = (sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:18303") + "/api/v1"
ORIGIN = "http://localhost:5173"
DATABASE = os.environ["DATABASE_URL"]
checks = 0


def check(condition, label):
    global checks
    assert condition, label
    checks += 1
    print("PASS", label, flush=True)


def sql(statement):
    return subprocess.check_output(
        ["psql", DATABASE, "-v", "ON_ERROR_STOP=1", "-Atq"],
        input=statement, text=True,
    ).strip()


def request(method, path, expected, *, cookie=None, token=None, data=None, origin=None, raw=None, extra_headers=None, decode_json=True):
    headers = {"Accept": "application/json, text/event-stream"}
    headers.update(extra_headers or {})
    if cookie:
        headers["Cookie"] = "smartcourse_session=" + cookie
    if token:
        headers["Authorization"] = "Bearer " + token
    if origin:
        headers["Origin"] = origin
    if data is not None:
        headers["Content-Type"] = "application/json"
        raw = json.dumps(data).encode()
    if raw is not None:
        headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(ROOT + path, data=raw, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(req, timeout=20)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        content = response.read()
        check(response.status == expected, f"{method} {path}: expected {expected}, received {response.status}")
        return (json.loads(content) if content else None) if decode_json else content


def split_cookie_request(method, path, expected, cookie, data=None):
    parsed = urllib.parse.urlsplit(ROOT + path)
    connection_type = http.client.HTTPSConnection if parsed.scheme == "https" else http.client.HTTPConnection
    connection = connection_type(parsed.hostname, parsed.port, timeout=20)
    try:
        connection.putrequest(method, parsed.path + ("?" + parsed.query if parsed.query else ""))
        connection.putheader("Origin", ORIGIN)
        connection.putheader("Cookie", "theme=light")
        connection.putheader("Cookie", "smartcourse_session=" + cookie)
        if data is not None:
            raw = json.dumps(data).encode()
            connection.putheader("Content-Type", "application/json")
            connection.putheader("Content-Length", str(len(raw)))
            connection.endheaders(raw)
        else:
            connection.endheaders()
        response = connection.getresponse()
        content = response.read()
        check(response.status == expected, f"{method} {path} with split cookies: expected {expected}, received {response.status}")
        return json.loads(content) if content else None
    finally:
        connection.close()


def rpc(token, method, params=None, expected=200):
    return request("POST", "/mcp", expected, token=token, data={
        "jsonrpc": "2.0", "id": 1, "method": method, "params": params or {},
    })


def modern_rpc(token, method, params=None, expected=200, version="2026-07-28", overrides=None):
    params = dict(params or {})
    params["_meta"] = {
        "io.modelcontextprotocol/protocolVersion": version,
        "io.modelcontextprotocol/clientInfo": {"name":"integration-test","version":"1"},
        "io.modelcontextprotocol/clientCapabilities": {},
    }
    headers = {"MCP-Protocol-Version":version,"Mcp-Method":method}
    if method == "tools/call":
        headers["Mcp-Name"] = params["name"]
    elif method == "resources/read":
        headers["Mcp-Name"] = params["uri"]
    headers.update(overrides or {})
    return request("POST", "/mcp", expected, token=token, extra_headers=headers,
                   data={"jsonrpc":"2.0","id":2,"method":method,"params":params})


def call(token, name, arguments, expected=200):
    result = rpc(token, "tools/call", {"name": name, "arguments": arguments})["result"]
    value = result["structuredContent"]
    check(value["status"] == expected, f"{name}: expected {expected}, received {value['status']}")
    check(result["isError"] == (expected >= 400), name + " error flag")
    check(json.loads(result["content"][0]["text"]) == value, name + " consistent tool response")
    return value["data"]


def issue(cookie, name="test"):
    return request("POST", "/integrations/tokens", 201, cookie=cookie,
                   origin=ORIGIN, data={"name": name, "days": 1})


def operations(spec):
    return {op["operationId"] for methods in spec["paths"].values() for op in methods.values()}


def verify_image_upgrade(teacher, teacher_cookie, student_cookie, admin_cookie,
                         teacher_token, classroom, collection_id, storage):
    # Use the same bytes a previously deployed WebP encoder stored.
    brand_data = base64.b64decode("UklGRh4AAABXRUJQVlA4TBEAAAAvH8AHAAdQpl40r/+BiOh/AAA=")
    avatar_data = base64.b64decode(
        "UklGRi4AAABXRUJQVlA4TCIAAAAv/8F/AAdQpl40r/8BgUCyv/cMRfQ/4z//+c9//vOf//wf"
    )
    brand_value = "data:image/webp;base64," + base64.b64encode(brand_data).decode()
    photo_id, avatar_id = [str(uuid.uuid4()) for _ in range(2)]
    photo_path, avatar_path = storage / (photo_id + ".webp"), storage / (avatar_id + ".webp")
    old_runtime = sql("SELECT value::text FROM system_settings WHERE key='runtime'")
    old_security = sql("SELECT value::text FROM system_settings WHERE key='security'")
    item_id = question_id = comment_id = None

    def replace_settings(key, value):
        if not value:
            sql(f"DELETE FROM system_settings WHERE key='{key}'")
            return
        encoded = value.replace("'", "''")
        sql(f"INSERT INTO system_settings(key,value) VALUES('{key}','{encoded}'::jsonb) "
            "ON CONFLICT(key) DO UPDATE SET value=EXCLUDED.value")

    def image_response(path, expected, cookie=None):
        headers = {"Cookie":"smartcourse_session="+cookie} if cookie else {}
        with urllib.request.urlopen(urllib.request.Request(ROOT+path, headers=headers), timeout=20) as response:
            check(response.headers.get_content_type() == "image/webp", "stored WebP response MIME")
            check(response.read() == expected, "stored WebP bytes preserved")

    try:
        runtime = json.loads(old_runtime or "{}")
        runtime.update(SITE_LOGO=brand_value, SITE_FAVICON=brand_value)
        replace_settings("runtime", json.dumps(runtime))
        branding = request("GET", "/auth/branding", 200)
        for name in ("logo", "favicon"):
            check(branding[name+"_mime_type"] == "image/webp", name + " preserves stored media type")
            url = branding[name+"_url"]
            check(url.startswith("/api/v1/auth/branding/"), name + " remains available")
            image_response(url.removeprefix("/api/v1"), brand_data)
        server = rpc(teacher_token, "initialize", {
            "protocolVersion":"2025-11-25","capabilities":{},
            "clientInfo":{"name":"upgrade-test","version":"1"}
        })["result"]["serverInfo"]
        check(server["icons"][0]["mimeType"] == "image/webp", "MCP advertises the actual logo media type")

        security = json.loads(old_security or "{}")
        security["upload_extensions"] = ["pdf", "jpg", "jpeg", "png", "webp"]
        replace_settings("security", json.dumps(security))
        policy = request("GET", "/admin/security/policy", 200, cookie=admin_cookie)
        check(policy["upload_extensions"] == ["pdf", "avif"], "stored upload policy preserves image permission")
        request("POST", "/storage/uploads", 200, cookie=teacher_cookie, data={"name":"new.avif","size":100})
        request("POST", "/storage/uploads", 400, cookie=teacher_cookie, data={"name":"new.webp","size":100})
        updated = dict(policy, upload_max_mib=policy["upload_max_mib"]-1 if policy["upload_max_mib"]>1 else 2)
        check(request("PATCH", "/admin/security/policy", 200, cookie=admin_cookie,
                      data={"previous":policy,"policy":updated}) == updated,
              "administrator can edit an upgraded upload policy")
        security["upload_extensions"] = ["pdf"]
        replace_settings("security", json.dumps(security))
        request("POST", "/storage/uploads", 400, cookie=teacher_cookie, data={"name":"new.avif","size":100})
        replace_settings("security", old_security)

        photo_path.write_bytes(brand_data)
        avatar_path.write_bytes(avatar_data)
        sql(f"""
            INSERT INTO assets(id,owner_id,name,path,media_type,size,metadata) VALUES
                ('{photo_id}','{teacher}','existing.webp','{photo_id}.webp','image/webp',{len(brand_data)},'{{"width":32,"height":32}}'),
                ('{avatar_id}','{teacher}','avatar.webp','{avatar_id}.webp','image/webp',{len(avatar_data)},'{{"width":512,"height":512,"purpose":"user_avatar"}}');
            UPDATE users SET avatar_asset_id='{avatar_id}' WHERE id='{teacher}';
        """)
        image_response("/avatars/"+avatar_id, avatar_data, student_cookie)
        request("GET", "/avatars/"+avatar_id, 401)
        item_path = "/collections/"+collection_id+"/items"
        item = {"title":"Existing course image","kind":"content",
                "body_markdown":f"![Existing image](/api/v1/assets/{photo_id})"}
        item_id = request("POST", item_path, 200, cookie=teacher_cookie, data=item)["id"]
        item["title"] = "Updated course image"
        request("PATCH", item_path+"/"+item_id, 200, cookie=teacher_cookie, data=item)
        check(sql(f"SELECT count(*) FROM item_images WHERE item_id='{item_id}' AND asset_id='{photo_id}'") == "1",
              "course edit preserves existing WebP reference")

        question_path = "/classes/"+classroom+"/questions"
        question = {"type":"open","prompt":"Existing image","attachments":[{"id":photo_id}]}
        question_id = request("POST", question_path, 200, cookie=teacher_cookie, data=question)["id"]
        question["prompt"] = "Updated existing image"
        request("PATCH", question_path+"/"+question_id, 200, cookie=teacher_cookie, data=question)
        check(sql(f"SELECT spec->'attachments'->0->>'media_type' FROM question_bank WHERE id='{question_id}'") == "image/webp",
              "question edit preserves existing WebP reference")

        comment_path = "/classes/"+classroom+"/comments"
        comment = {"body":"Existing discussion image","images":[photo_id]}
        comment_id = request("POST", comment_path, 200, cookie=teacher_cookie, data=comment)["id"]
        comment["body"] = "Updated discussion image"
        request("PATCH", comment_path+"/"+comment_id, 200, cookie=teacher_cookie, data=comment)
        check(sql(f"SELECT count(*) FROM comment_images WHERE comment_id='{comment_id}' AND asset_id='{photo_id}'") == "1",
              "discussion edit preserves existing WebP reference")
    finally:
        replace_settings("runtime", old_runtime)
        replace_settings("security", old_security)
        if comment_id:
            sql(f"DELETE FROM comment_images WHERE comment_id='{comment_id}'; DELETE FROM comments WHERE id='{comment_id}';")
        if question_id:
            sql(f"DELETE FROM question_bank WHERE id='{question_id}';")
        if item_id:
            sql(f"DELETE FROM item_revision_images WHERE item_id='{item_id}'; DELETE FROM item_images WHERE item_id='{item_id}'; "
                f"DELETE FROM item_revisions WHERE item_id='{item_id}'; DELETE FROM items WHERE id='{item_id}';")
        sql(f"UPDATE users SET avatar_asset_id=NULL WHERE id='{teacher}' AND avatar_asset_id='{avatar_id}';"
            f"DELETE FROM assets WHERE id IN ('{photo_id}','{avatar_id}');")
        photo_path.unlink(missing_ok=True)
        avatar_path.unlink(missing_ok=True)


def verify_legacy_question_attachments(owner, classroom, teacher_cookie, student_cookie):
    assessment_asset, bank_asset, private_asset = [str(uuid.uuid4()) for _ in range(3)]
    bad_exam, good_exam, bad_bank, good_bank = [str(uuid.uuid4()) for _ in range(4)]
    created = []
    asset_ids = ",".join(f"'{asset}'" for asset in (assessment_asset, bank_asset, private_asset))
    bank_path = "/classes/" + classroom + "/questions"
    sql(f"""
        INSERT INTO assets(id,owner_id,name,path,media_type,size,state)
        SELECT id,'{owner}','historic.txt',id::text||'.txt','text/plain',10,'ready'
        FROM unnest(ARRAY[{asset_ids}]::uuid[]) AS x(id);
        INSERT INTO assessments(id,class_id,title,mode,questions) VALUES
            ('{bad_exam}','{classroom}','Legacy malformed assessment','homework','{{}}'),
            ('{good_exam}','{classroom}','Legacy assessment attachment','homework',
             jsonb_build_array(jsonb_build_object('id','old','type','open','prompt','Legacy question',
              'attachments',jsonb_build_array(jsonb_build_object('id','{assessment_asset}')))));
        INSERT INTO question_bank(id,class_id,spec) VALUES
            ('{bad_bank}','{classroom}','{{"attachments":null}}'),
            ('{good_bank}','{classroom}',jsonb_build_object('id','{good_bank}','type','open','prompt','Legacy bank question',
             'attachments',jsonb_build_array(jsonb_build_object('id','{bank_asset}'))));
    """)
    try:
        for asset in (assessment_asset, bank_asset):
            path = "/assets/" + asset + "/metadata"
            request("GET", path, 200, cookie=teacher_cookie)
            request("GET", path, 403, cookie=student_cookie)
            result = request("POST", bank_path, 200, cookie=teacher_cookie,
                             data={"type":"open","prompt":"Reuse historical attachment",
                                   "attachments":[{"id":asset}]})
            created.append(result["id"])
            check(result["spec"]["attachments"][0]["id"] == asset,
                  "historical malformed JSON does not prevent authorized attachment reuse")
        request("GET", "/assets/" + private_asset + "/metadata", 403, cookie=teacher_cookie)
        request("POST", bank_path, 403, cookie=teacher_cookie,
                data={"type":"open","prompt":"Unrelated attachment","attachments":[{"id":private_asset}]})
    finally:
        all_bank = ",".join(f"'{value}'" for value in (bad_bank, good_bank, *created))
        sql(f"DELETE FROM question_bank WHERE id IN ({all_bank});"
            f"DELETE FROM assessments WHERE id IN ('{bad_exam}','{good_exam}');"
            f"DELETE FROM assets WHERE id IN ({asset_ids});")


def main():
    suffix = uuid.uuid4().hex
    teacher, student, outsider = [str(uuid.uuid4()) for _ in range(3)]
    teacher_cookie, student_cookie, outsider_cookie = [uuid.uuid4().hex for _ in range(3)]
    admin_cookie = uuid.uuid4().hex
    other_class = str(uuid.uuid4())
    secure_assessment, secure_policy = [str(uuid.uuid4()) for _ in range(2)]
    sql(f"""
        INSERT INTO users(id,username,display_name,platform_role) VALUES
          ('{teacher}','int-teacher-{suffix}','Integration teacher','teacher'),
          ('{student}','int-student-{suffix}','Integration student','student'),
          ('{outsider}','int-outsider-{suffix}','Integration outsider','teacher');
        INSERT INTO sessions(token,user_id,expires_at) VALUES
          ('{teacher_cookie}','{teacher}',now()+interval '1 hour'),
          ('{student_cookie}','{student}',now()+interval '1 hour'),
          ('{outsider_cookie}','{outsider}',now()+interval '1 hour');
        INSERT INTO sessions(token,user_id,expires_at)
          SELECT '{admin_cookie}',id,now()+interval '1 hour' FROM users WHERE username='admin';
        INSERT INTO classes(id,owner_id,name) VALUES ('{other_class}','{outsider}','Unrelated class');
        INSERT INTO members(class_id,user_id,role) VALUES ('{other_class}','{outsider}','teacher');
    """)
    admin_token_id = None
    try:
        request("GET", "/openapi.json", 401)
        request("GET", "/openapi.json", 403, cookie=student_cookie)
        for cookie, expected in ((student_cookie, False), (teacher_cookie, True), (admin_cookie, True)):
            modules = request("GET", "/features", 200, cookie=cookie)["modules"]
            check(("integrations" in {module["id"] for module in modules}) == expected,
                  "integration feature discovery follows platform role")
        request("GET", "/integrations/tokens", 403, cookie=student_cookie)
        request("POST", "/integrations/tokens", 403, cookie=student_cookie, data={"name":"denied"})
        request("POST", "/mcp", 403, cookie=student_cookie, data={"jsonrpc":"2.0","id":1,"method":"tools/list"})
        request("GET", "/classes", 200, cookie=student_cookie)
        request("POST", "/integrations/tokens", 403, cookie=teacher_cookie,
                origin="https://untrusted.invalid", data={"name":"denied"})
        request("POST", "/integrations/tokens", 400, cookie=teacher_cookie, data={"name":"", "days":0})
        request("POST", "/integrations/tokens", 400, cookie=teacher_cookie, data={"name":"invalid", "days":"30"})
        teacher_key = issue(teacher_cookie)
        teacher_token = teacher_key["token"]
        teacher_key_id = teacher_key["id"]
        admin_key = issue(admin_cookie)
        admin_token_id, admin_token = admin_key["id"], admin_key["token"]
        check(sql(f"SELECT token_hash FROM integration_tokens WHERE id='{teacher_key_id}'") ==
              hashlib.sha256(teacher_token.encode()).hexdigest(), "token stored only as digest")
        tokens = request("GET", "/integrations/tokens", 200, cookie=teacher_cookie)
        check(teacher_token not in json.dumps(tokens) and "token_hash" not in json.dumps(tokens), "token list does not expose secrets")
        request("DELETE", "/integrations/tokens/" + teacher_key_id, 404, cookie=outsider_cookie)
        request("POST", "/integrations/tokens", 403, token=teacher_token, data={"name":"nested"})
        request("GET", "/admin/users", 403, token=teacher_token)
        request("HEAD", "/classes", 200, token=teacher_token)
        request("HEAD", "/admin/users", 403, token=teacher_token)
        request("HEAD", "/admin/users", 200, token=admin_token)
        request("GET", "/admin/users", 200, token=admin_token)
        request("GET", "/admin/runtime-settings", 200, token=admin_token)
        request("GET", "/admin/runtime-settings", 403, token=teacher_token)
        teacher_spec = request("GET", "/openapi.json", 200, token=teacher_token)
        admin_spec = request("GET", "/openapi.json", 200, token=admin_token)
        check(not any(path.startswith("/admin/") for path in teacher_spec["paths"]), "teacher specification excludes system administration")
        check("/admin/users" in admin_spec["paths"], "administrator specification includes system administration")
        check(len(operations(admin_spec)) > 100, "complete business operation catalog")
        check(teacher_spec["paths"]["/classes"]["post"]["requestBody"]["content"]["application/json"]["schema"]["required"] == ["name"], "typed creation parameters")
        request("POST", "/mcp", 403, token=teacher_token, origin="https://untrusted.invalid", data={"jsonrpc":"2.0","id":1,"method":"tools/list"})
        init = rpc(teacher_token, "initialize", {"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"integration-test","version":"1"}})
        check(init["result"]["protocolVersion"] == "2025-11-25", "MCP version negotiation")
        request("POST", "/mcp", 202, token=teacher_token, data={"jsonrpc":"2.0","method":"notifications/initialized"})
        tools = rpc(teacher_token, "tools/list")["result"]["tools"]
        names = {t["name"] for t in tools}
        check("get_classes" in names and "post_classes" in names and not any("admin_" in n for n in names), "teacher MCP tool discovery")
        check(len(names) == len(tools), "unique MCP names")
        check("get_me_profile" in names and "patch_me_profile" in names, "profile tools are discoverable")
        check(call(teacher_token, "get_me_profile", {})["id"] == teacher, "personal profile is scoped to the caller")
        check(call(teacher_token, "patch_me_profile", {"body":{"bio":"Integration review"}})["bio"] == "Integration review", "personal profile can be edited")
        call(teacher_token, "get_admin_users_user_profile", {"path":{"user":student}}, 403)
        check(call(admin_token, "get_admin_users_user_profile", {"path":{"user":student}})["id"] == student, "administrator can inspect profiles")
        check(call(admin_token, "patch_admin_users_user_profile", {"path":{"user":student},"body":{"department":"Integration department"}})["department"] == "Integration department", "administrator can edit institutional fields")
        call(admin_token, "get_admin_collections", {})
        request("GET", "/me/profile", 200, cookie=student_cookie)
        call(teacher_token, "post_classes", {"body":{"name":123}}, 400)
        call(teacher_token, "post_classes", {"body":{"name":"Invalid","archived":"false"},"unexpected":True}, 400)
        check("get_classes_id_members" not in names, "unavailable class management hidden from new teacher")
        check("x-smartcourse-guide" in teacher_spec, "OpenAPI includes AI workflow guide")
        modern = modern_rpc(teacher_token, "server/discover")["result"]
        check("2026-07-28" in modern["supportedVersions"] and modern["resultType"] == "complete", "modern MCP discovery")
        check({t["name"] for t in modern_rpc(teacher_token, "tools/list")["result"]["tools"]} == names, "modern and legacy discovery agree")
        check(modern_rpc(teacher_token, "ping", expected=400, version="2027-01-01")["error"]["code"] == -32022, "unsupported version error")
        check(modern_rpc(teacher_token, "tools/list", expected=400, overrides={"Mcp-Method":"ping"})["error"]["code"] == -32020, "header mismatch rejected")
        check(modern_rpc(teacher_token, "tools/call", {"name":"get_classes"}, expected=400, overrides={"Mcp-Name":"get_admin_users"})["error"]["code"] == -32020, "tool name header mismatch rejected")
        check(modern_rpc(teacher_token, "tools/call", {"name":"get_classes"})["result"]["structuredContent"]["status"] == 200, "modern MCP tool invocation")
        check({t["name"] for t in rpc(admin_token, "tools/list")["result"]["tools"]} > names, "administrator tools include teacher operations")
        guide = rpc(teacher_token, "resources/read", {"uri":"smartcourse://guide"})["result"]["contents"][0]
        check("Workflows" in guide["text"], "AI-readable workflow guide")
        schema = rpc(teacher_token, "resources/read", {"uri":"smartcourse://openapi"})["result"]["contents"][0]
        check(operations(json.loads(schema["text"])) == operations(teacher_spec), "MCP and OpenAPI share operation catalog")
        sql(f"UPDATE integration_tokens SET read_only=true WHERE id='{teacher_key_id}'")
        try:
            readonly = request("GET", "/openapi.json", 200, token=teacher_token)
            check(readonly["x-smartcourse-access"]["read_only"], "read-only credential is identified")
            check(all(set(methods) <= {"get", "head"} for methods in readonly["paths"].values()),
                  "read-only OpenAPI excludes write operations")
            readonly_tools = rpc(teacher_token, "tools/list")["result"]["tools"]
            check(readonly_tools and all(tool["annotations"]["readOnlyHint"] for tool in readonly_tools),
                  "read-only MCP excludes write tools")
            schema = rpc(teacher_token, "resources/read", {"uri":"smartcourse://openapi"})["result"]["contents"][0]
            check(operations(json.loads(schema["text"])) == operations(readonly), "read-only MCP resource matches OpenAPI")
            check("post" in request("GET", "/openapi.json", 200, cookie=teacher_cookie)["paths"]["/classes"],
                  "a read-only token does not restrict its owner's browser session")
            call(teacher_token, "post_classes", {"body":{"name":"must not exist"}}, 403)
            request("POST", "/classes", 403, token=teacher_token, data={"name":"must not exist"})
        finally:
            sql(f"UPDATE integration_tokens SET read_only=false WHERE id='{teacher_key_id}'")
        check(rpc(teacher_token, "missing")["error"]["code"] == -32601, "unknown RPC method")
        check(request("POST", "/mcp", 200, token=teacher_token, raw=b"{")["error"]["code"] == -32700, "malformed JSON")
        call(teacher_token, "get_admin_users", {}, 403)
        call(teacher_token, "post_classes", {}, 400)
        created = call(teacher_token, "post_classes", {"body":{"name":"MCP teaching class"}}, 201)
        classroom = created["id"]
        current_spec = request("GET", "/openapi.json", 200, token=teacher_token)
        manager_op = current_spec["paths"]["/classes/{id}/members"]["get"]
        check(manager_op["parameters"][0]["schema"]["enum"] == [classroom], "class scope follows newly acquired membership")
        call(teacher_token, "get_classes_id", {"path":{"id":"../admin/users"}}, 400)
        result = call(teacher_token, "get_classes", {})
        check(any(c["id"] == classroom for c in result["items"]), "MCP created class is visible")
        call(teacher_token, "get_classes_id_members", {"path":{"id":other_class}}, 403)
        call(teacher_token, "post_classes_id_members", {"path":{"id":classroom},"body":{"username":"int-student-"+suffix,"role":"student","status":"active"}})
        call(teacher_token, "get_classes_class_statistics", {"path":{"class":classroom}})
        sql(f"UPDATE members SET role='student' WHERE class_id='{classroom}' AND user_id='{teacher}'")
        check("get_classes_id_members" not in {t["name"] for t in rpc(teacher_token, "tools/list")["result"]["tools"]}, "class role change removes management tools")
        request("GET", "/classes/"+classroom+"/members", 403, token=teacher_token)
        check("patch_classes_id_features" not in {t["name"] for t in rpc(teacher_token, "tools/list")["result"]["tools"]}, "class student cannot discover feature management tools")
        sql(f"UPDATE members SET role='teacher' WHERE class_id='{classroom}' AND user_id='{teacher}'")
        check("get_classes_id_members" in {t["name"] for t in rpc(teacher_token, "tools/list")["result"]["tools"]}, "restored class role restores management tools")
        sql(f"UPDATE classes SET archived=true,deleted_at=now() WHERE id='{classroom}'")
        try:
            deleted_spec = request("GET", "/openapi.json", 200, token=teacher_token)
            check(not deleted_spec["x-smartcourse-access"]["active_memberships"], "deleted classroom excluded from membership discovery")
            check("/classes/{id}/members" not in deleted_spec["paths"], "deleted classroom excluded from API operations")
            check("get_classes_id_members" not in {t["name"] for t in rpc(teacher_token, "tools/list")["result"]["tools"]}, "deleted classroom excluded from MCP tools")
            request("GET", "/classes/"+classroom, 403, token=teacher_token)
        finally:
            sql(f"UPDATE classes SET deleted_at=NULL,archived=false WHERE id='{classroom}'")
        try:
            request("PATCH", "/classes/"+classroom+"/features", 200, token=teacher_token, data={"discussion":False})
            local_spec = request("GET", "/openapi.json", 200, token=teacher_token)
            check("/classes/{id}/comments" not in local_spec["paths"], "course-disabled module removed from teacher OpenAPI")
            check("get_classes_id_comments" not in {t["name"] for t in rpc(teacher_token, "tools/list")["result"]["tools"]}, "course-disabled module removed from teacher MCP")
            request("GET", "/classes/"+classroom+"/comments", 403, token=teacher_token)
            request("PATCH", "/classes/"+classroom+"/features", 200, token=teacher_token, data={"discussion":True})
            request("PATCH", "/admin/features", 200, token=admin_token, data={"discussion":False})
            site_spec = request("GET", "/openapi.json", 200, token=admin_token)
            check("/classes/{id}/comments" not in site_spec["paths"], "site-disabled module removed from administrator OpenAPI")
            check("get_classes_id_comments" not in {t["name"] for t in rpc(admin_token, "tools/list")["result"]["tools"]}, "site-disabled module removed from administrator MCP")
        finally:
            request("PATCH", "/admin/features", 200, token=admin_token, data={"discussion":True})
            request("PATCH", "/classes/"+classroom+"/features", 200, token=teacher_token, data={"discussion":True})
        # Malformed JSON must return a client error before mutating a question.
        bank_path = "/classes/" + classroom + "/questions"
        for invalid in ([], "not an object", 123, True):
            request("POST", bank_path, 400, cookie=teacher_cookie, data=invalid)
            request("PATCH", bank_path + "/" + str(uuid.uuid4()), 400,
                    cookie=teacher_cookie, data=invalid)
        request("GET", bank_path, 200, cookie=teacher_cookie)
        verify_legacy_question_attachments(outsider, classroom, teacher_cookie, student_cookie)
        collection = call(teacher_token, "post_collections", {"body":{"name":"MCP content","kind":"course"}})
        collection_id = collection["id"]
        call(teacher_token, "post_collections_id_items", {"path":{"id":collection_id},"body":{"title":"MCP chapter","kind":"content","body_markdown":"# Integration"}})
        call(teacher_token, "post_classes_id_collections", {"path":{"id":classroom},"body":{"collection_id":collection_id}})
        if len(sys.argv) > 2:
            verify_image_upgrade(teacher, teacher_cookie, student_cookie, admin_cookie,
                                 teacher_token, classroom, collection_id, Path(sys.argv[2]))
        call(teacher_token, "post_classes_class_faq", {"path":{"class":classroom},"body":{"question":"What is MCP?","answer":"A protocol.","keywords":"MCP","published":False}})
        call(teacher_token, "get_classes_class_faq", {"path":{"class":classroom}})
        request("PATCH", "/classes/" + classroom + "/settings", 200, token=teacher_token,
                data={"name":"REST update","description":"REST and MCP use the same API","archived":False})
        check(call(teacher_token, "get_classes_id", {"path":{"id":classroom}})["name"] == "REST update", "REST and MCP share business state")
        # Completed upload retries must not return a URL to a recycled asset.
        proxy_id, direct_id = [str(uuid.uuid4()) for _ in range(2)]
        sql(f"""
            INSERT INTO assets(id,owner_id,name,path,media_type,size) VALUES
                ('{proxy_id}','{teacher}','audit.pdf','{proxy_id}.pdf','application/pdf',10),
                ('{direct_id}','{teacher}','audit.pdf','{direct_id}.pdf','application/pdf',10);
            INSERT INTO uploads(id,owner_id,name,size,chunk_size,chunks,state,asset_id)
                VALUES ('{proxy_id}','{teacher}','audit.pdf',10,8388608,1,'completed','{proxy_id}');
            INSERT INTO storage_uploads(id,owner_id,storage_path,multipart_id,name,size,asset_id,completed)
                VALUES ('{direct_id}','{teacher}','{direct_id}.pdf','audit','audit.pdf',10,'{direct_id}',true);
        """)
        try:
            for prefix, upload_id in (("/uploads/", proxy_id), ("/storage/uploads/", direct_id)):
                check(request("GET", prefix+upload_id, 200, cookie=teacher_cookie)["asset_id"] == upload_id,
                      "completed upload status identifies live asset")
                check(request("POST", prefix+upload_id+"/complete", 200, cookie=teacher_cookie, data={})["id"] == upload_id,
                      "completion retry returns live asset")
            sql(f"UPDATE assets SET recycle_at=now(),purge_after=now()+interval '1 day' WHERE id IN ('{proxy_id}','{direct_id}')")
            for prefix, upload_id in (("/uploads/", proxy_id), ("/storage/uploads/", direct_id)):
                request("GET", prefix+upload_id, 404, cookie=teacher_cookie)
                request("POST", prefix+upload_id+"/complete", 404, cookie=teacher_cookie, data={})
        finally:
            sql(f"DELETE FROM uploads WHERE id='{proxy_id}'; DELETE FROM storage_uploads WHERE id='{direct_id}';"
                f"DELETE FROM assets WHERE id IN ('{proxy_id}','{direct_id}');")
        # Platform role changes revoke existing credentials. New credentials use the current role.
        request("POST", "/admin/users", 200, token=admin_token, data={"user_id":teacher,"role":"admin","confirm_username":"int-teacher-"+suffix})
        request("GET", "/admin/users", 401, token=teacher_token)
        rpc(teacher_token, "tools/list", expected=401)
        request("GET", "/me", 401, cookie=teacher_cookie)
        teacher_cookie = uuid.uuid4().hex
        sql(f"INSERT INTO sessions(token,user_id,expires_at) VALUES ('{teacher_cookie}','{teacher}',now()+interval '1 hour')")
        promoted_token = issue(teacher_cookie, "administrator credential")["token"]
        request("GET", "/admin/users", 200, token=promoted_token)
        request("POST", "/admin/users", 200, token=admin_token, data={"user_id":teacher,"role":"teacher"})
        request("GET", "/admin/users", 401, token=promoted_token)
        request("GET", "/admin/users", 401, token=teacher_token)
        request("GET", "/me", 401, cookie=teacher_cookie)
        teacher_cookie = uuid.uuid4().hex
        sql(f"INSERT INTO sessions(token,user_id,expires_at) VALUES ('{teacher_cookie}','{teacher}',now()+interval '1 hour')")
        teacher_token = issue(teacher_cookie, "teacher credential")["token"]
        request("GET", "/admin/users", 403, token=teacher_token)
        # Each personal credential has a distinct assessment session identity.
        second = issue(teacher_cookie, "second session")
        ordinary_exam = call(teacher_token, "post_classes_class_assessments", {"path":{"class":classroom},"body":{
            "title":"MCP session isolation","mode":"exam","published":True,
            "config":{"single_session":True,"duration_minutes":30,"restrict_browser":False},
            "questions":[{"id":"q1","type":"open","prompt":"Explain the protocol","points":10}],
        }})["id"]
        call(teacher_token, "post_assessments_id_start", {"path":{"id":ordinary_exam}})
        call(second["token"], "post_assessments_id_start", {"path":{"id":ordinary_exam}}, 409)
        call(teacher_token, "post_assessments_id_start", {"path":{"id":ordinary_exam}})
        # Strict exams can only be started in an authenticated browser session.
        strict_exam = call(teacher_token, "post_classes_class_assessments", {"path":{"class":classroom},"body":{
            "title":"Strict examination","mode":"exam","published":True,
            "config":{"single_session":True,"duration_minutes":30},
            "questions":[{"id":"q1","type":"open","prompt":"Explain the protocol","points":10}],
        }})["id"]
        call(teacher_token, "post_assessments_id_start", {"path":{"id":strict_exam}}, 403)
        check(sql(f"SELECT count(*) FROM attempts WHERE assessment_id='{strict_exam}'") == "0",
              "external start creates no strict examination attempt")
        alternate_cookie = uuid.uuid4().hex
        sql(f"INSERT INTO sessions(token,user_id,expires_at) VALUES ('{alternate_cookie}','{teacher}',now()+interval '1 hour')")
        strict_path = "/assessments/" + strict_exam + "/start"
        strict_attempt = split_cookie_request("POST", strict_path, 200, teacher_cookie, {})["attempt_id"]
        check(sql(f"SELECT session_token='{teacher_cookie}' FROM attempts WHERE id='{strict_attempt}'") == "t",
              "strict examination binds the authenticated session from split cookies")
        attempt_path = "/attempts/" + strict_attempt
        check(request("POST", strict_path, 200, cookie=teacher_cookie, origin=ORIGIN, data={})["attempt_id"] == strict_attempt,
              "single Cookie header resumes the examination started with split cookies")
        split_cookie_request("POST", strict_path, 409, alternate_cookie, {})
        split_cookie_request("GET", attempt_path, 409, alternate_cookie)
        detail = split_cookie_request("GET", attempt_path, 200, teacher_cookie)
        split_cookie_request("PATCH", attempt_path+"/answers", 409, alternate_cookie,
                             {"version": detail["version"], "answers": {}})
        split_cookie_request("POST", attempt_path+"/submit", 409, alternate_cookie, {})
        saved = split_cookie_request("PATCH", attempt_path+"/answers", 200, teacher_cookie,
                                    {"version": detail["version"], "answers": {"q1": "Session-bound answer"}})
        check(saved["version"] == detail["version"] + 1, "authenticated session can save examination answers")
        request("GET", "/me", 423, token=teacher_token)
        request("GET", "/openapi.json", 423, token=second["token"])
        rpc(teacher_token, "tools/list", expected=423)
        request("POST", "/attempts/"+strict_attempt+"/submit", 200, cookie=teacher_cookie,
                origin=ORIGIN, data={})
        rpc(teacher_token, "tools/list")
        # A secure exam blocks even an otherwise-authorized staff credential.
        sql(f"""
            INSERT INTO assessments(id,class_id,title,mode,published) VALUES ('{secure_assessment}','{classroom}','Secure','exam',false);
            INSERT INTO secure_exams(id,assessment_id,starts_at,ends_at,created_by)
              VALUES ('{secure_policy}','{secure_assessment}',now()-interval '1 minute',now()+interval '10 minutes','{teacher}');
            INSERT INTO secure_exam_participants(policy_id,user_id) VALUES ('{secure_policy}','{teacher}');
        """)
        request("GET", "/me", 200, token=teacher_token)
        rpc(teacher_token, "tools/list")
        sql(f"UPDATE assessments SET published=true WHERE id='{secure_assessment}'")
        request("GET", "/me", 423, token=teacher_token)
        request("GET", "/openapi.json", 423, token=teacher_token)
        rpc(teacher_token, "tools/list", expected=423)
        sql(f"UPDATE secure_exams SET enabled=false WHERE id='{secure_policy}'")
        rpc(teacher_token, "tools/list")
        # Explicit revocation, expiry, demotion and administrative session revocation.
        expired = issue(teacher_cookie, "expires")
        sql(f"UPDATE integration_tokens SET expires_at=now()-interval '1 second' WHERE id='{expired['id']}'")
        request("GET", "/classes", 401, token=expired["token"])
        revoked = issue(teacher_cookie, "revoked")
        request("DELETE", "/integrations/tokens/"+revoked["id"], 204, cookie=teacher_cookie)
        rpc(revoked["token"], "tools/list", expected=401)
        request("POST", "/admin/users", 200, token=admin_token, data={"user_id":teacher,"role":"student"})
        request("GET", "/openapi.json", 401, token=teacher_token)
        request("GET", "/openapi.json", 403, cookie=teacher_cookie)
        request("POST", "/admin/users", 200, token=admin_token, data={"user_id":teacher,"role":"teacher"})
        request("GET", "/classes", 401, token=teacher_token)
        replacement = issue(teacher_cookie, "replacement")
        request("POST", "/admin/users/"+teacher+"/revoke-sessions", 200, token=admin_token)
        request("GET", "/classes", 401, token=replacement["token"])
        request("GET", "/classes", 401, cookie=teacher_cookie)
        print(f"PASS {checks} integration checks", flush=True)
    finally:
        if admin_token_id:
            sql(f"DELETE FROM integration_tokens WHERE id='{admin_token_id}'")
        sql(f"""
            DELETE FROM sessions WHERE token='{admin_cookie}';
            DELETE FROM audit_log WHERE actor_id IN ('{teacher}','{student}','{outsider}')
               OR details->>'user_id' IN ('{teacher}','{student}','{outsider}');
            DELETE FROM secure_exam_participants WHERE policy_id='{secure_policy}';
            DELETE FROM secure_exams WHERE id='{secure_policy}';
            DELETE FROM assessments WHERE id='{secure_assessment}';
            DELETE FROM class_faq WHERE class_id IN (SELECT id FROM classes WHERE owner_id='{teacher}');
        """)


if __name__ == "__main__":
    main()
