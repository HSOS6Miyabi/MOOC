"""Trusted WS gateway. No LSP listening socket or student-controlled URI is exposed."""
import asyncio,contextlib,hmac,os,re,secrets,time,uuid
from urllib.parse import quote
from aiohttp import web,ClientError,ClientSession,ClientTimeout

TTL=30
ACCESS_RECOVERY=8
ACCESS_BUDGET=65536
class AccessClosed(Exception):
    pass

async def access_events(stream):
    event=None;data=False;size=0
    # Only event names signal revalidation; never trust/surface a grant in data.
    async for chunk in stream:
        size+=len(chunk)
        if size>ACCESS_BUDGET:raise AccessClosed("oversized access event")
        line=chunk.rstrip(b"\r\n")
        if not line:
            if data and event in (b"access",b"permissions",b"session"):yield event
            event=None;data=False;size=0
        elif line.startswith(b":"):
            if event is None and not data:size=0
        else:
            field,_,value=line.partition(b":")
            if field==b"event":event=value.removeprefix(b" ")
            elif field==b"data":data=True
def diagnostics(label,op="",status=""):
 if os.getenv("LSP_DIAGNOSTICS")=="1":print("editor:",label,op,status,flush=True)

class WorkerHTTPError(RuntimeError):
 def __init__(self,status):
    super().__init__(str(status));self.status=status

class Session:
 def __init__(self):
    self.writer=None;self.ticket=None;self.peers={};self.docs={};self.workers={}
    self.idle=None;self.revoked=False;self.lock=asyncio.Lock();self.questions={};self.pending={};self.heartbeats={};self.watchers={}
class Gateway:
 def __init__(self,auth=None,workers=None,resume_ttl=None,access_url=None):
    self.sessions={};self.cleanup_jobs=set();self.auth=auth or self.check;self.worker_urls=workers or [s.rstrip("/") for s in os.environ["LSP_WORKERS"].split(",")]
    self.resume_ttl=TTL if resume_ttl is None else resume_ttl;self.stopping=False
    self.access_url=access_url if access_url is not None else (
      os.environ["SMARTCOURSE_INTERNAL_API"].rstrip("/")+"/api/v1/access-events?permissions=true" if auth is None else None)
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
        if r.status!=200:diagnostics("worker-http",op,r.status);raise WorkerHTTPError(r.status)
        return await r.json()
 def track(self,operation):
    job=asyncio.create_task(operation);self.cleanup_jobs.add(job)
    job.add_done_callback(self.cleanup_jobs.discard)
    return job
 async def release(self,worker):
    with contextlib.suppress(Exception):await self.rpc(worker,"close",{})
 async def allocate(self,s,q,grant):
    if s.revoked:raise RuntimeError("session closed")
    if q in s.workers:return s.workers[q]
    for old in list(s.workers):
        if old not in s.questions.values():
            await asyncio.shield(self.track(self.release(s.workers.pop(old))))
    for url in self.worker_urls:
        w=(url,secrets.token_urlsafe(24))
        try:await self.rpc(w,"start",{"language":grant["language"],"jdk":grant["jdk"]})
        except asyncio.CancelledError:
            # Start may have committed before the transport was cancelled.
            self.track(self.release(w));raise
        except WorkerHTTPError as exc:
            if exc.status not in (400,403,409,501):self.track(self.release(w))
            continue
        except Exception:
            self.track(self.release(w));continue
        if s.revoked:
            self.track(self.release(w));raise RuntimeError("session closed")
        s.workers[q]=w;return w
    raise RuntimeError("capacity or language unavailable")
 @staticmethod
 def disarm(s):
    if s.idle is not None:
        s.idle.cancel();s.idle=None
 def idle_after_disconnect(self,key,s):
    if self.sessions.get(key) is s and not s.revoked and not s.peers and s.idle is None:
        def expire():
            s.idle=None
            if not s.peers:self.retire(key,s,1001,b"Editor session expired")
        s.idle=asyncio.get_running_loop().call_later(self.resume_ttl,expire)
 def retire(self,key,s,code,message):
    if self.sessions.get(key) is not s:return
    del self.sessions[key]
    s.revoked=True;self.disarm(s)
    sockets=[sock for _,sock in s.peers.values()]
    workers=list(s.workers.values())
    tasks=[*s.heartbeats.values(),*s.watchers.values(),*(t for group in s.pending.values() for t in group.values())]
    running=asyncio.current_task()
    for task in tasks:
        if task is not running:task.cancel()
    # Invalidate snapshots and detach references before any network awaits.
    s.peers.clear();s.questions.clear();s.heartbeats.clear();s.watchers.clear();s.pending.clear()
    s.docs.clear();s.workers.clear();s.writer=None;s.ticket=None
    async def teardown():
        await asyncio.gather(*tasks,*(self.release(w) for w in workers),
            *(sock.close(code=code,message=message) for sock in sockets),return_exceptions=True)
    self.track(teardown())
 def revoke(self,key,s):
    self.retire(key,s,1008,b"Access revoked")
 async def shutdown(self,app):
    self.stopping=True
    for key,s in list(self.sessions.items()):self.retire(key,s,1001,b"Editor server stopping")
    # A cancelled allocation may still schedule its independent lease release.
    while self.cleanup_jobs:await asyncio.gather(*list(self.cleanup_jobs),return_exceptions=True)
 async def handle(self,r):
    if r.headers.get("Origin") not in self.origins:raise web.HTTPForbidden()
    kind,id,q=r.match_info["kind"],r.match_info["id"],r.match_info["q"]
    if kind not in ("attempts","assessments") or len(q)>120 or not q or "/" in q:raise web.HTTPBadRequest()
    try:uuid.UUID(id)
    except ValueError:raise web.HTTPBadRequest()
    ws=web.WebSocketResponse(max_msg_size=400000,heartbeat=15,compress=False)
    if not ws.can_prepare(r).ok:raise web.HTTPBadRequest()
    g=await self.auth(r,kind,id,q);key=(g["user"],g["experiment"],g.get("attempt"))
    await ws.prepare(r);peer=secrets.token_urlsafe(18);s=None;keep_task=None;watch_task=None;admitted=False
    pending={};reqtime=time.monotonic();count=0
    access_ready=asyncio.Event();access_failed=False;access_close=None
    if self.access_url is None:access_ready.set() # Synthetic injected authorization, not a production fallback.
    def active(doc,rev):
        return access_ready.is_set() and not access_failed and not s.revoked and s.writer==peer and peer in s.peers and not ws.closed and s.docs.get(doc,(0,None))[0]==rev
    async def respond(i,doc,rev,req):
        try:
            async with s.lock:
                if not active(doc,rev):return
                worker=await self.allocate(s,q,g)
        except Exception:
            if active(doc,rev):await ws.send_json({"type":"unavailable","id":i,"reason":"capacity"})
            return
        if not active(doc,rev):return
        try:data=await self.rpc(worker,"ask",req)
        except Exception:
            if active(doc,rev):await ws.send_json({"type":"unavailable","id":i,"reason":"analysis"})
            return
        if not active(doc,rev):return
        try:valid=await self.auth(r,kind,id,q)==g
        except Exception:valid=False
        if not valid:
            await access_loss();return
        if active(doc,rev):await ws.send_json({"type":"result","id":i,"rev":rev,"data":data})
    async def access_loss():
        nonlocal access_failed,access_close
        access_failed=True
        if self.access_url is not None and access_close is None:
            access_close=self.track(ws.close(code=1008,message=b"Editor access ended"))
        access_ready.set()
        if self.access_url is None and admitted:
            self.revoke(key,s);return
        for task in list(pending.values()):
            if task is not asyncio.current_task():task.cancel()
        if access_close is not None:await asyncio.shield(access_close)
    async def watch_access():
        headers={"Cookie":"smartcourse_session="+r.cookies.get("smartcourse_session",""),
                 "Origin":r.headers["Origin"],"Accept":"text/event-stream"}
        deadline=None
        failures=0
        async def apply(event):
            if event==b"session":raise AccessClosed("session ended")
            access_ready.clear()
            try:valid=await self.auth(r,kind,id,q)==g
            except web.HTTPException as exc:raise AccessClosed("permission changed") from exc
            if not valid:raise AccessClosed("permission changed")
            access_ready.set()
        while not ws.closed:
            try:
                budget=ACCESS_RECOVERY if deadline is None else deadline-time.monotonic()
                if budget<=0:raise AccessClosed("recovery expired")
                # The total request may live indefinitely. Only connection, first
                # snapshot, and time since received bytes have deadlines.
                attempt_end=time.monotonic()+budget
                timeout=ClientTimeout(total=None,connect=min(3,budget),sock_connect=min(3,budget),sock_read=24)
                async with self.client.get(self.access_url,headers=headers,allow_redirects=False,timeout=timeout) as response:
                    if response.status in (401,403,404):raise AccessClosed("access denied")
                    if 500<=response.status<=599 or response.status==429:raise OSError("access stream unavailable")
                    if response.status!=200 or response.content_type!="text/event-stream":raise AccessClosed("invalid access stream")
                    stream=access_events(response.content)
                    try:
                        async with asyncio.timeout(max(0,min(5.5,attempt_end-time.monotonic()))):
                            try:first=await anext(stream)
                            except StopAsyncIteration as exc:raise AccessClosed("access stream closed without snapshot") from exc
                            await apply(first)
                        deadline=None;failures=0
                        async for event in stream:await apply(event)
                    finally:await stream.aclose()
                    # A clean server EOF is an explicit closed subscription.
                    raise AccessClosed("access stream ended")
            except (AccessClosed,ValueError):
                await access_loss();return
            except (ClientError,OSError,TimeoutError):
                access_ready.clear()
                if deadline is None:deadline=time.monotonic()+ACCESS_RECOVERY
                failures+=1
                remaining=deadline-time.monotonic()
                if failures>2 or remaining<=0:
                    await access_loss();return
                await asyncio.sleep(min(.2*failures,remaining))
            except Exception:
                await access_loss();return
    async def keep():
        while True:
            await asyncio.sleep(10)
            # Lease renewal only. Authorization comes from access events and
            # the existing exact request/reply boundary checks, not a periodic GET.
            if not access_ready.is_set() or access_failed:continue
            if (worker:=s.workers.get(q)) is not None:
                try:await self.rpc(worker,"touch",{})
                except Exception:
                    async with s.lock:
                        if s.workers.get(q)==worker:
                            del s.workers[q];self.track(self.release(worker))
    try:
      hi=await asyncio.wait_for(ws.receive_json(),5)
      tab=hi.get("page") if isinstance(hi,dict) else None
      if not isinstance(tab,str) or not re.fullmatch(r"[a-fA-F0-9-]{36}",tab):raise ValueError("Invalid page")
      if self.stopping:
        await ws.close(code=1001,message=b"Editor server stopping");return ws
      if self.access_url is not None:
        watch_task=asyncio.create_task(watch_access())
        try:await asyncio.wait_for(access_ready.wait(),ACCESS_RECOVERY)
        except TimeoutError:await access_loss();return ws
        if access_failed:
            await access_loss();return ws
        if ws.closed:return ws
      if self.stopping:
        await ws.close(code=1001,message=b"Editor server stopping");return ws
      s=self.sessions.get(key)
      if s is None:
        if len(self.sessions)>=96 or sum(k[0]==key[0] for k in self.sessions)>=4:
            await ws.close(code=1013,message=b"Editor busy");return ws
        s=Session();self.sessions[key]=s
      async with s.lock:
        if s.revoked or access_failed or not access_ready.is_set() or len(s.peers)>=12:raise ValueError("Unavailable editor")
        self.disarm(s)
        if s.writer is None or (s.writer not in s.peers and isinstance(hi.get("resume"),str) and hmac.compare_digest(hi["resume"],s.ticket or "")):
            s.writer=peer;s.ticket=secrets.token_urlsafe(32)
        s.peers[peer]=(tab,ws);s.questions[peer]=q;s.pending[peer]=pending
        keep_task=asyncio.create_task(keep());s.heartbeats[peer]=keep_task;admitted=True
        if watch_task is not None:s.watchers[peer]=watch_task
      caps={"capabilities":{"diagnostics":True}} if self.static_diagnostics else {}
      await ws.send_json({"type":"ready","role":"writer" if s.writer==peer else "reader","ticket":s.ticket if s.writer==peer else None,**caps})
      async for m in ws:
        if m.type!=web.WSMsgType.TEXT:break
        p=m.json()
        if not isinstance(p,dict):raise ValueError("Invalid editor request")
        op=p.get("op");now=time.monotonic()
        if now-reqtime>1:reqtime=now;count=0
        count+=1
        if count>40:raise ValueError("rate")
        if op=="cancel":
            if type(p.get("id"))==int and (old:=pending.get(p["id"])):old.cancel()
            continue
        # On recovery, withhold data/mutations until the new subscription
        # snapshot has been confirmed against the exact editor context.
        if not access_ready.is_set():
            try:await asyncio.wait_for(access_ready.wait(),ACCESS_RECOVERY)
            except TimeoutError:
                await access_loss();break
        if access_failed:
            await access_loss();break
        if s.revoked:break
        # Retain exact authorization before using source and before delivering replies.
        try:valid=await self.auth(r,kind,id,q)==g
        except Exception:valid=False
        if not valid:
            await access_loss();break
        if access_failed or s.revoked:break
        if op=="takeover":
            async with s.lock:
                if s.revoked or peer not in s.peers:break
                previous=s.writer
                if previous!=peer:
                    for old in list(s.pending.get(previous,{}).values()):old.cancel()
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
            if s.writer!=peer or p.get("base")!=version:
                await ws.send_json({"type":"conflict","name":name,"rev":version,"text":current});continue
            if not isinstance(text,str) or len(text)>80000 or (doc not in s.docs and len(s.docs)>=20) or sum(len(v[1]) for k,v in s.docs.items() if k!=doc)+len(text)>512000:raise ValueError("size")
            s.docs[doc]=(version+1,text)
            await ws.send_json({"type":"ack","name":name,"rev":version+1})
            for pid,(_,other) in list(s.peers.items()):
                if pid!=peer and s.questions.get(pid)==q and not other.closed:await other.send_json({"type":"state","name":name,"rev":version+1,"text":text})
            continue
        if op not in ("completion","signature","hover","resolve","semanticTokens","diagnostics") or s.writer!=peer or version!=p.get("rev") or len(pending)>=4:await ws.send_json({"type":"unavailable","id":p.get("id"),"reason":"version-or-limit"});continue
        i=p.get("id")
        if type(i)!=int or i<0 or i in pending:raise ValueError("id")
        if op=="diagnostics" and not self.static_diagnostics:
            await ws.send_json({"type":"result","id":i,"rev":version,"data":None})
            continue
        siblings=p.get("context",[]);ext={"java":".java","kotlin":".kt","python":".py"}[g["language"]]
        if not isinstance(siblings,list) or len(siblings)>19:raise ValueError("context")
        names={name};total=len(current)
        for f in siblings:
            if not isinstance(f,dict) or not isinstance(f.get("name"),str) or not isinstance(f.get("content"),str):raise ValueError("context")
            n=f["name"];total+=len(f["content"])
            if n in names or not n.endswith(ext) or len(n)>220 or len(f["content"])>80000 or total>240000:raise ValueError("context")
            names.add(n)
        task=asyncio.create_task(respond(i,doc,version,dict(op=op,name=name,text=current,context=siblings,offset=p.get("offset"),token=p.get("token"))))
        pending[i]=task;task.add_done_callback(lambda _,i=i:pending.pop(i,None))
    except (asyncio.TimeoutError,ValueError,TypeError):await ws.close(code=1008,message=b"Invalid editor request")
    finally:
        tasks=list(pending.values());pending.clear()
        if keep_task is not None:tasks.append(keep_task)
        if watch_task is not None:tasks.append(watch_task)
        for task in tasks:task.cancel()
        if s is not None and admitted:
            s.peers.pop(peer,None);s.questions.pop(peer,None);s.pending.pop(peer,None);s.heartbeats.pop(peer,None);s.watchers.pop(peer,None)
            if access_failed and not s.peers:self.retire(key,s,1008,b"Editor access ended")
            elif access_failed and s.writer==peer:s.writer=None;s.ticket=None
            if s.peers and q not in s.questions.values() and (worker:=s.workers.pop(q,None)) is not None:
                self.track(self.release(worker))
            self.idle_after_disconnect(key,s)
        if tasks:await asyncio.gather(*tasks,return_exceptions=True)
    return ws
 async def life(self,app):
    self.client=ClientSession(timeout=ClientTimeout(total=18),trust_env=False)
    try:yield
    finally:
        await self.shutdown(app)
        await self.client.close()
 def app(self):
    a=web.Application(client_max_size=400000,handler_args={"handler_cancellation":True})
    a.cleanup_ctx.append(self.life);a.on_shutdown.append(self.shutdown)
    a.router.add_get("/editor-ws/{kind}/{id}/{q}",self.handle);return a
if __name__=="__main__":web.run_app(Gateway().app(),host=os.getenv("BIND","127.0.0.1"),port=int(os.getenv("PORT","8081")),access_log=None)
