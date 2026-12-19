"""Check real asynchronous teacher trials against an isolated, already running loopback API+worker.

Set SC_TRIAL_BASE and SC_ROLE_TEST_ADMIN_TOKEN. Uses only new synthetic accounts, one class
and one assessment. No student attempt or production URL is used.
"""
import http.cookiejar
import json
import os
import secrets
import time
import urllib.parse
import urllib.request
import uuid

base = os.environ["SC_TRIAL_BASE"].rstrip("/")
url = urllib.parse.urlsplit(base)
if url.scheme != "http" or url.hostname not in ("127.0.0.1", "localhost", "::1"):
    raise SystemExit("This test requires a disposable loopback service")

def client():
    return urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))
def call(client, path, data=None):
    raw = None if data is None else json.dumps(data).encode()
    req = urllib.request.Request(base + "/api/v1" + path, data=raw, headers={"Origin":base,"Content-Type":"application/json"})
    with client.open(req,timeout=12) as response:
        return json.load(response)

admin,teacher = client(),client()
call(admin,"/auth/admin",{"token":os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]})
name="trial-"+uuid.uuid4().hex[:10]
password=secrets.token_urlsafe(24)
call(admin,"/admin/local-accounts",{"role":"teacher","username":name,"display_name":"Synthetic Trial","password":password})
call(teacher,"/auth/local",{"username":name,"password":password})
cid=call(teacher,"/classes",{"name":"Synthetic judge queue smoke"})["id"]
q={"id":"double","type":"java","judge_mode":"stdin","prompt":"Double input","entrypoint":"Main","points":5,"tests":[{"input":"7","expected":"14","weight":1}]}
junit={"id":"compile","type":"java","language":"java","jdk_target":21,"judge_mode":"junit",
       "prompt":"JUnit compile diagnostic","entrypoint":"Main","points":10,
       "junit_classes":["PrivateFixture"],
       "junit":[{"name":"PrivateFixture.java","content":"import org.junit.jupiter.api.Test; public class PrivateFixture { @Test void hidden(){ org.junit.jupiter.api.Assertions.assertEquals(987654, Main.answer()); } }"}]}
aid=call(teacher,f"/classes/{cid}/assessments",{"title":"Synthetic trial", "mode":"homework","published":True,"config":{},"questions":[q,junit]})["id"]
revision=call(teacher,"/assessments/"+aid)["revision"]
good="import java.util.Scanner; public class Main { public static void main(String[] args){ System.out.println(new Scanner(System.in).nextInt()*2); } }"
bad="public class Main { public static void main(String[] args){ int n = ; } }"
for source,expected in [(good,"completed"),(bad,"compile_error")]:
    payload={"async_id":str(uuid.uuid4()),"revision":revision,"question_ids":["double"],"run_question":"double","stdin":"7","answers":{"double":{"files":[{"name":"Main.java","content":source}]}}}
    ticket=call(teacher,"/assessments/"+aid+"/trial",payload)["job_id"]
    assert call(teacher,"/assessments/"+aid+"/trial",payload)["job_id"]==ticket
    for _ in range(120):
        state=call(teacher,"/jobs/"+ticket)
        if state["status"] in ("completed","failed","cancelled"):
            break
        time.sleep(.5)
    assert state["status"]=="completed" and state["result"]["status"]==expected and state["tries"]==1
    if expected=="completed":
        assert state["result"]["stdout"].strip()=="14"
    print("PASS",expected,"deduplicated; single worker execution")

invalid="public class Main {\\n    static int answer() {\\n        return unknownName;\\n    }\\n}"
payload={"async_id":str(uuid.uuid4()),"revision":revision,"question_ids":["compile"],"run_question":"compile",
         "answers":{"compile":{"files":[{"name":"Main.java","content":invalid}]}}}
ticket=call(teacher,"/assessments/"+aid+"/trial",payload)["job_id"]
for _ in range(120):
    state=call(teacher,"/jobs/"+ticket)
    if state["status"] in ("completed","failed","cancelled"):
        break
    time.sleep(.5)
assert state["status"]=="completed", state["status"]
result=state["result"]
assert result["verdict"]=="compile_error" and result["score"]==0
diagnostic=result["diagnostics"][0]
assert diagnostic["file"]=="Main.java" and diagnostic["line"]==3 and diagnostic["code"]=="unknown_symbol"
public=json.dumps(result["diagnostics"],ensure_ascii=False)
assert not any(v in public for v in ["987654","PrivateFixture","unknownName","/judge/","C:\\\\"])
assert not result.get("stderr") and not result.get("stdout")
print("PASS real asynchronous JUnit teacher compile error: Main.java:3, student-safe reason")
