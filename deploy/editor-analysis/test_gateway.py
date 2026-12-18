"""Real WS and worker HTTP sockets; simulated authenticated grant here, separate tests cover real app routes."""
import asyncio,os,uuid,secrets,tempfile,sys,contextlib
from pathlib import Path
from aiohttp import web,ClientSession,WSMsgType
import gateway,worker
stage=Path(sys.argv[1]).resolve()
async def bind(app):
 r=web.AppRunner(app);await r.setup();site=web.TCPSite(r,"127.0.0.1",0);await site.start()
 return r,site._server.sockets[0].getsockname()[1]
async def test():
 os.environ.update(LSP_ORIGINS="http://fixture.invalid",LSP_WORKER_SECRET=secrets.token_urlsafe(32),PYRIGHT_CLI=str(stage/"pyright/node_modules/pyright/langserver.index.js"),LSP_PY_TYPES=os.pathsep.join(map(str,[stage/"type-stubs",stage/"python/Lib/site-packages"])))
 runner,port=await bind(worker.app());grant_ok=True; origin="http://fixture.invalid"
 async def grant(r,kind,id,q):
    if not grant_ok or r.cookies.get("smartcourse_session") not in ("fixtureA","fixtureB"):raise web.HTTPForbidden()
    return dict(user=r.cookies["smartcourse_session"],experiment=id,attempt=id,question=q,language="python",jdk=21)
 gateway.TTL=.6;g=gateway.Gateway(auth=grant,workers=["http://127.0.0.1:"+str(port)]);gw,gport=await bind(g.app())
 lab=str(uuid.uuid4())
 async with ClientSession() as c:
    async def connect(user="fixtureA",id=lab,q="q1",resume=None):
        ws=await c.ws_connect(f"http://127.0.0.1:{gport}/editor-ws/attempts/{id}/{q}",headers={"Origin":origin,"Cookie":"smartcourse_session="+user})
        await ws.send_json({"page":str(uuid.uuid4()),"resume":resume})
        return ws,await ws.receive_json(timeout=6)
    async def ask(ws,**data):
        await ws.send_json(data);return await ws.receive_json(timeout=17)
    a,hi=await connect();assert hi["role"]=="writer"
    text="import numpy as np\nnp.arr";doc="main.py"
    ack=await ask(a,op="update",name=doc,text=text,base=0);assert ack["rev"]==1
    b,hb=await connect();assert hb["role"]=="reader"
    res=await ask(b,op="update",name=doc,text="no",base=1);assert res["type"]=="conflict"
    res=await ask(a,op="completion",id=1,name=doc,rev=1,offset=len(text));assert any(i["label"]=="array" for i in res["data"])
    res=await ask(b,op="takeover");assert res["role"]=="writer";tk=res["ticket"];assert (await a.receive_json())["role"]=="reader"
    assert (await ask(a,op="update",name=doc,text="no",base=1))["type"]=="conflict"
    # A different user or a different experiment never obtains even the old in-memory source.
    for kw in (dict(user="fixtureB"),dict(id=str(uuid.uuid4())),dict(q="q2")):
        x,_=await connect(**kw);assert (await ask(x,op="read",name=doc))["text"] is None;await x.close()
    await b.close();n,hn=await connect(resume=tk);assert hn["role"]=="writer"
    assert (await ask(n,op="read",name=doc))["text"]==text
    assert (await ask(n,op="update",name=doc,base=0,text="stale"))["type"]=="conflict"
    await n.close();await a.close();await asyncio.sleep(2)
    assert not g.sessions and worker.slot.id is None
    new,_=await connect(resume=tk);assert (await ask(new,op="read",name=doc))["text"] is None
    grant_ok=False
    await new.send_json(dict(op="read",name=doc));closed=await new.receive(timeout=4);assert closed.type in (WSMsgType.CLOSE,WSMsgType.CLOSED),closed
    try:await connect()
    except Exception:pass
    else:raise AssertionError("invalid grant accepted")
    await new.close()
 await gw.cleanup();await runner.cleanup()
 print("PASS real WS, reader, explicit takeover, stale rejection, scoped source separation, authenticated resume, expiry/worker cleanup and real Pyright completion")
asyncio.run(test())
