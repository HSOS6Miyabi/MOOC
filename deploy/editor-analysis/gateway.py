"""Trusted WS gateway. No LSP listening socket or student-controlled URI is exposed."""
import asyncio,contextlib,hmac,os,re,secrets,time,uuid
from urllib.parse import quote
from aiohttp import web,ClientSession,ClientTimeout

TTL=30
def diagnostics(label,op="",status=""):
 if os.getenv("LSP_DIAGNOSTICS")=="1":print("editor:",label,op,status,flush=True)

class Session:
 def __init__(self):
    self.writer=None;self.ticket=None;self.peers={};self.docs={};self.workers={}
    self.idle=None;self.revoked=False;self.lock=asyncio.Lock();self.questions={}
class Gateway:
 def __init__(self,auth=None,workers=None):
    self.sessions={};self.cleanup_jobs=set();self.auth=auth or self.check;self.worker_urls=workers or [s.rstrip("/") for s in os.environ["LSP_WORKERS"].split(",")]
    self.worker_secret=os.environ["LSP_WORKER_SECRET"];self.origins=set(os.environ["LSP_ORIGINS"].split(","))
    self.static_diagnostics=os.getenv("LSP_STATIC_DIAGNOSTICS","0")=="1"
    if len(self.worker_secret)<32 or not self.origins:raise ValueError("Missing gateway settings")
 async def check(self,request,kind,id,q):
    if request.headers.get("Origin") not in self.origins:raise web.HTTPForbidden()
    headers={"Cookie":"smartcourse_session="+request.cookies.get("smartcourse_session",""),"Origin":request.headers["Origin"]}
    u=os.environ["SMARTCOURSE_INTERNAL_API"].rstrip("/")+f"/api/v1/{kind}/{id}/editor-context/"+quote(q,safe="")
    async with self.client.get(u,headers=headers,allow_redirects=False) as r:
        if r.status!=200:raise web.HTTPForbidden()
        grant=await r.json()
    return grant
 async def rpc(self,worker,op,data):
    url,lease=worker
    async with self.client.post(url+"/"+op,headers={"Authorization":"Bearer "+self.worker_secret},json={**data,"lease":lease}) as r:
        if r.status!=200:diagnostics("worker-http",op,r.status);raise RuntimeError(str(r.status))
        return await r.json()
 async def allocate(self,s,q,grant):
    if q in s.workers:return s.workers[q]
    for old,w in list(s.workers.items()):
        if old not in s.questions.values():
            with contextlib.suppress(Exception):await self.rpc(w,"close",{})
            del s.workers[old]
    for url in self.worker_urls:
        w=(url,secrets.token_urlsafe(24))
        try:await self.rpc(w,"start",{"language":grant["language"],"jdk":grant["jdk"]})
        except Exception:continue
        s.workers[q]=w;return w
    raise RuntimeError("capacity or language unavailable")
 async def clean(self,key,s):
    if self.sessions.get(key) is not s:return
    del self.sessions[key]
    for _,w in list(s.workers.items()):
        with contextlib.suppress(Exception):await self.rpc(w,"close",{})
    s.docs.clear();s.workers.clear()
 def revoke(self,key,s):
    if s.revoked:return
    s.revoked=True
    async def teardown():
        sockets=[sock for _,sock in s.peers.values()]
        await asyncio.gather(*(sock.close(code=1008,message=b"Access revoked") for sock in sockets),return_exceptions=True)
        await self.clean(key,s)
    job=asyncio.create_task(teardown());self.cleanup_jobs.add(job);job.add_done_callback(self.cleanup_jobs.discard)
 async def handle(self,r):
    if r.headers.get("Origin") not in self.origins:raise web.HTTPForbidden()
    kind,id,q=r.match_info["kind"],r.match_info["id"],r.match_info["q"]
    if kind not in ("attempts","assessments") or len(q)>120 or not q or "/" in q:raise web.HTTPBadRequest()
    try:uuid.UUID(id)
    except ValueError:raise web.HTTPBadRequest()
    g=await self.auth(r,kind,id,q);key=(g["user"],g["experiment"],g.get("attempt"))
    if key not in self.sessions and (len(self.sessions)>=96 or sum(k[0]==key[0] for k in self.sessions)>=4):raise web.HTTPTooManyRequests()
    s=self.sessions.setdefault(key,Session());s.idle=None
    ws=web.WebSocketResponse(max_msg_size=400000,heartbeat=15,compress=False)
    await ws.prepare(r); peer=secrets.token_urlsafe(18); tab=None
    async def role():
        return "writer" if peer==s.writer else "reader"
    pending={};reqtime=time.monotonic();count=0
    async def respond(i,doc,rev,op,req,w):
        try:
            data=await self.rpc(w,"ask",req)
            if await self.auth(r,kind,id,q)!=g:raise web.HTTPForbidden()
            if not s.revoked and s.docs.get(doc,(0,None))[0]==rev and peer in s.peers and not ws.closed:await ws.send_json({"type":"result","id":i,"rev":rev,"data":data})
        except Exception:
            if not ws.closed:await ws.send_json({"type":"unavailable","id":i,"reason":"analysis"})
    async def keep():
        while True:
            await asyncio.sleep(10)
            try:
                if await self.auth(r,kind,id,q)!=g:raise RuntimeError("grant changed")
                if q in s.workers:await self.rpc(s.workers[q],"touch",{})
            except Exception:
                self.revoke(key,s);return
    keep_task=asyncio.create_task(keep())
    try:
      hi=await asyncio.wait_for(ws.receive_json(),5);tab=hi.get("page")
      if not isinstance(tab,str) or not re.fullmatch(r"[a-fA-F0-9-]{36}",tab):raise ValueError("Invalid page")
      async with s.lock:
        if s.revoked or len(s.peers)>=12:raise ValueError("Unavailable editor")
        if s.writer is None or (s.writer not in s.peers and isinstance(hi.get("resume"),str) and hmac.compare_digest(hi["resume"],s.ticket or "")):
            s.writer=peer;s.ticket=secrets.token_urlsafe(32)
        s.peers[peer]=(tab,ws);s.questions[peer]=q
      caps={"capabilities":{"diagnostics":True}} if self.static_diagnostics else {}
      await ws.send_json({"type":"ready","role":await role(),"ticket":s.ticket if await role()=="writer" else None,**caps})
      async for m in ws:
        if m.type!=web.WSMsgType.TEXT:break
        p=m.json();op=p.get("op");now=time.monotonic()
        if now-reqtime>1:reqtime=now;count=0
        count+=1
        if count>40:raise ValueError("rate")
        if op=="cancel":
            if type(p.get("id"))==int and (old:=pending.get(p["id"])):old.cancel()
            continue
        # Do not rely solely on the ten-second idle heartbeat. Recheck active access before reading,
        # mutating or dispatching source, then verify again before delivering an async response.
        try:valid=await self.auth(r,kind,id,q)==g
        except Exception:valid=False
        if not valid or s.revoked:
            self.revoke(key,s);break
        if op=="takeover":
            async with s.lock:
                s.writer=peer;s.ticket=secrets.token_urlsafe(32)
                for handle,(_,sock) in list(s.peers.items()):
                    if not sock.closed:await sock.send_json({"type":"role","role":"writer" if handle==peer else "reader","ticket":s.ticket if handle==peer else None,**caps})
            continue
        name=p.get("name")
        if not isinstance(name,str) or len(name)>220:raise ValueError("name")
        doc=(q,name);version,current=s.docs.get(doc,(0,""))
        if op=="read":
            await ws.send_json({"type":"state","name":name,"rev":version,"text":current if version else None})
            continue
        if op=="update":
            text=p.get("text")
            if await role()!="writer" or p.get("base")!=version:
                await ws.send_json({"type":"conflict","name":name,"rev":version,"text":current});continue
            if not isinstance(text,str) or len(text)>80000 or (doc not in s.docs and len(s.docs)>=20) or sum(len(v[1]) for k,v in s.docs.items() if k!=doc)+len(text)>512000:raise ValueError("size")
            s.docs[doc]=(version+1,text)
            await ws.send_json({"type":"ack","name":name,"rev":version+1})
            for pid,(_,other) in list(s.peers.items()):
                if pid!=peer and s.questions.get(pid)==q and not other.closed:await other.send_json({"type":"state","name":name,"rev":version+1,"text":text})
            continue
        if op not in ("completion","signature","hover","resolve","semanticTokens","diagnostics") or version!=p.get("rev") or len(pending)>=4:await ws.send_json({"type":"unavailable","id":p.get("id"),"reason":"version-or-limit"});continue
        i=p.get("id")
        if type(i)!=int or i<0 or i in pending:raise ValueError("id")
        if op=="diagnostics" and not self.static_diagnostics:
            await ws.send_json({"type":"result","id":i,"rev":version,"data":None})
            continue
        try:
            async with s.lock:w=await self.allocate(s,q,g)
        except Exception:
            await ws.send_json({"type":"unavailable","id":i,"reason":"capacity"});continue
        siblings=p.get("context",[]);ext={"java":".java","kotlin":".kt","python":".py"}[g["language"]]
        if not isinstance(siblings,list) or len(siblings)>19:raise ValueError("context")
        names={name};total=len(current)
        for f in siblings:
            if not isinstance(f,dict) or not isinstance(f.get("name"),str) or not isinstance(f.get("content"),str):raise ValueError("context")
            n=f["name"];total+=len(f["content"])
            if n in names or not n.endswith(ext) or len(n)>220 or len(f["content"])>80000 or total>240000:raise ValueError("context")
            names.add(n)
        task=asyncio.create_task(respond(i,doc,version,op,dict(op=op,name=name,text=current,context=siblings,offset=p.get("offset"),token=p.get("token")),w))
        pending[i]=task;task.add_done_callback(lambda _,i=i:pending.pop(i,None))
    except (asyncio.TimeoutError,ValueError,TypeError):await ws.close(code=1008,message=b"Invalid editor request")
    finally:
        keep_task.cancel()
        for t in list(pending.values()):t.cancel()
        s.peers.pop(peer,None);s.questions.pop(peer,None)
        if not s.peers:s.idle=time.monotonic()
    return ws
 async def life(self,app):
    self.client=ClientSession(timeout=ClientTimeout(total=18),trust_env=False)
    async def sweep():
        while True:
            await asyncio.sleep(1)
            for k,s in list(self.sessions.items()):
                if s.idle is not None and time.monotonic()-s.idle>=TTL:await self.clean(k,s)
    t=asyncio.create_task(sweep())
    try:yield
    finally:
        t.cancel()
        for k,s in list(self.sessions.items()):await self.clean(k,s)
        if self.cleanup_jobs:await asyncio.gather(*list(self.cleanup_jobs),return_exceptions=True)
        await self.client.close()
 def app(self):
    a=web.Application(client_max_size=400000);a.cleanup_ctx.append(self.life);a.router.add_get("/editor-ws/{kind}/{id}/{q}",self.handle);return a
if __name__=="__main__":web.run_app(Gateway().app(),host=os.getenv("BIND","127.0.0.1"),port=int(os.getenv("PORT","8081")),access_log=None)
