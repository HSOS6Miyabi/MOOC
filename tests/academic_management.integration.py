"""Exercise academic administration and the teaching class lifecycle against PostgreSQL and the HTTP API."""
import json
import os
import subprocess
import sys
import urllib.error
import urllib.request
import uuid

ROOT = sys.argv[1].rstrip("/") + "/api/v1"
DB = os.environ["DATABASE_URL"]
prefix = "academic-" + uuid.uuid4().hex[:12]
users = {role: str(uuid.uuid4()) for role in ("admin", "teacher", "student", "other")}
tokens = {role: uuid.uuid4().hex for role in users}
classes, organizations, periods = [], [], []
collection = str(uuid.uuid4())
assessment = str(uuid.uuid4())
question = str(uuid.uuid4())
attempts = [str(uuid.uuid4()), str(uuid.uuid4())]
checks = 0

def sql(statement):
    return subprocess.check_output(["psql", DB, "-v", "ON_ERROR_STOP=1", "-Atq", "-c", statement], text=True).strip()

def check(condition, label):
    global checks
    assert condition, label
    checks += 1
    print("PASS", label, flush=True)

def call(path, who="admin", body=None, expected=200, method=None):
    method = method or ("GET" if body is None else "POST")
    req = urllib.request.Request(ROOT + path, method=method,
        data=json.dumps(body).encode() if body is not None else None,
        headers={"Cookie": "smartcourse_session=" + tokens[who],
                 "Origin": "http://localhost:5173", "Content-Type": "application/json"})
    try:
        result = urllib.request.urlopen(req, timeout=30)
    except urllib.error.HTTPError as error:
        result = error
    with result:
        data = result.read()
        check(result.status == expected, f"{method} {path}: {result.status}, expected {expected}, {data[:250]}")
        return json.loads(data) if data else None

def catalog(body):
    result = call("/admin/academic-catalog", body=body)
    return result["ids"][0]

def main():
    for role, user in users.items():
        platform = "teacher" if role == "other" else role
        sql(f"INSERT INTO users(id,username,display_name,platform_role) VALUES('{user}','{prefix}-{role}','Academic {role}','{platform}');"
            f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{tokens[role]}','{user}',now()+interval '1 hour');")
    call("/academic-catalog", "student", expected=403)
    parent = None
    for kind in ("college", "department", "major", "grade", "administrative_class"):
        parent = catalog({"kind":kind,"name":prefix+" "+kind,"parent_id":parent})
        organizations.append(parent)
    org = organizations[-1]
    year = catalog({"kind":"year","name":prefix,"starts_on":"2090-01-01","ends_on":"2090-12-31"})
    periods.append(year)
    term = catalog({"kind":"term","name":"Spring","parent_id":year,"starts_on":"2090-01-01","ends_on":"2090-06-30"})
    periods.append(term)
    call("/admin/academic-catalog", body={"kind":"term","name":"Overlap","parent_id":year,"starts_on":"2090-06-01","ends_on":"2090-07-01"}, expected=400)
    call("/admin/academic-catalog", "teacher", {"kind":"college","name":prefix}, expected=403)
    import_row = {"username":prefix+"-import","display_name":"Imported learner","role":"student","student_no":"0001","organization_id":org}
    call("/admin/users/import","teacher",{"rows":[import_row]},expected=403)
    call("/admin/users/import",body={"rows":[import_row,import_row]},expected=400)
    for invalid in ({"username":"汉"*67}, {"username":123}, {"organization_id":"invalid"}):
        call("/admin/users/import",body={"rows":[import_row,{**import_row,**invalid}]},expected=400)
    check(sql(f"SELECT count(*) FROM users WHERE username='{prefix}-import'")=="0","duplicate import rolls back")
    sql(f"INSERT INTO identity_aliases(account_name,identity_source,user_id) VALUES('{prefix}-alias','legacy','{users['student']}')")
    call("/admin/users/import",body={"rows":[{**import_row,"username":prefix+"-alias"}]},expected=400)
    check(sql(f"SELECT count(*) FROM users WHERE username='{prefix}-alias'")=="0","import does not recreate merged identities")
    call("/admin/users/import",body={"rows":[import_row]})
    imported = sql(f"SELECT id FROM users WHERE username='{prefix}-import'")
    check(bool(imported),"account is imported")
    tokens["import"] = uuid.uuid4().hex
    sql(f"INSERT INTO sessions(token,user_id,expires_at) VALUES('{tokens['import']}','{imported}',now()+interval '1 hour')")
    confirmation = {"id":imported,"username":prefix+"-import","expected_role":"student","expected_enabled":True}
    call("/admin/users/bulk",body={"user_ids":[imported],"role":"admin"},expected=400)
    call("/admin/users/bulk",body={"user_ids":[imported],"role":"admin","confirm_accounts":[confirmation]},expected=400)
    call("/admin/users/bulk",body={"user_ids":[imported],"role":"teacher","enabled":False,"organization_id":org,"confirm_accounts":[confirmation]})
    check(sql(f"SELECT platform_role||':'||enabled::text FROM users WHERE id='{imported}'")=="teacher:false","bulk role and account state")
    check(sql(f"SELECT count(*) FROM sessions WHERE user_id='{imported}'")=="0","disabled account session revoked")
    call("/me","import",expected=401)
    call("/admin/users/bulk",body={"user_ids":[imported],"enabled":True,"role":"student","confirm_accounts":[confirmation]},expected=400)
    confirmation.update(expected_role="teacher",expected_enabled=False)
    call("/admin/users/bulk",body={"user_ids":[imported],"enabled":True,"role":"student","confirm_accounts":[confirmation]})
    rows=[{"name":prefix+" first","period_id":term,"organization_id":org},{"name":prefix+" second","period_id":term}]
    call("/classes/bulk","teacher",{"rows":[rows[0],{"name":""}]},expected=400)
    check(sql(f"SELECT count(*) FROM classes WHERE name LIKE '{prefix}%'")=="0","invalid class batch rolls back")
    classes.extend(call("/classes/bulk","teacher",{"rows":rows})["ids"])
    source, second=classes
    call(f"/classes/{source}/members/bulk","student",{"rows":[{"username":prefix+"-student"}]},expected=403)
    call(f"/classes/{source}/members/bulk","teacher",{"rows":[{"username":prefix+"-student","status":"pending"},{"username":prefix+"-import"}]})
    call(f"/classes/{source}/members/bulk","teacher",{"rows":[{"username":prefix+"-student","status":"active","approve_only":True}]})
    call(f"/classes/{source}/members/bulk","teacher",{"rows":[{"username":prefix+"-import","status":"removed"}]})
    check(sql(f"SELECT status FROM members WHERE class_id='{source}' AND user_id='{imported}'")=="removed","bulk removal")
    call(f"/classes/{source}/academic","teacher",{"organization_id":org,"period_id":term})
    call(f"/classes/{source}/academic","teacher",{"organization_id":None})
    check(sql(f"SELECT period_id FROM classes WHERE id='{source}'")==term,"partial academic update preserves the term")
    call(f"/classes/{source}/academic","teacher",{"organization_id":org})
    sql(f"""
        INSERT INTO collections(id,owner_id,kind,name,published) VALUES('{collection}','{users['teacher']}','course','Academic course',true);
        INSERT INTO class_collections(class_id,collection_id) VALUES('{source}','{collection}'),('{second}','{collection}');
        INSERT INTO question_bank(id,class_id,spec) VALUES('{question}','{source}','{{"prompt":"Question"}}');
        INSERT INTO assessments(id,class_id,title,mode,config,questions,published) VALUES
        ('{assessment}','{source}','Homework','homework','{{"score_policy":"highest"}}','[{{"id":"q","points":10}}]',true);
        INSERT INTO attempts(id,assessment_id,user_id,status,questions,score,deadline,submitted_at,session_token) VALUES
        ('{attempts[0]}','{assessment}','{users['student']}','graded','[{{"id":"q","points":10}}]',9,now(),now()-interval '1 hour','academic-test'),
        ('{attempts[1]}','{assessment}','{users['student']}','graded','[{{"id":"q","points":10}}]',5,now(),now(),'academic-test');
    """)
    grades=call(f"/classes/{source}/gradebook","teacher")
    check(len(grades["students"])==1 and grades["students"][0]["total_score"]==9,"gradebook selects highest score")
    call(f"/classes/{source}/gradebook","student",expected=403)
    rules={"weights":[60,0,40],"absence":"zero","levels":[{"minimum":90,"label":"Excellent"},{"minimum":0,"label":"Other"}]}
    call(f"/classes/{source}/grade-calculation","teacher",rules,method="PATCH")
    calculated=call(f"/classes/{source}/grade-calculation","teacher")
    check(calculated["rules"]==rules and calculated["items"][0]["score"]==90 and calculated["items"][0]["level"]=="Excellent","gradebook and configured weighted grade agree")
    copy=call(f"/classes/{source}/copy","teacher",{"name":prefix+" copy","period_id":term})["ids"][0]
    classes.append(copy)
    check(call(f"/classes/{copy}/grade-calculation","teacher")["rules"]==rules,"copy preserves grade rules")
    check(sql(f"SELECT count(*) FROM question_bank WHERE class_id='{copy}'")=="1","copy question bank")
    check(sql(f"SELECT count(*) FROM assessments WHERE class_id='{copy}' AND NOT published")=="1","copy unpublished assessment")
    check(sql(f"SELECT count(*) FROM members WHERE class_id='{copy}'")=="1","copy excludes original students")
    check(sql(f"SELECT count(*) FROM class_collections WHERE class_id='{copy}' AND collection_id='{collection}'")=="1","copy shared collection")
    call(f"/classes/{source}/transfer","teacher",{"username":prefix+"-other"})
    check(sql(f"SELECT owner_id FROM classes WHERE id='{source}'")==users["other"],"class ownership transferred")
    call(f"/collections/{collection}/transfer","teacher",{"username":prefix+"-other","retain_collaboration":True})
    check(sql(f"SELECT owner_id FROM collections WHERE id='{collection}'")==users["other"],"collection ownership transferred")
    call(f"/classes/{source}/delete","teacher",{},expected=403)
    joined=sql(f"SELECT joined_at FROM members WHERE class_id='{source}' AND user_id='{users['student']}'")
    call(f"/classes/{source}/delete","other",{})
    call(f"/classes/{source}","student",expected=403)
    call("/course-templates",body={"class_id":source,"name":prefix+" deleted"},expected=403)
    call("/admin/reports",body={"name":prefix+" deleted","starts_on":"2020-01-01","ends_on":"2020-01-02","class_id":source},expected=400)
    check(not any(row["id"]==source for row in call("/classes","admin")["items"]),"deleted class hidden from active directory")
    check(any(row["id"]==source for row in call("/recycle-bin?kind=class","other")["items"]),"class appears in recycle bin")
    call(f"/recycle-bin/class/{source}/restore","teacher",{},expected=404)
    call(f"/recycle-bin/class/{source}/restore","other",{})
    call(f"/classes/{source}","student")
    check(sql(f"SELECT joined_at FROM members WHERE class_id='{source}' AND user_id='{users['student']}'")==joined,"restoration preserves enrollment date")
    call(f"/classes/{source}/delete","other",{})
    sql(f"UPDATE classes SET deleted_at=now()-interval '91 days' WHERE id='{source}'; SELECT maintain_class_retention(90); SELECT maintain_asset_retention(24,90)")
    check(sql(f"SELECT count(*) FROM classes WHERE id='{source}' AND purged_at IS NOT NULL")=="1","class automatically expires")
    call(f"/recycle-bin/class/{source}/restore","other",{},expected=404)
    check(sql(f"SELECT count(*) FROM class_grade_rules WHERE class_id='{source}'")=="0","expired class grade rules are removed")
    check(sql(f"SELECT count(*) FROM class_collections WHERE class_id='{second}' AND collection_id='{collection}'")=="1","shared course retained by another class")
    print(f"PASS {checks} academic management checks",flush=True)

try:
    main()
finally:
    # Keep fixture cleanup independent of which assertion failed.
    sql(f"""
        DELETE FROM audit_log WHERE actor_id IN (SELECT id FROM users WHERE username LIKE '{prefix}%');
        DELETE FROM attempts WHERE assessment_id IN (SELECT a.id FROM assessments a JOIN classes c ON c.id=a.class_id WHERE c.name LIKE '{prefix}%');
        DELETE FROM assessments WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '{prefix}%');
        DELETE FROM question_bank WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '{prefix}%');
        DELETE FROM class_collections WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '{prefix}%');
        DELETE FROM members WHERE class_id IN (SELECT id FROM classes WHERE name LIKE '{prefix}%');
        DELETE FROM classes WHERE name LIKE '{prefix}%';
        DELETE FROM collaborators WHERE collection_id='{collection}';
        DELETE FROM collections WHERE id='{collection}';
        DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE username LIKE '{prefix}%');
        DELETE FROM identity_aliases WHERE user_id IN (SELECT id FROM users WHERE username LIKE '{prefix}%');
        DELETE FROM users WHERE username LIKE '{prefix}%';
    """)
    for entry in reversed(periods):
        sql(f"DELETE FROM academic_periods WHERE id='{entry}'")
    for entry in reversed(organizations):
        sql(f"DELETE FROM organization_units WHERE id='{entry}'")
