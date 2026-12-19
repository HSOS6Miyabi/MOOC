"""Actual aiohttp access SSE and editor WebSocket; all backend grants are synthetic."""
import asyncio
import collections
import os
import secrets
import uuid

from aiohttp import ClientSession, WSMsgType, web
from gateway import Gateway
from test_gateway_lifecycle import Worker, bind, msg, send_ask, update, until, FILE, DOC, ORIGIN


class Control:
    def __init__(self):
        self.grants = {}
        self.calls = collections.Counter()
        self.subscriptions = collections.defaultdict(set)
        self.open_attempts = collections.Counter()
        self.hold_first = {}
        self.failed_streams = set()
        self.comments = 0

    def auth_token(self, req):
        assert req.headers.get("Origin") == ORIGIN
        return req.cookies.get("smartcourse_session", "")

    async def context(self, req):
        token = self.auth_token(req)
        kind, exp, q = (req.match_info[k] for k in ("kind","exp","q"))
        key = (token, exp, q)
        self.calls[key] += 1
        if not self.grants.get(key):
            raise web.HTTPForbidden()
        return web.json_response(dict(user=token, experiment=exp, attempt=exp,
                                      question=q, language="java", jdk=21))

    async def events(self, req):
        token = self.auth_token(req)
        assert req.headers["Accept"] == "text/event-stream"
        self.open_attempts[token] += 1
        if token in self.failed_streams:
            raise web.HTTPServiceUnavailable()
        if token not in {k[0] for k in self.grants}:
            raise web.HTTPForbidden()
        stream = web.StreamResponse(headers={"Content-Type":"text/event-stream"})
        await stream.prepare(req)
        control = asyncio.Queue()
        self.subscriptions[token].add(control)
        try:
            if pause := self.hold_first.get(token):
                await pause.wait()
            await stream.write(b'event: access\r\ndata: {"synthetic":true}\r\n\r\n')
            while True:
                try:
                    async with asyncio.timeout(.08):
                        event = await control.get()
                except TimeoutError:
                    self.comments += 1
                    await stream.write(b": keepalive\n\n")
                    continue
                if event == "eof":
                    await stream.write_eof()
                    return stream
                if event == "abort":
                    req.transport.abort()
                    return stream
                await stream.write(b"event: "+event.encode("ascii")+b"\ndata: {}\n\n")
        finally:
            self.subscriptions[token].discard(control)

    def say(self, token, event):
        for subscription in list(self.subscriptions[token]):
            subscription.put_nowait(event)

    def app(self):
        app=web.Application(handler_args={"handler_cancellation":True})
        app.router.add_get("/api/v1/{kind}/{exp}/editor-context/{q}", self.context)
        app.router.add_get("/api/v1/access-events",self.events)
        return app

async def no_access(ws):
    result=await ws.receive(timeout=5)
    assert result.type==WSMsgType.CLOSE and result.data==1008,result
    await ws.close()

async def run():
    control=Control()
    worker=Worker()
    bk,bport=await bind(control.app())
    wk,wport=await bind(worker.app())
    gw=None
    os.environ.update(LSP_ORIGINS=ORIGIN,LSP_WORKER_SECRET=secrets.token_urlsafe(40),
                      SMARTCOURSE_INTERNAL_API=f"http://127.0.0.1:{bport}")
    gate=Gateway(workers=[f"http://127.0.0.1:{wport}"],resume_ttl=.25)
    try:
        gw,gport=await bind(gate.app())
        async with ClientSession() as client:
            async def open_peer(token,q="coding",exp=None):
                key=(token,exp or str(uuid.uuid4()),q)
                control.grants[key]=True
                ws=await client.ws_connect(f"http://127.0.0.1:{gport}/editor-ws/attempts/{key[1]}/{key[2]}",
                    headers={"Origin":ORIGIN,"Cookie":"smartcourse_session="+token})
                await ws.send_json({"page":str(uuid.uuid4())})
                return key,ws

            control.hold_first["initial-race"]=asyncio.Event()
            race, bad=await open_peer("initial-race")
            await until(lambda: bool(control.subscriptions[race[0]]))
            control.grants[race]=False
            control.hold_first[race[0]].set()
            await no_access(bad)
            assert control.calls[race]==2 and not gate.sessions and not worker.starts
            print("PASS subscribed snapshot closes the initial authorization race",flush=True)

            key_a,a=await open_peer("alpha","q-one")
            key_b,b=await open_peer("beta","q-two")
            assert (await msg(a,"ready"))["role"]=="writer"
            assert (await msg(b,"ready"))["role"]=="writer"
            assert control.calls[key_a]==control.calls[key_b]==2
            await update(a)
            await send_ask(a,1)
            assert (await msg(a,"result"))["data"]==[]
            issued=worker.current
            before={key_a:control.calls[key_a],key_b:control.calls[key_b]}
            ticks=control.comments
            await asyncio.sleep(10.25) # deliberately exceeds the removed 10s permission poll
            assert control.comments>ticks and all(control.calls[key]==before[key] for key in before)
            print("PASS no permission GET during more than ten seconds of SSE keepalive comments",flush=True)

            control.grants[key_a]=False
            control.say(key_a[0],"permissions")
            control.say(key_b[0],"permissions")
            await no_access(a)
            await until(lambda: issued in worker.closed and control.calls[key_b]==before[key_b]+1)
            assert len(gate.sessions)==1 and control.calls[key_a]==before[key_a]+1
            await b.send_json({"op":"read","name":FILE})
            assert (await msg(b,"state"))["text"] is None
            print("PASS a same-mode permissions event rechecks the exact scope and retains unrelated authorized peers",flush=True)

            await update(b)
            await send_ask(b,2)
            assert (await msg(b,"result"))["data"]==[]
            control.hold_first[key_b[0]]=asyncio.Event()
            hits=control.calls[key_b]
            control.say(key_b[0],"abort")
            await until(lambda: control.open_attempts[key_b[0]]==2 and bool(control.subscriptions[key_b[0]]))
            await b.send_json({"op":"read","name":FILE})
            await asyncio.sleep(.2)
            assert control.calls[key_b]==hits, "source request passed before the reconnect snapshot"
            control.hold_first[key_b[0]].set()
            assert (await msg(b,"state"))["text"]==DOC
            assert control.calls[key_b]==hits+2
            print("PASS transient stream failure reconnects, holds source until fresh authorization, then resumes",flush=True)
            issued=worker.current
            control.say(key_b[0],"session")
            await no_access(b)
            await until(lambda: issued in worker.closed and not gate.sessions)
            print("PASS session event immediately closes WS and releases its worker",flush=True)

            eof,end=await open_peer("clean-eof")
            await msg(end,"ready")
            control.say(eof[0],"eof")
            await no_access(end)
            assert control.open_attempts[eof[0]]==1
            print("PASS graceful upstream SSE EOF fails closed without a reconnect loop",flush=True)

            retry,halt=await open_peer("retry-limit")
            await msg(halt,"ready")
            control.failed_streams.add(retry[0])
            control.say(retry[0],"abort")
            await no_access(halt)
            assert control.open_attempts[retry[0]]==3 and control.calls[retry]==2
            print("PASS transport recovery exhausts a bounded retry budget and then closes",flush=True)

            normal,done=await open_peer("normal-disconnect")
            await msg(done,"ready")
            await done.close()
            await until(lambda: not control.subscriptions[normal[0]] and not gate.sessions)
            print("PASS closing WS cancels the real permission-event stream at the upstream server",flush=True)
    finally:
        if gw is not None:await gw.cleanup()
        await wk.cleanup()
        await bk.cleanup()

if __name__=="__main__":
    asyncio.run(asyncio.wait_for(run(),40))
