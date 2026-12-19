"""Loopback WebSocket lifecycle regression with synthetic authorization and worker."""
import asyncio
import os
import secrets
import uuid

from aiohttp import ClientSession, WSMsgType, web

from gateway import Gateway

ORIGIN = "http://ws-gc.invalid"
FILE = "Main.java"
DOC = "class Main {}"
QUESTION = "coding"

class Worker:
    def __init__(self):
        self.current = None
        self.starts = []
        self.closed = []
        self.asks = []
        self.start_entered = asyncio.Event()
        self.ask_entered = asyncio.Event()
        self.start_cancelled = asyncio.Event()
        self.ask_cancelled = asyncio.Event()
        self.start_release = asyncio.Event()
        self.ask_release = asyncio.Event()
        self.start_release.set()
        self.ask_release.set()

    async def handle(self, req):
        assert req.headers["Authorization"] == "Bearer " + os.environ["LSP_WORKER_SECRET"]
        body = await req.json()
        op, lease = req.match_info["op"], body["lease"]
        if op == "start":
            if self.current is not None:
                raise web.HTTPConflict()
            self.current = lease
            self.starts.append(lease)
            self.start_entered.set()
            try:
                await self.start_release.wait()
            except asyncio.CancelledError:
                # Model a committed lease with a lost response, not a rollback.
                self.start_cancelled.set()
                raise
            return web.json_response({})
        if lease != self.current:
            raise web.HTTPConflict()
        if op == "close":
            self.closed.append(lease)
            self.current = None
            return web.json_response({})
        if op == "touch":
            return web.json_response({})
        assert op == "ask"
        self.asks.append((lease, body["op"]))
        self.ask_entered.set()
        try:
            await self.ask_release.wait()
        except asyncio.CancelledError:
            self.ask_cancelled.set()
            raise
        return web.json_response([])

    def app(self):
        app = web.Application(handler_args={"handler_cancellation": True})
        app.router.add_post("/{op}", self.handle)
        return app

async def bind(app):
    runner = web.AppRunner(app, shutdown_timeout=2)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    return runner, site._server.sockets[0].getsockname()[1]

async def until(valid):
    async with asyncio.timeout(4):
        while not valid():
            await asyncio.sleep(.01)

async def msg(ws, expected):
    item = await ws.receive_json(timeout=4)
    assert item["type"] == expected, item
    return item

async def send_ask(ws, rid, rev=1):
    await ws.send_json(dict(id=rid, op="completion", name=FILE, rev=rev, offset=0, context=[]))

async def update(ws):
    await ws.send_json(dict(op="update", name=FILE, base=0, text=DOC))
    assert (await msg(ws, "ack"))["rev"] == 1

async def run():
    os.environ.update(LSP_ORIGINS=ORIGIN, LSP_WORKER_SECRET=secrets.token_urlsafe(40))
    worker = Worker()
    wk, worker_port = await bind(worker.app())
    gw = None
    grant_active = True
    async def auth(request, kind, rid, question):
        if not grant_active or request.cookies.get("smartcourse_session") != "gc-fixture":
            raise web.HTTPForbidden()
        return dict(user="fixture", experiment=rid, attempt=rid, question=question,
                    language="java", jdk=21)
    gate = Gateway(auth=auth, workers=[f"http://127.0.0.1:{worker_port}"], resume_ttl=.5)
    try:
        gw, port = await bind(gate.app())
        url = f"http://127.0.0.1:{port}/editor-ws/attempts/{uuid.uuid4()}/{QUESTION}"
        headers = {"Origin":ORIGIN, "Cookie":"smartcourse_session=gc-fixture"}
        async with ClientSession() as client:
            async def connect(ticket=None):
                ws = await client.ws_connect(url, headers=headers)
                await ws.send_json(dict(page=str(uuid.uuid4()), resume=ticket))
                return ws, await msg(ws, "ready")
            async with client.get(url, headers=headers) as response:
                assert response.status == 400
            junk = await client.ws_connect(url, headers=headers)
            await junk.send_json({"page":"invalid"})
            closed = await junk.receive(timeout=4)
            assert closed.type == WSMsgType.CLOSE and closed.data == 1008 and not gate.sessions
            await junk.close()
            print("PASS non-upgrades and invalid hellos allocate no session", flush=True)

            ws, first = await connect()
            assert first["role"] == "writer"
            await update(ws)
            await send_ask(ws, 1)
            assert (await msg(ws,"result"))["data"] == []
            s = next(iter(gate.sessions.values()))
            lease = worker.current
            await ws.close()
            await until(lambda: s.idle is not None and not s.peers and not s.heartbeats)
            timer = s.idle
            restored, ready = await connect(first["ticket"])
            assert ready["role"] == "writer" and next(iter(gate.sessions.values())) is s and timer.cancelled()
            await restored.send_json({"op":"read","name":FILE})
            assert (await msg(restored,"state"))["text"] == DOC and worker.current == lease
            # Abrupt peer loss exercises actual TCP/WS teardown without an application close.
            restored._response.connection.transport.abort()
            await until(lambda: not gate.sessions and worker.current is None)
            assert worker.closed.count(lease) == 1
            assert not any((s.peers,s.docs,s.workers,s.questions,s.pending,s.heartbeats,s.ticket,s.idle))
            print("PASS resume cancels the one-shot timer; abrupt loss expires and releases exactly once",flush=True)

            ws, _ = await connect()
            await update(ws)
            worker.start_entered.clear()
            worker.start_release.clear()
            await send_ask(ws, 20)
            await worker.start_entered.wait()
            opening = worker.current
            await ws.send_json({"op":"cancel","id":20})
            await until(lambda: worker.start_cancelled.is_set() and opening in worker.closed)
            assert not ws.closed
            worker.start_release.set()
            print("PASS cancel can interrupt an in-flight start and release its committed lease",flush=True)

            worker.ask_release.clear()
            worker.ask_entered.clear()
            await send_ask(ws, 21)
            await worker.ask_entered.wait()
            reader, initial = await connect()
            assert initial["role"] == "reader"
            await reader.send_json({"op":"takeover"})
            assert (await msg(reader,"role"))["role"] == "writer"
            assert (await msg(ws,"role"))["role"] == "reader"
            await until(worker.ask_cancelled.is_set)
            before = len(worker.asks)
            await send_ask(ws, 22)
            assert (await msg(ws,"unavailable"))["id"] == 22 and len(worker.asks) == before
            worker.ask_release.set()
            await send_ask(reader, 23)
            assert (await msg(reader,"result"))["id"] == 23
            print("PASS writer takeover cancels queued work; only the new writer can dispatch",flush=True)

            worker.ask_release.clear()
            worker.ask_entered.clear()
            worker.ask_cancelled.clear()
            await send_ask(reader, 24)
            await worker.ask_entered.wait()
            current = worker.current
            grant_active = False
            await reader.send_json({"op":"read","name":FILE})
            for conn in (reader, ws):
                closed = await conn.receive(timeout=4)
                assert closed.type == WSMsgType.CLOSE and closed.data == 1008, closed
                await conn.close()
            await until(lambda: worker.ask_cancelled.is_set() and current in worker.closed)
            assert not gate.sessions
            print("PASS authorization revocation immediately cancels both sockets and the worker",flush=True)

            grant_active = True
            worker.ask_release.set()
            ws, _ = await connect()
            await update(ws)
            await send_ask(ws, 30)
            await msg(ws,"result")
            current = worker.current
            await gw.cleanup()
            gw = None
            assert not gate.sessions and not gate.cleanup_jobs and current in worker.closed
            await ws.close()
            print("PASS application shutdown drains sockets, worker leases, and cleanup tasks",flush=True)
    finally:
        if gw is not None:
            await gw.cleanup()
        await wk.cleanup()

if __name__ == "__main__":
    asyncio.run(asyncio.wait_for(run(), 25))
