"""Hosted nonproduction real editor gateway + exact isolated worker/browser fixture."""
import argparse
import asyncio
from contextlib import AsyncExitStack
import json
import math
import os
from pathlib import Path
import secrets
import statistics
import subprocess
import sys
import time
import uuid

from aiohttp import ClientConnectionError, ClientSession, WSServerHandshakeError, web
ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / "deploy/editor-analysis"))
from gateway import Gateway

PORT = 5279
ORIGIN = f"http://127.0.0.1:{PORT}"
WORKER_MEMORY = 1468006400
MARKED = {
    "completion": ('class Probe { int f(){ return "fixture".len|; } }', "length"),
    "signature": ('class Probe { String f(){ return "fixture".substring(|); } }', "substring"),
    "hover": ('class Probe { int f(){ return "fixture".length|(); } }', "length"),
    "diagnostics": ('class Probe { int f(){ return "not int"; } }|', None),
}


def docker(*args):
    return subprocess.run(["docker", *args], text=True, check=True,
                          capture_output=True, timeout=30).stdout.strip()


def cgroup_usage(container):
    return int(docker("exec", container, "cat", "/sys/fs/cgroup/memory.current"))


def host_pid(container):
    listing = docker("top", container, "-eo", "pid,args").splitlines()[1:]
    pids = [line.split()[0] for line in listing if "--serve-interactive-v1" in line]
    assert len(pids) <= 1, "more than one resident child in a single lease worker"
    return pids[0] if pids else None


async def start_worker(stack, image, secret, resident):
    container = await asyncio.to_thread(docker, "run", "-d", "--read-only", "--init",
        "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=96",
        "--memory=1400m", "--cpus=1.5", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=256m",
        "-p", "127.0.0.1::8082", "-e", "LSP_WORKER_SECRET=" + secret,
        "-e", "LSP_STATIC_DIAGNOSTICS=1", "-e", "LSP_JAVA_INTERACTIVE_TEST_TRACE=1",
        "-e", "LSP_JAVA_INTERACTIVE_WARM=" + ("1" if resident else "0"), image)
    stack.push_async_callback(asyncio.to_thread, docker, "rm", "-f", container)
    record = (json.loads(await asyncio.to_thread(docker, "inspect", container)))[0]
    policy = record["HostConfig"]
    assert policy["Memory"] == WORKER_MEMORY and policy["PidsLimit"] == 96
    assert policy["ReadonlyRootfs"] and not policy["Privileged"] and policy["CapDrop"] == ["ALL"]
    assert record["Config"]["User"] == "10004:10004"
    port = (await asyncio.to_thread(docker, "port", container, "8082/tcp")).removeprefix("127.0.0.1:")
    assert port.isdecimal()
    base = "http://127.0.0.1:" + port
    end = time.monotonic() + 20
    async with ClientSession() as client:
        while True:
            try:
                async with client.post(base+"/touch", headers={"Authorization":"Bearer "+secret},
                                       json={"lease":secrets.token_urlsafe(24)}, timeout=2) as r:
                    assert r.status == 409, "unallocated lease was not refused"
                    break
            except (ConnectionError, ClientConnectionError, TimeoutError):
                if time.monotonic() >= end:
                    raise
                await asyncio.sleep(0.10)  # isolated startup readiness only, outside measurement
    return container, base


async def authorize(request, kind, attempt, question):
    user = request.cookies.get("smartcourse_session", "")
    if (request.headers.get("Origin") != ORIGIN or user not in ("student-fixture","teacher-fixture","browser-fixture")
            or kind != "attempts" or question != "coding"):
        raise web.HTTPForbidden()
    return dict(user=user, experiment=attempt, attempt=attempt, question=question, language="java", jdk=25)


async def connection(stack, client, user):
    path = f"{ORIGIN}/editor-ws/attempts/{uuid.uuid4()}/coding"
    ws = await stack.enter_async_context(client.ws_connect(path, headers={
        "Origin":ORIGIN, "Cookie":"smartcourse_session="+user,
    }))
    await ws.send_json({"page":str(uuid.uuid4())})
    assert (await ws.receive_json(timeout=4))["role"] == "writer"
    return ws


async def ask(ws, op, iteration):
    source, token = MARKED[op]
    left, right = source.split("|", 1)
    content = left + right + "\n" * (1 + iteration % 2)
    # Existing gateway document revisions are independent per filename.
    name = f"Probe-{op}.java"
    await ws.send_json({"op":"read", "name":name})
    state = await ws.receive_json(timeout=5)
    assert state["type"] == "state", state
    version = state["rev"]
    if state["text"] != content:
        await ws.send_json({"op":"update","name":name,"text":content,"base":version})
        ack = await ws.receive_json(timeout=5)
        assert ack["type"] == "ack", ack
        version = ack["rev"]
    at = time.monotonic()
    await ws.send_json({"op":op,"id":iteration,"name":name,"rev":version,
                        "offset":len(left.encode("utf-16-le"))//2})
    reply = await ws.receive_json(timeout=20)
    elapsed = (time.monotonic() - at) * 1000
    if reply["type"] != "result":
        return reply, elapsed
    out = reply["data"]
    if op == "completion":
        assert any(item["label"] == token for item in out)
    elif op == "signature":
        assert any(token in item["label"] for item in out["signatures"])
    elif op == "hover":
        assert token in out
    else:
        assert isinstance(out,list) and out
    # Capability/resolve tokens are random on every genuine result.
    if isinstance(out, list):
        out = [{k:v for k,v in item.items() if k != "token"} for item in out]
    return out, elapsed


def summarize(samples):
    return dict(n=len(samples), median_ms=round(statistics.median(samples),3),
                p95_ms=round(sorted(samples)[math.ceil(len(samples)*.95)-1],3))


def payload_fixture(app, module):
    async def module_file(_request):
        return web.FileResponse(module)
    app.router.add_get("/fixture/editorSession.js", module_file)
    async def entry(_request):
        body = """<!doctype html><textarea id=code disabled></textarea><output id=result></output>
<script type=module>
import {EditorSession} from '/fixture/editorSession.js';
const doc=document.querySelector('#code'), out=document.querySelector('#result');
const scope={kind:'attempts',id:crypto.randomUUID(),question:'coding'};
const change=()=>{doc.disabled=session.role!=='writer';};
const session=new EditorSession(scope,change);
const seed='class Probe { int f(){ return "fixture".; } }';
doc.value=seed;
doc.addEventListener('input', async ()=>{
 const text=doc.value, offset=doc.selectionStart;
 const at=performance.now();
 session.set('Probe.java',text);
 const result=await session.ask('Probe.java',text,offset,'completion');
 if(text===doc.value&&result?.some(r=>r.label==='length')){
   out.textContent='length';out.dataset.ms=String(performance.now()-at);
 }
});
window.fixtureFocus=()=>{
 const i=doc.value.indexOf('".')+2;
 doc.focus();doc.setSelectionRange(i,i);
};
</script>"""
        response = web.Response(text=body, content_type="text/html")
        response.set_cookie("smartcourse_session","browser-fixture",httponly=True,samesite="Strict")
        return response
    app.router.add_get("/fixture", entry)


async def arm(args, resident):
    async with AsyncExitStack() as stack:
        secret = secrets.token_urlsafe(32)
        os.environ.update(LSP_ORIGINS=ORIGIN,LSP_WORKER_SECRET=secret,LSP_STATIC_DIAGNOSTICS="1",LSP_DIAGNOSTICS="1")
        hosts=[await start_worker(stack,args.image,secret,resident) for _ in range(2)]
        containers=[x[0] for x in hosts]
        gateway=Gateway(auth=authorize,workers=[x[1] for x in hosts],resume_ttl=0.35)
        app=gateway.app()
        payload_fixture(app, Path(args.module))
        runner=web.AppRunner(app)
        await runner.setup()
        stack.push_async_callback(runner.cleanup)
        await web.TCPSite(runner,"127.0.0.1",PORT).start()
        client=await stack.enter_async_context(ClientSession())
        try:
            await client.ws_connect(f"{ORIGIN}/editor-ws/attempts/{uuid.uuid4()}/coding",
                                    headers={"Origin":ORIGIN})
        except WSServerHandshakeError as error:
            assert error.status == 403
        else:
            raise AssertionError("anonymous fixture crossed the real gateway")

        first=[]
        steady={k:[] for k in MARKED}
        semantic={}
        async with AsyncExitStack() as sessions:
            ws=[await connection(sessions,client,r) for r in ("student-fixture","teacher-fixture")]
            for index in range(6):
                for op in MARKED:
                    replies=await asyncio.gather(*(ask(peer,op,index) for peer in ws))
                    for role,(value,ms) in enumerate(replies):
                        if isinstance(value,dict) and value.get("type")=="unavailable":
                            for container in containers:
                                logs = await asyncio.to_thread(subprocess.run,
                                    ["docker","logs","--tail","30",container],
                                    capture_output=True,text=True,timeout=5)
                                print(logs.stdout,logs.stderr,file=sys.stderr)
                            raise AssertionError(("unexpected available-lane failure",resident,op,index,role,value))
                        semantic[(index,op,role)]=value
                        (first if index==0 and op=="completion" else steady[op]).append(ms)
            extra=await connection(sessions,client,"browser-fixture")
            saturation,_=await ask(extra,"completion",0)
            assert saturation["type"]=="unavailable" and saturation["reason"]=="capacity"
            first_mem=[await asyncio.to_thread(cgroup_usage,c) for c in containers]
            pids=[await asyncio.to_thread(host_pid,c) for c in containers]
            assert all(bool(pid)==resident for pid in pids)
            if resident:
                # Only kill exact test-role Java children inside this disposable
                # job. The lease remains active; next completion must recover.
                await asyncio.to_thread(docker,"exec",containers[0],"python","-c",
                    "import os,signal; roots=[p for p in os.listdir('/proc') if p.isdigit() and os.path.isfile('/proc/'+p+'/cmdline') and b'--serve-interactive-v1' in open('/proc/'+p+'/cmdline','rb').read().split(bytes([0]))]; assert len(roots)==1; os.kill(int(roots[0]),signal.SIGKILL)")
                recovered,_=await ask(ws[0],"completion",99)
                assert recovered == semantic[(0,"completion",0)]
            # aiohttp drives automatic control frame replies inside receive();
            # leave a reader active during fixture idle, as Chromium does itself.
            controls = [asyncio.create_task(peer.receive()) for peer in (*ws, extra)]
            try:
                await asyncio.sleep(22)
                assert not any(control.done() for control in controls), "unexpected close or data during idle"
            finally:
                for control in controls:
                    control.cancel()
                await asyncio.gather(*controls, return_exceptions=True)
            assert [await asyncio.to_thread(host_pid,c) for c in containers]==[None,None]
            idle_mem=[await asyncio.to_thread(cgroup_usage,c) for c in containers]
            restored,_=await ask(ws[0],"completion",100)
            assert restored == semantic[(0,"completion",0)]
        # Close all previous leases before the true Chromium first-key fixture.
        await asyncio.sleep(0.6)
        proc=await asyncio.create_subprocess_exec("node",args.browser,
                    stdout=asyncio.subprocess.PIPE,stderr=asyncio.subprocess.PIPE)
        try:
            out,err=await asyncio.wait_for(proc.communicate(),35)
        finally:
            if proc.returncode is None:
                proc.kill()
                await proc.wait()
        if proc.returncode:
            raise RuntimeError(err.decode()[-1500:])
        return semantic, dict(first=summarize(first), steady={op:summarize(v) for op,v in steady.items()},
            active_cgroup_bytes=first_mem,idle_cgroup_bytes=idle_mem,browser=json.loads(out))


async def main(args):
    cold,a=await arm(args,False)
    warm,b=await arm(args,True)
    assert cold==warm, "opt-in changed real gateway hint data"
    print(json.dumps({"stock":a,"resident":b,
          "scope":"real browser EditorSession, gateway and isolated HTTP workers; fixture auth only; no production"},
          indent=2))


if __name__=="__main__":
    p=argparse.ArgumentParser()
    p.add_argument("--image",required=True)
    p.add_argument("--module",required=True)
    p.add_argument("--browser",required=True)
    asyncio.run(main(p.parse_args()))
