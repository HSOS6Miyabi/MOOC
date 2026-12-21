"""Exercise institutional account, template and report APIs against PostgreSQL."""
import datetime as dt
import json
import os
import pathlib
import subprocess
import sys
import time
import urllib.error
import urllib.request
import urllib.parse
import uuid
from concurrent.futures import ThreadPoolExecutor

ROOT = sys.argv[1].rstrip("/") + "/api/v1"
DATABASE = os.environ["DATABASE_URL"]
BINARY = pathlib.Path(sys.argv[2]).resolve()
ORIGIN = "http://localhost:5173"
SUFFIX = uuid.uuid4().hex[:12]
PASSWORD = "Institution-test-2026!"
NEW_PASSWORD = "Institution-new-password-2026!"
checks = 0


def check(condition, description):
    global checks
    assert condition, description
    checks += 1
    print("PASS", description, flush=True)


def sql(statement):
    return subprocess.check_output(
        ["psql", DATABASE, "-v", "ON_ERROR_STOP=1", "-Atq"],
        input=statement, text=True,
    ).strip()


def call(method, path, cookie=None, body=None, expected=200, return_cookie=False, decode_json=True):
    headers = {"Origin": ORIGIN, "Accept": "application/json"}
    if cookie:
        headers["Cookie"] = "smartcourse_session=" + cookie
    raw = None
    if body is not None:
        raw = json.dumps(body).encode()
        headers["Content-Type"] = "application/json"
    request = urllib.request.Request(ROOT + path, data=raw, headers=headers, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=30)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        content = response.read()
        check(response.status == expected, f"{method} {path}: {response.status}, expected {expected}: {content[:250] if response.status != expected else ''}")
        value = (json.loads(content) if content else None) if decode_json else content
        if return_cookie:
            return value, response.headers["Set-Cookie"].split(";", 1)[0].split("=", 1)[1]
        return value


def create_account(admin, label, role):
    name = f"{label}-{SUFFIX}"
    account = call("POST", "/admin/local-accounts", admin,
                   {"username": name, "display_name": name, "role": role, "password": PASSWORD})
    return name, account["id"]


def login(name, password=PASSWORD, expected=200):
    return call("POST", "/auth/local", body={"username": name, "password": password},
                expected=expected, return_cookie=expected == 200)


def verify_login_capacity(admin, account, user_id, other_account):
    locker = subprocess.Popen(
        ["psql", DATABASE, "-X", "-Atq", "-v", "ON_ERROR_STOP=1"],
        stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True, bufsize=1,
    )
    try:
        locker.stdin.write(f"BEGIN; SELECT id FROM users WHERE id='{user_id}' FOR UPDATE;\n")
        locker.stdin.flush()
        check(locker.stdout.readline().strip() == user_id, "account row locked for concurrent login test")
        with ThreadPoolExecutor(max_workers=4) as pool:
            pending = [pool.submit(login, account, "incorrect", 403) for _ in range(4)]
            try:
                for _ in range(80):
                    waiters = int(sql("SELECT count(*) FROM pg_stat_activity WHERE wait_event_type='Lock' AND query='SELECT enabled FROM users WHERE id=$1 FOR UPDATE'"))
                    if waiters >= 4:
                        break
                    time.sleep(0.1)
                else:
                    raise AssertionError("four login requests did not reach the locked account")
                login(other_account, PASSWORD, 429)
                check(call("GET", "/me", admin)["user"]["platform_role"] == "admin",
                      "ordinary authenticated requests remain available while password operations wait")
            finally:
                locker.stdin.write("ROLLBACK;\n")
                locker.stdin.flush()
            for future in pending:
                future.result(timeout=30)
        check(sql(f"SELECT failed_attempts FROM local_credentials WHERE login_name='{account}'") == "4",
              "concurrent login failures are recorded without exceeding the password concurrency limit")
        login(account)
        check(sql(f"SELECT failed_attempts FROM local_credentials WHERE login_name='{account}'") == "0",
              "successful login clears failed attempts after contention")
    finally:
        locker.stdin.close()
        try:
            locker.wait(timeout=5)
        except subprocess.TimeoutExpired:
            locker.kill()
            locker.wait()
        locker.stdout.close()


def scoped_authorization(admin):
    actor_name, actor = create_account(admin, "delegate", "student")
    teacher_name, teacher = create_account(admin, "scope-teacher", "teacher")
    inside_name, inside = create_account(admin, "scope-inside", "student")
    outside_name, outside = create_account(admin, "scope-outside", "student")
    _, cookie = login(actor_name)
    actor_name, teacher_name, inside_name, outside_name = [
        "local:" + name for name in (actor_name, teacher_name, inside_name, outside_name)]
    college, department, other = [str(uuid.uuid4()) for _ in range(3)]
    sql(f"""
        INSERT INTO organization_units(id,kind,name,parent_id) VALUES
          ('{college}','college','Scoped college {SUFFIX}',NULL),
          ('{department}','department','Scoped department {SUFFIX}','{college}'),
          ('{other}','college','Other college {SUFFIX}',NULL);
        UPDATE users SET organization_id='{department}' WHERE id IN ('{teacher}','{inside}');
        UPDATE users SET organization_id='{other}' WHERE id='{outside}';
    """)
    def create_class(org, label):
        return call("POST", "/classes/bulk", admin, {"rows": [
            {"name": label + " " + SUFFIX, "owner_username": teacher_name,
             "organization_id": org}]})["ids"][0]

    a, b = create_class(department, "Scoped class"), create_class(other, "Other class")
    call("POST", f"/classes/{a}/members", admin, {"username": inside_name, "role": "student"})
    call("POST", f"/classes/{b}/members", admin, {"username": outside_name, "role": "student"})
    catalog = call("GET", "/admin/roles", admin)
    check({"教务管理员", "院系管理员", "助教", "监考员"}.issubset(
        {role["name"] for role in catalog["roles"]}), "built-in role templates")
    role = call("POST", "/admin/roles", admin, {"name": "Scope test " + SUFFIX, "permissions": [
        "directory.read", "directory.write", "class.directory", "class.members.read",
        "class.members.write", "class.settings.write", "system.overview"]})["id"]
    call("POST", "/admin/roles", admin, {"name": "Invalid permission " + SUFFIX,
         "permissions": ["invalid.permission"]}, expected=400)
    call("GET", "/admin/directory", cookie, expected=403)
    call("GET", f"/classes/{a}/members", cookie, expected=403)
    assignment = call("POST", "/admin/role-assignments", admin, {
        "username": actor_name, "role_id": role, "scope_kind": "organization",
        "organization_id": college})["id"]
    codes = call("GET", "/me", cookie)["user"]["permission_codes"]
    check("class.members.read" in codes and "system.overview" not in codes,
          "organization grants inherit permissions but exclude global operations")
    call("GET", "/admin/roles", cookie, expected=403)
    call("GET", "/admin/overview", cookie, expected=403)
    global_role = call("POST", "/admin/roles", admin, {"name": "Global only " + SUFFIX,
        "permissions": ["system.overview"]})["id"]
    call("POST", "/admin/role-assignments", admin, {"username": actor_name,
        "role_id": global_role, "scope_kind": "class", "class_id": a}, expected=400)
    call("DELETE", f"/admin/roles/{global_role}", admin)
    call("POST", "/admin/identity-merge", admin, {"source_id": actor,
         "target_id": inside, "confirm": True}, expected=400)
    visible = call("GET", "/classes", cookie)["items"]
    check({row["id"] for row in visible} == {a}, "class listing restricted to descendants")
    directory = call("GET", "/admin/directory?search=" + SUFFIX, cookie)
    check(inside in {row["id"] for row in directory["items"]} and
          outside not in {row["id"] for row in directory["items"]}, "user listing restricted by organization")
    call("GET", f"/classes/{a}/members", cookie)
    call("GET", f"/classes/{b}/members", cookie, expected=403)
    call("GET", f"/classes/{a}/gradebook", cookie, expected=403)
    call("POST", f"/classes/{a}/members", cookie, {"username": actor_name, "role": "teacher"}, expected=403)
    call("POST", f"/classes/{a}/members", cookie, {"username": teacher_name, "role": "student"}, expected=403)
    call("POST", f"/classes/{a}/academic", cookie, {"organization_id": other}, expected=403)
    call("POST", "/admin/users/bulk", cookie, {"user_ids": [inside, outside], "department": "Changed"},
         expected=403)
    check(sql(f"SELECT count(*) FROM users WHERE id IN ('{inside}','{outside}') AND department='Changed'") == "0",
          "out-of-scope bulk operation rolls back")
    call("POST", "/admin/users/bulk", cookie, {"user_ids": [inside], "department": "Scoped department"})
    proctor = next(r["id"] for r in catalog["roles"] if r["name"] == "监考员")
    exam_grant = call("POST", "/admin/role-assignments", admin, {"username": actor_name,
        "role_id": proctor, "scope_kind": "class", "class_id": b})["id"]
    call("GET", f"/classes/{b}/proctoring", cookie)
    call("GET", f"/classes/{b}/proctoring?status=invalid", cookie, expected=400)
    check(call("GET", f"/classes/{b}/proctoring?search=missing-exam&page_size=1", cookie)["items"] == [],
          "proctoring supports filtered pages")
    call("GET", f"/classes/{a}/proctoring", cookie, expected=403)
    call("GET", f"/classes/{b}/members", cookie, expected=403)
    call("GET", f"/classes/{b}/gradebook", cookie, expected=403)
    call("DELETE", f"/admin/role-assignments/{assignment}", admin)
    call("GET", f"/classes/{a}/members", cookie, expected=403)
    call("GET", f"/classes/{b}/proctoring", cookie)
    call("DELETE", f"/admin/role-assignments/{exam_grant}", admin)
    call("GET", f"/classes/{b}/proctoring", cookie, expected=403)
    check(call("GET", "/me", cookie)["user"]["permission_codes"] == [], "revocation effective in current session")
    call("DELETE", f"/admin/roles/{role}", admin)
    check(sql(f"SELECT count(*) FROM audit_log WHERE action='authorization_assignment_revoked' AND details->>'id' IN ('{assignment}','{exam_grant}')") == "2",
          "authorization revocations recorded in audit log")


def main():
    _, admin = call("POST", "/auth/admin", body={"token": os.environ["ADMIN_TOKEN"]}, return_cookie=True)
    name_t, teacher = create_account(admin, "teacher", "teacher")
    name_s, student = create_account(admin, "student", "student")
    name_dup, duplicate = create_account(admin, "duplicate", "student")
    _, tc = login(name_t)
    _, sc = login(name_s)
    _, dc = login(name_dup)
    check(call("GET", "/me", tc)["user"]["id"] == teacher, "local teacher authentication")
    check(call("GET", "/auth/options")["local"], "local login option")
    verify_login_capacity(admin, name_s, student, name_dup)
    call("GET", "/admin/reports", sc, expected=403)
    call("GET", "/course-templates", sc, expected=403)
    call("POST", "/admin/local-accounts", sc,
         {"username": "forbidden", "role": "student", "display_name": "x", "password": PASSWORD}, expected=403)
    login(name_s, "incorrect", 403)
    check(name_s in call("GET", "/me/local-credentials", sc)["items"], "own local login identity")
    call("POST", "/me/local-credentials/password", sc,
         {"username": name_s, "current_password": PASSWORD, "password": NEW_PASSWORD})
    call("GET", "/me", sc, expected=401)
    login(name_s, PASSWORD, 403)
    _, sc = login(name_s, NEW_PASSWORD)
    call("POST", f"/admin/local-accounts/{name_s}/password", admin, {"password": PASSWORD})
    call("GET", "/me", sc, expected=401)
    _, sc = login(name_s)
    accounts = call("GET", "/admin/local-accounts", admin)
    check(PASSWORD not in json.dumps(accounts) and "password_hash" not in json.dumps(accounts), "credential secrets excluded")
    check(sql(f"SELECT (password_hash NOT LIKE '%{PASSWORD}%')::text FROM local_credentials WHERE login_name='{name_s}'") == "true", "password stored as hash")

    # A disabled provider must neither authenticate nor disclose its secret.
    provider = call("POST", "/admin/identity-providers", admin, {
        "label": "Institution OIDC " + SUFFIX, "protocol": "oidc",
        "settings": {"issuer": "https://identity.example.invalid", "client_id": "school",
                     "client_secret": "test-secret", "token_auth_method": "client_secret_basic"},
    })
    provider_id = provider["id"]
    listing = call("GET", "/admin/identity-providers", admin)
    check("test-secret" not in json.dumps(listing), "provider secret is not returned")
    check(not any(x["id"] == provider_id for x in call("GET", "/auth/options")["providers"]), "disabled provider hidden")
    call("GET", f"/auth/oidc/{provider_id}", expected=403)
    call("POST", "/admin/identity-providers", admin, {
        "label": "Insecure issuer", "protocol": "oidc",
        "settings": {"issuer": "http://identity.example.invalid", "client_id": "school", "client_secret": "secret"},
    }, expected=400)
    for index in (1, 2):
        ldap = call("POST", "/admin/identity-providers", admin, {
            "label": f"Directory {index} {SUFFIX}", "protocol": "ldap",
            "settings": {"LDAP_URL": f"ldaps://directory{index}.example.invalid", "LDAP_BASE_DN": "dc=example,dc=test",
                         "LDAP_USER_ATTRIBUTE": "uid", "LDAP_IDENTITY_ATTRIBUTE": "uid"},
        })
        check(ldap["protocol"] == "ldap", "independent LDAP provider")
        call("POST", f"/auth/ldap/{ldap['id']}", body={"username": name_s, "password": PASSWORD}, expected=403)

    classroom, collection, item, question, assessment, attempt = [str(uuid.uuid4()) for _ in range(6)]
    start = dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=2)
    end = start + dt.timedelta(days=1)
    when = start.isoformat() + "T10:00:00Z"
    spec = json.dumps({"id": question, "type": "single", "prompt": "Example", "options": ["A", "B"],
                       "answer": "A", "points": 10, "topics": ["Java"]})
    sql(f"""
    INSERT INTO classes(id,owner_id,name,created_at) VALUES('{classroom}','{teacher}','Institution {SUFFIX}','{when}');
    INSERT INTO members(class_id,user_id,role,joined_at) VALUES
      ('{classroom}','{teacher}','teacher','{when}'),('{classroom}','{duplicate}','student','{when}');
    INSERT INTO collections(id,owner_id,kind,name,published,created_at)
      VALUES('{collection}','{teacher}','course','Template content',true,'{when}');
    INSERT INTO class_collections(class_id,collection_id,linked_at) VALUES('{classroom}','{collection}','{when}');
    INSERT INTO items(id,collection_id,title,kind,body_markdown,created_at)
      VALUES('{item}','{collection}','Original content','content','Original body','{when}');
    INSERT INTO item_revisions(item_id,revision,body_markdown,snapshot)
      SELECT id,1,body_markdown,to_jsonb(items) FROM items WHERE id='{item}';
    INSERT INTO question_bank(id,class_id,spec,created_at) VALUES('{question}','{classroom}','{spec}'::jsonb,'{when}');
    INSERT INTO assessments(id,class_id,title,mode,config,questions,published,created_at)
      VALUES('{assessment}','{classroom}','Example assessment','homework',
        '{{"opens_at":"{when}","closes_at":"{end}T00:00:00Z","score_policy":"highest"}}',
        '[{spec}]'::jsonb,true,'{when}');
    INSERT INTO attempts(id,assessment_id,user_id,status,questions,grading,score,deadline,started_at,submitted_at,session_token)
      VALUES('{attempt}','{assessment}','{duplicate}','graded','[{spec}]'::jsonb,
        '{{"{question}":{{"status":"graded","score":8,"max_score":10}}}}',8,'{end}T00:00:00Z','{when}','{when}','');
    INSERT INTO learning_events(id,class_id,user_id,item_id,revision,payload,created_at)
      VALUES('{uuid.uuid4()}','{classroom}','{duplicate}','{item}',1,'{{"active_seconds":180,"completed":true}}','{when}');
    INSERT INTO progress(class_id,user_id,item_id,revision,active_seconds,completed)
      VALUES('{classroom}','{duplicate}','{item}',1,180,true);
    """)
    sql(f"""
      INSERT INTO ai_daily_quotas(scope,subject,requests,tokens) VALUES
        ('user','{duplicate}',5,1000),('user','{student}',10,500);
      INSERT INTO ai_model_usage(id,user_id,class_id,course_ids,platform_role,feature,provider_name,model,status,input_tokens,output_tokens,total_tokens,created_at)
        VALUES('{uuid.uuid4()}','{duplicate}','{classroom}',ARRAY['{collection}'::uuid],'student','assistant','fixture','model','success',80,20,100,'{when}');
      INSERT INTO class_grade_rules(class_id,rules,updated_by)
        VALUES('{classroom}','{{"weights":[50,30,20],"absence":"zero","levels":[{{"minimum":0,"label":"未通过"}}]}}','{teacher}');
    """)
    call("POST", "/admin/identity-merge", admin, {"source_id": duplicate, "target_id": teacher, "confirm": True}, expected=400)
    # Factors are bound to the original account and must never be silently transferred.
    factor = str(uuid.uuid4())
    sql(f"INSERT INTO mfa_factors(id,user_id,kind,name,secret) VALUES('{factor}','{duplicate}','totp','MFA guard fixture',decode('01','hex'))")
    check(call("GET", "/me", dc)["mfa"]["required"], "local session requires MFA when factor is enrolled")
    call("GET", "/classes", dc, expected=428)
    call("POST", "/admin/identity-merge", admin, {"source_id": duplicate, "target_id": student, "confirm": True}, expected=400)
    check(sql(f"SELECT user_id FROM mfa_factors WHERE id='{factor}'") == duplicate, "account merge preserves enrolled MFA factor")
    sql(f"DELETE FROM mfa_factors WHERE id='{factor}'")
    avatar = str(uuid.uuid4())
    sql(f"INSERT INTO assets(id,owner_id,name,path,media_type,state,metadata) VALUES('{avatar}','{duplicate}','avatar.avif','avatar-fixture/{avatar}','image/avif','ready','{{\"purpose\":\"user_avatar\"}}'); UPDATE users SET avatar_asset_id='{avatar}' WHERE id='{duplicate}'")
    call("POST", "/admin/identity-merge", admin, {"source_id": duplicate, "target_id": student, "confirm": True})
    call("GET", "/me", dc, expected=401)
    call("GET", "/me", sc, expected=401)
    user, sc = login(name_dup)
    check(user["user"]["id"] == student, "merged login resolves retained user")
    check(user["user"]["avatar_asset_id"] == avatar, "merged login retains source avatar when target is empty")
    check(sql(f"SELECT owner_id FROM assets WHERE id='{avatar}'") == student, "avatar attachment ownership transferred")
    gradebook = call("GET", f"/classes/{classroom}/gradebook", tc)
    check(next(s for s in gradebook["students"] if s["id"] == student)["avatar_asset_id"] == avatar, "gradebook displays retained student avatar")
    summary = call("GET", f"/classes/{classroom}/assessment-statistics?summary=true&view=overview", tc)
    check(next(s for s in summary["student_choices"] if s["id"] == student)["avatar_asset_id"] == avatar, "assessment roster returns current avatar")
    page = call("GET", f"/classes/{classroom}/assessment-statistics?summary=true&view=attempts&offset=0&limit=10", tc)
    check(next(a for a in page["attempts"] if a["id"] == attempt)["avatar_asset_id"] == avatar, "paginated attempt returns current avatar")
    check(sql(f"SELECT user_id FROM attempts WHERE id='{attempt}'") == student, "assessment result transferred")
    check(sql(f"SELECT user_id FROM progress WHERE class_id='{classroom}'") == student, "learning progress transferred")
    check(sql(f"SELECT count(*) FROM users WHERE id='{duplicate}'") == "0", "duplicate user removed")
    check(sql(f"SELECT requests||':'||tokens FROM ai_daily_quotas WHERE scope='user' AND subject='{student}'") == "5:500", "merged account retains stricter AI limits")
    check(sql(f"SELECT count(*) FROM ai_daily_quotas WHERE scope='user' AND subject='{duplicate}'") == "0", "obsolete quota removed")
    check(sql(f"SELECT user_id FROM ai_model_usage WHERE class_id='{classroom}'") == student, "model request history transferred")
    bound = call("GET", f"/admin/users/{student}/identities", admin)["items"]
    check({name_dup, name_s}.issubset({i["account_name"] for i in bound}), "both local identities remain bound")

    template_asset = str(uuid.uuid4())
    sql(f"INSERT INTO assets(id,owner_id,name,path,media_type,size,state) VALUES('{template_asset}','{teacher}','template.webp','template-fixture/{template_asset}','image/webp',1,'ready'); INSERT INTO item_images(item_id,asset_id) VALUES('{item}','{template_asset}')")
    batch_collection, empty_collection = [str(uuid.uuid4()) for _ in range(2)]
    sql(f"""
        INSERT INTO collections(id,owner_id,kind,name,published) VALUES
          ('{batch_collection}','{teacher}','course','Batch content',true),
          ('{empty_collection}','{teacher}','course','Empty content',true);
        INSERT INTO class_collections(class_id,collection_id) VALUES
          ('{classroom}','{batch_collection}'),('{classroom}','{empty_collection}');
        INSERT INTO items(id,collection_id,title,kind,body_markdown,position)
          SELECT gen_random_uuid(),'{batch_collection}','Batch '||n,'content','Body '||n,n
          FROM generate_series(1,49) n;
        INSERT INTO item_images(item_id,asset_id)
          SELECT id,'{template_asset}' FROM items WHERE collection_id='{batch_collection}';
    """)
    template = call("POST", "/course-templates", admin,
                    {"class_id": classroom, "name": "Institution template " + SUFFIX,
                     "description": "Reusable snapshot", "shared": True})["id"]
    check(any(x["id"] == template for x in call("GET", "/course-templates", tc)["items"]), "shared template visible to teacher")
    check(sql(f"SELECT count(*) FROM course_template_assets WHERE template_id='{template}' AND asset_id='{template_asset}'") == "1", "template protects referenced attachment")
    sql(f"UPDATE items SET title='Source changed' WHERE id='{item}'")
    new_class = call("POST", f"/course-templates/{template}/instantiate", tc,
                     {"name": "Next class " + SUFFIX})["id"]
    check(sql(f"SELECT count(*) FROM members WHERE class_id='{new_class}' AND role='student'") == "0", "template excludes student roster")
    check(sql(f"SELECT count(*) FROM items i JOIN class_collections c ON c.collection_id=i.collection_id WHERE c.class_id='{new_class}' AND i.title='Original content'") == "1", "template contains independent snapshot")
    check(sql(f"SELECT count(*) FROM class_collections WHERE class_id='{new_class}'") == "3", "template retains all collections including empty collections")
    check(sql(f"SELECT count(*) FROM items i JOIN class_collections c ON c.collection_id=i.collection_id WHERE c.class_id='{new_class}'") == "50", "template copies every item in the batch")
    check(sql(f"""SELECT count(*) FROM items i JOIN class_collections c ON c.collection_id=i.collection_id
      JOIN item_revisions r ON r.item_id=i.id AND r.revision=i.content_revision
      WHERE c.class_id='{new_class}' AND r.body_markdown=i.body_markdown AND r.snapshot->>'title'=i.title""") == "50", "every copied item has an initial revision matching its contents")
    check(sql(f"""SELECT count(*) FROM items i JOIN class_collections c ON c.collection_id=i.collection_id
      JOIN item_revision_images im ON im.item_id=i.id AND im.revision=i.content_revision
      WHERE c.class_id='{new_class}' AND im.asset_id='{template_asset}'""") == "50", "copied revisions retain their image references")
    check(sql(f"SELECT count(*) FROM assessments WHERE class_id='{new_class}' AND NOT published AND NOT (config?'closes_at')") == "1", "copied assessment is a draft without old dates")
    check(sql(f"SELECT count(*) FROM question_bank WHERE class_id='{new_class}' AND id<>'{question}'") == "1", "copied question receives a new identifier")
    check(sql(f"SELECT (a.rules=b.rules)::text FROM class_grade_rules a JOIN class_grade_rules b ON b.class_id='{classroom}' WHERE a.class_id='{new_class}'") == "true", "template retains grade calculation configuration")
    call("POST", f"/course-templates/{template}/instantiate", tc,
         {"name": "Invalid flag", "include_assessments": "false"}, expected=400)
    call("PATCH", f"/course-templates/{template}", admin, {"archived": "true"}, expected=400)
    call("DELETE", f"/course-templates/{template}", admin, expected=400)
    call("DELETE", f"/course-templates/{template}", tc, expected=404)
    call("PATCH", f"/course-templates/{template}", admin, {"archived": True})
    call("POST", f"/course-templates/{template}/instantiate", tc, {"name": "Archived"}, expected=404)
    call("DELETE", f"/course-templates/{template}", tc, expected=404)
    call("DELETE", f"/course-templates/{template}", admin)
    check(sql(f"SELECT count(*) FROM course_templates WHERE id='{template}'") == "0", "archived template removed")
    check(sql(f"SELECT count(*) FROM course_template_assets WHERE template_id='{template}'") == "0", "deleted template releases attachment references")
    check(sql(f"SELECT count(*) FROM classes WHERE id='{new_class}'") == "1", "instantiated class retained")
    check(sql(f"SELECT count(*) FROM item_images im JOIN items i ON i.id=im.item_id JOIN class_collections c ON c.collection_id=i.collection_id WHERE c.class_id='{new_class}' AND im.asset_id='{template_asset}'") == "50", "instantiated class retains all attachment references")
    sql(f"DELETE FROM class_collections WHERE class_id='{classroom}' AND collection_id IN ('{batch_collection}','{empty_collection}')")

    period = {"name": "Institution report " + SUFFIX, "starts_on": start.isoformat(),
              "ends_on": end.isoformat(), "time_zone": "UTC", "class_id": classroom}
    report_id = call("POST", "/admin/reports", admin, period)["id"]
    report_detail = call("GET", f"/admin/reports/{report_id}", admin)
    report = report_detail["payload"]
    check(report_detail["avatar_assets"].get(student) == avatar, "historical report resolves current student avatar")
    check("avatar_asset_id" not in report["students"][0], "avatar reference stays outside the historical snapshot")
    check(report["overview"]["students"] == 1 and report["overview"]["teachers"] == 1, "scoped report roster")
    check(report["overview"]["submissions"] == 1 and report["overview"]["average_score_pct"] == 80, "report assessment results")
    check(report["overview"]["active_seconds"] == 180, "report learning time")
    check(report["question_statistics"][0]["average_score_pct"] == 80, "per-question result")
    check(report["resources"][0]["current_completion_pct"] == 100, "current resource completion")
    required = {"classes", "students", "teachers", "departments", "collection_statistics", "resources",
                "assessments", "scores", "topics", "daily", "ai_outcomes", "ai_contexts", "alert_types",
                "intervention_types", "exam_events", "evaluations", "quality", "jobs", "storage", "construction"}
    check(required <= report.keys(), "complete report dimensions")
    check(report["model_usage"]["requests"] == 1 and report["model_usage"]["total_tokens"] == 100, "report includes actual model token use")
    check(report["model_courses"][0]["total_tokens"] == 100, "report includes course model use")
    check(report["scope_name"] == "Institution " + SUFFIX, "report stores historical teaching class name")
    schedule = call("POST", "/admin/report-schedules", admin, {**period, "period": "semester"})["id"]
    # The worker generates a completed period automatically and disables a one-time semester schedule.
    env = {**os.environ, "WORKER_ROLE": "media", "STORAGE_PATH": str(pathlib.Path(".local/storage-core").resolve()), "RUST_LOG": "warn"}
    with open(".local/institution-report-worker.log", "w") as output:
        worker = subprocess.Popen([str(BINARY), "worker"], env=env, stdout=output, stderr=subprocess.STDOUT)
        try:
            for _ in range(40):
                if sql(f"SELECT count(*) FROM teaching_reports WHERE schedule_id='{schedule}'") == "1":
                    break
                if worker.poll() is not None:
                    raise AssertionError("report worker exited")
                time.sleep(1)
            check(sql(f"SELECT count(*) FROM teaching_reports WHERE schedule_id='{schedule}'") == "1", "scheduled report automatically generated")
            check(sql(f"SELECT enabled::text FROM teaching_report_schedules WHERE id='{schedule}'") == "false", "semester schedule completed")
            schedules = call("GET", "/admin/report-schedules", admin)["items"]
            completed = next(row for row in schedules if row["id"] == schedule)
            check(completed["completed"] is True, "semester schedule exposes completion")
            check(completed["due"] is False, "completed semester schedule is not due")
            check(sql(f"SELECT count(*) FROM teaching_reports WHERE schedule_id='{schedule}'") == "1", "unique report per period")
        finally:
            worker.terminate()
            worker.wait(timeout=15)
    verify_report_history_scope(admin, teacher, start, end, when)
    verify_report_history_dates(admin, tc, start, end)
    scoped_authorization(admin)
    print(f"PASS {checks} institution management checks", flush=True)



def verify_report_history_scope(admin, teacher, start, end, when):
    classroom = str(uuid.uuid4())
    legacy_class, legacy_school = [str(uuid.uuid4()) for _ in range(2)]
    label = "Report scope " + SUFFIX
    sql(f"INSERT INTO classes(id,owner_id,name,created_at) VALUES('{classroom}','{teacher}','全校','{when}')")
    try:
        report = call("POST", "/admin/reports", admin, {
            "name": label + " A", "class_id": classroom, "time_zone": "UTC",
            "starts_on": start.isoformat(), "ends_on": end.isoformat(),
        })["id"]
        detail = call("GET", f"/admin/reports/{report}", admin)
        check(detail["payload"]["scope_class_id"] == classroom, "report stores its original teaching class identifier")
        sql(f"""
          INSERT INTO teaching_reports(id,name,period,time_zone,starts_on,ends_on,payload) VALUES
          ('{legacy_class}','{label} B','custom','UTC','{start}','{end}',jsonb_build_object('scope_name','Legacy teaching class')),
          ('{legacy_school}','{label} C','custom','UTC','{start}','{end}',jsonb_build_object('scope_name','全校'));
          DELETE FROM classes WHERE id='{classroom}';
        """)
        base = "/admin/reports?" + urllib.parse.urlencode({"search": label, "sort": "name", "direction": "asc", "page_size": 1})
        first = call("GET", base + "&scope=class&page=1", admin)
        second = call("GET", base + "&scope=class&page=2", admin)
        empty = call("GET", base + "&scope=class&page=3", admin)
        school = call("GET", base + "&scope=school", admin)
        check(first["total"] == 2 and first["has_more"] and [r["id"] for r in first["items"]] == [report],
              "deleted teaching class report remains in class scope even with a school-like name")
        check(second["total"] == 2 and not second["has_more"] and [r["id"] for r in second["items"]] == [legacy_class],
              "legacy class report remains discoverable")
        check(empty["total"] == 2 and not empty["has_more"] and empty["items"] == [],
              "empty history page retains the correct total")
        check(school["total"] == 1 and not school["has_more"] and [r["id"] for r in school["items"]] == [legacy_school],
              "school history contains only school reports")
        check(call("GET", f"/admin/reports/{report}", admin)["payload"] == detail["payload"],
              "class deletion does not alter a report snapshot")
    finally:
        sql(f"DELETE FROM teaching_reports WHERE name IN ('{label} A','{label} B','{label} C'); DELETE FROM classes WHERE id='{classroom}'")


def verify_report_history_dates(admin, ordinary, start, end):
    ids = [str(uuid.uuid4()) for _ in range(6)]
    label = "Report generation dates " + SUFFIX
    rows = [(ids[0], "A-before", "custom", "Historical classroom", "1999-12-31T23:59:59.999999Z"),
            (ids[1], "B-start", "custom", "Historical classroom", "2000-01-01T00:00:00Z"),
            (ids[2], "C-last", "custom", "Historical classroom", "2000-01-01T23:59:59.999999Z"),
            (ids[3], "D-next", "custom", "Historical classroom", "2000-01-02T00:00:00Z"),
            (ids[4], "E-school", "custom", "全校", "2000-01-01T12:00:00Z"),
            (ids[5], "F-weekly", "weekly", "Historical classroom", "2000-01-01T12:00:00Z")]
    try:
        sql("INSERT INTO teaching_reports(id,name,period,time_zone,starts_on,ends_on,payload,generated_at) VALUES " + ",".join(
            f"('{id}','{label} {name}','{period}','Asia/Shanghai','{start}','{end}',jsonb_build_object('scope_name','{scope}','fixture',true),'{generated}')"
            for id,name,period,scope,generated in rows))
        base = "/admin/reports?" + urllib.parse.urlencode({"search": label, "period":"custom", "scope":"class", "sort":"generated", "direction":"asc", "page_size":1})
        date = "&date_from=2000-01-01&date_to=2000-01-01"
        first = call("GET", base+date+"&page=1", admin)
        second = call("GET", base+date+"&page=2", admin)
        empty = call("GET", base+date+"&page=3", admin)
        check(first["total"]==2 and first["has_more"] and [row["id"] for row in first["items"]]==[ids[1]], "report UTC generation date includes start and combines period/scope/search")
        check(second["total"]==2 and not second["has_more"] and [row["id"] for row in second["items"]]==[ids[2]], "report UTC date includes last instant, excludes next midnight")
        check(empty["total"]==2 and empty["items"]==[] and not empty["has_more"], "filtered report empty page retains total")
        check(first["items"][0]["starts_on"]==start.isoformat() and first["items"][0]["time_zone"]=="Asia/Shanghai", "generation date filter preserves separate statistical period and timezone")
        check(call("GET", base+"&date_from=2000-01-01", admin)["total"]==3, "report lower UTC date bound only")
        check(call("GET", base+"&date_to=2000-01-01", admin)["total"]==3, "report upper UTC date bound only")
        call("GET", base+"&date_from=2000-01-02&date_to=2000-01-01", admin, expected=400)
        # Malformed calendar dates are rejected by the query extractor with a plaintext HTTP 400.
        malformed = call("GET", base+"&date_from=2000-02-30", admin, expected=400, decode_json=False)
        check(bool(malformed), "report malformed date rejected with HTTP 400 and a response body")
        for bad in ("not-a-date", "2041-02-29"):
            invalid_upper = call("GET", base + "&date_from=2000-01-01&date_to=" + bad, admin, expected=400, decode_json=False)
            check(bool(invalid_upper), "report malformed upper UTC day rejected")
        call("GET", base+date, ordinary, expected=403)
        detail = call("GET", f"/admin/reports/{ids[1]}", admin)
        check(detail["payload"]["fixture"] is True and detail["starts_on"]==start.isoformat(), "report snapshot and detail unaffected by filtering")
    finally:
        sql("DELETE FROM teaching_reports WHERE id IN (" + ",".join(f"'{id}'" for id in ids) + ")")


if __name__ == "__main__":
    main()
