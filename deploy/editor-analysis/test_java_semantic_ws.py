"""Run after installing the editor-analysis requirements:
python test_java_semantic_ws.py /path/to/jdk

Real loopback WS, worker HTTP and javac. Grants are synthetic, not SmartCourse production accounts.
"""
import asyncio
import contextlib
import os
import secrets
from pathlib import Path
import subprocess
import sys
import tempfile
import uuid

from aiohttp import ClientSession, web

import gateway
import worker
from test_java_semantic import HERE, SOURCE, SIBLING, decode, executable


async def bind(app):
    runner = web.AppRunner(app)
    await runner.setup()
    site = web.TCPSite(runner, "127.0.0.1", 0)
    await site.start()
    return runner, site._server.sockets[0].getsockname()[1]


async def run(jdk):
    origin = "http://fixture.invalid"
    instance = str(uuid.uuid4())
    with tempfile.TemporaryDirectory(prefix="sc-java-ws-") as classes:
        subprocess.run([executable(jdk, "javac"), "--release", "21", "-encoding", "UTF-8", "-d", classes,
                        str(HERE / "JdkHints.java"), str(HERE / "JavaSemanticTokens.java")], check=True)
        os.environ.update(LSP_WORKER_SECRET=secrets.token_urlsafe(32), LSP_ORIGINS=origin,
                          JDK_HINTS_CLASSES=classes, JDK21_JAVA=executable(jdk, "java"))
        wk, worker_port = await bind(worker.app())
        captured = asyncio.Event()
        release = asyncio.Event()
        valid = True

        async def grant(request, kind, rid, question):
            actor = request.cookies.get("smartcourse_session")
            if not valid or actor not in ("member-a", "member-b"):
                raise web.HTTPForbidden()
            return dict(user=actor, experiment=rid, attempt=rid, question=question, language="java", jdk=21)

        class DelayedGateway(gateway.Gateway):
            async def rpc(self, target, op, data):
                if op == "ask" and data.get("op") == "semanticTokens" and data.get("token") == "delay":
                    captured.set()
                    await release.wait()
                return await super().rpc(target, op, data)

        gateway.TTL = 0.20
        service = DelayedGateway(auth=grant, workers=[f"http://127.0.0.1:{worker_port}"])
        gw, port = await bind(service.app())
        doc = "lab/Demo.java"
        q = "coding"

        try:
            async with ClientSession() as session:
                async def connect(actor):
                    ws = await session.ws_connect(f"http://127.0.0.1:{port}/editor-ws/attempts/{instance}/{q}",
                        headers={"Origin": origin, "Cookie": "smartcourse_session=" + actor})
                    await ws.send_json({"page": str(uuid.uuid4())})
                    assert (await ws.receive_json(timeout=3))["role"] == "writer"
                    return ws

                async def ask(ws, **request):
                    await ws.send_json(request)
                    return await ws.receive_json(timeout=15)

                first = await connect("member-a")
                assert (await ask(first, op="update", name=doc, text=SOURCE, base=0))["rev"] == 1
                siblings = [{"name": "lab/Sibling.java", "content": SIBLING}]
                semantic = dict(op="semanticTokens", name=doc, rev=1, offset=0, context=siblings)
                json_data = await ask(first, id=1, **semantic)
                assert json_data["type"] == "result" and json_data["rev"] == 1, json_data
                rows = decode(json_data["data"], SOURCE)
                assert {"class", "interface", "enum", "annotation", "record", "field", "constant", "method"} <= {
                    row[4] for row in rows
                }
                pid = worker.slot.java_semantic.process.pid
                assert (await ask(first, id=2, **semantic))["data"] == json_data["data"]

                other = await connect("member-b")
                assert (await ask(other, op="read", name=doc))["text"] is None
                denied = await ask(other, id=3, **semantic)
                assert denied["type"] == "unavailable" and denied["reason"] == "version-or-limit"
                await other.close()

                await first.send_json(dict(id=4, token="delay", **semantic))
                await asyncio.wait_for(captured.wait(), timeout=3)
                changed = SOURCE.replace("private int value", "private int revised").replace("item.value", "item.revised")
                ack = await ask(first, op="update", name=doc, text=changed, base=1)
                assert ack["rev"] == 2
                release.set()
                try:
                    unexpected = await first.receive_json(timeout=0.55)
                except asyncio.TimeoutError:
                    pass
                else:
                    raise AssertionError(("stale reply should not be delivered", unexpected))
                newer = await ask(first, id=5, **{**semantic, "rev": 2})
                assert newer["type"] == "result" and newer["rev"] == 2, newer
                assert any(row[3] == "revised" and row[4] == "field" for row in decode(newer["data"], changed))
                assert worker.slot.java_semantic.process.pid == pid

                async with session.post(f"http://127.0.0.1:{worker_port}/ask",
                                        json={"lease": "not-issued", **semantic}) as rejected:
                    assert rejected.status == 403
                child = worker.slot.java_semantic.process
                await first.close()
                for _ in range(30):
                    if worker.slot.id is None:
                        break
                    await asyncio.sleep(0.10)
                assert worker.slot.id is None and child.returncode is not None
                valid = False
                try:
                    await connect("member-a")
                except Exception:
                    pass
                else:
                    raise AssertionError("invalid grant reached the socket")
        finally:
            release.set()
            with contextlib.suppress(Exception):
                await gw.cleanup()
            await wk.cleanup()
    print("PASS real isolated WS→worker HTTP→javac, real UTF-16 evidence, per-lease cache/JVM, stale suppression, actor scope and cleanup")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit(__doc__)
    asyncio.run(run(sys.argv[1]))