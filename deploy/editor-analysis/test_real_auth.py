"""Use NEW synthetic accounts, a disposable authenticated API, and a loopback WS gateway."""
import asyncio,os,uuid,time,secrets,json
from aiohttp import ClientSession,CookieJar,WSServerHandshakeError
from pathlib import Path
API="http://127.0.0.1:18642"
GATE=os.getenv("TEST_GATEWAY","http://127.0.0.1:18645")
async def req(c,path,data=None,method=None):
 async with c.request(method or ("GET" if data is None else "POST"),API+"/api/v1"+path,json=data,headers={"Origin":API}) as r:
    if not 200<=r.status<300:raise AssertionError(str(r.status)+" "+path+" "+(await r.text())[:200])
    return await r.json()
async def run():
 async with ClientSession(cookie_jar=CookieJar(unsafe=True)) as admin,ClientSession(cookie_jar=CookieJar(unsafe=True)) as t,ClientSession(cookie_jar=CookieJar(unsafe=True)) as s,ClientSession(cookie_jar=CookieJar(unsafe=True)) as other:
    await req(admin,"/auth/admin",{"token":os.environ["SC_ROLE_TEST_ADMIN_TOKEN"]})
    names={}
    for role,c in (("teacher",t),("student",s),("outsider",other)):
        n=role+"-"+uuid.uuid4().hex[:9];p=secrets.token_urlsafe(24);names[role]=n
        await req(admin,"/admin/local-accounts",dict(role="student" if role=="outsider" else role,username=n,display_name=n,password=p))
        await req(c,"/auth/local",dict(username=n,password=p))
    cid=(await req(t,"/classes",dict(name="WS synthetic private lab")))["id"]
    await req(t,f"/classes/{cid}/members",dict(username="local:"+names["student"],role="student",status="active"))
    def q(k,lang="python"):
        return dict(id=k,type="java",language=lang,entrypoint={"java":"Main","python":"main.py","kotlin":"MainKt"}[lang],judge_mode="stdin",prompt="Compute "+lang,points=4,tests=[dict(input="3",expected="6",weight=1)])
    aid=(await req(t,f"/classes/{cid}/assessments",dict(title="Scoped static tooling",mode="lab",published=True,config={},questions=[q("q1"),q("q2","kotlin"),q("q3","java")])))["id"]
    attempt=(await req(s,f"/assessments/{aid}/start",{}))["attempt_id"]
    uri=f"/editor-ws/attempts/{attempt}/q1"
    async def connect(c,uri=uri,origin=API):
        ws=await c.ws_connect(GATE+uri,headers={"Origin":origin});await ws.send_json(dict(page=str(uuid.uuid4())));return ws,await ws.receive_json(timeout=5)
    for user,path,origin in [(s,uri,"https://invalid.test"),(other,uri,API),(s,f"/editor-ws/assessments/{aid}/q1",API),(s,f"/editor-ws/attempts/{attempt}/absent",API)]:
        try:await connect(user,path,origin)
        except WSServerHandshakeError as e:assert e.status in (400,403,404),e.status
        else:raise AssertionError("unauthorized")
    w,hi=await connect(s);assert hi["role"]=="writer"
    text="import scipy.optimize as opt\nopt.minim"
    await w.send_json(dict(op="update",name="main.py",base=0,text=text));assert (await w.receive_json())["rev"]==1
    await w.send_json(dict(op="completion",id=1,name="main.py",rev=1,offset=len(text)))
    result=await w.receive_json(timeout=25);assert result["type"]=="result" and any(i["label"]=="minimize" for i in result["data"]),result.get("type")
    await w.close();tw,th=await connect(t,f"/editor-ws/assessments/{aid}/q1");assert th["role"]=="writer";await tw.close()
    if os.getenv("SC_RUN_BROWSER")=="1":
        await req(t,f"/classes/{cid}/members",dict(username="local:"+names["outsider"],role="student",status="active"))
        otherid=(await req(other,f"/assessments/{aid}/start",{}))["attempt_id"]
        # Use new browser-specific attempts and keep test credentials in the subprocess env only.
        aid2=(await req(t,f"/classes/{cid}/assessments",dict(title="Scientific browser canary",mode="lab",published=True,config={},questions=[q("q1"),q("q2","kotlin"),q("q3","java")])))["id"]
        roster=[]
        for c in (s,other):
            aid3=(await req(c,f"/assessments/{aid2}/start",{}))["attempt_id"]
            cookie=next(v.value for v in c.cookie_jar if v.key=="smartcourse_session")
            roster.append([aid3,cookie])
        await asyncio.sleep(32) # one-slot fixture preserves previous user resume lease for 30s
        proc=await asyncio.create_subprocess_exec("node","frontend/tests/lsp_browser_e2e.cjs",env={**os.environ,"SC_BROWSER_ROSTER":json.dumps(roster)})
        assert await proc.wait()==0,"Browser semantic acceptance failed"
    print("PASS actual API auth/cookies, teacher grant, student owner grant, unrelated user/teacher route/wrong origin/missing question denied, real Pyright scipy completion")
if __name__=="__main__":asyncio.run(run())
