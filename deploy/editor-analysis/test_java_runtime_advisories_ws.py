"""Synthetic editor diagnostics through the real loopback gateway/worker and javac 25."""
import argparse
import asyncio
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
import uuid

from aiohttp import ClientSession, web

import gateway
import worker
from test_java_runtime_advisories import EXPECTED, INVALID, VALID_OR_UNKNOWN
from test_java_semantic_ws import bind
from test_java_static_diagnostics import HERE, name, unit_version, utf16


async def exercise(jdk):
    java, javac = jdk/"bin"/name("java"), jdk/"bin"/name("javac")
    assert unit_version(java) == "25"
    origin = "http://fixture.invalid"
    with tempfile.TemporaryDirectory(prefix="sc-jdk-advisories-ws-helper-") as classes:
        subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8", "-d", classes,
                        HERE/"JdkHints.java"], check=True, timeout=60)
        os.environ.update(LSP_STATIC_DIAGNOSTICS="1", LSP_WORKER_SECRET=secrets.token_urlsafe(32),
                          LSP_ORIGINS=origin, JDK25_JAVA=str(java), JDK_HINTS_CLASSES=classes)

        async def grant(request, kind, resource, question):
            if request.cookies.get("smartcourse_session") != "java-advisory-fixture":
                raise web.HTTPForbidden()
            return dict(user="fixture", experiment=resource, attempt=resource,
                        question=question, language="java", jdk=25)

        held_result = asyncio.Event()
        release = asyncio.Event()
        completed = []

        class ControlledDeliveryGateway(gateway.Gateway):
            async def rpc(self, target, op, data):
                value = await super().rpc(target, op, data)
                if op == "ask" and data.get("op") == "diagnostics" and data.get("token") == "hold-delivery":
                    # Hold after the actual javac worker returned; do not fake any result.
                    completed.append(value)
                    held_result.set()
                    await release.wait()
                return value

        wk, worker_port = await bind(worker.app())
        gw = None
        try:
            service = ControlledDeliveryGateway(auth=grant, workers=[f"http://127.0.0.1:{worker_port}"])
            gw, port = await bind(service.app())
            async with ClientSession() as client, client.ws_connect(
                f"http://127.0.0.1:{port}/editor-ws/attempts/{uuid.uuid4()}/coding",
                headers={"Origin": origin, "Cookie": "smartcourse_session=java-advisory-fixture"},
            ) as ws:
                await ws.send_json({"page":str(uuid.uuid4())})
                ready = await ws.receive_json(timeout=4)
                assert ready["role"] == "writer" and ready["capabilities"]["diagnostics"] is True

                async def update(doc, source, base):
                    await ws.send_json(dict(op="update", name=doc, text=source, base=base))
                    assert await ws.receive_json(timeout=5) == {"type":"ack","name":doc,"rev":base+1}

                async def ask(doc, revision, request_id, token=None):
                    await ws.send_json(dict(op="diagnostics", name=doc, rev=revision,
                                            id=request_id, offset=0, context=[], token=token))

                async def expect(request_id, rev):
                    row = await ws.receive_json(timeout=19)
                    assert (row["type"], row["id"], row["rev"]) == ("result", request_id, rev), row
                    return row["data"]

                await update("Main.java", INVALID, 0)
                await ask("Main.java", 1, 1)
                rows = await expect(1, 1)
                assert len(rows) == len(EXPECTED) and all(x["severity"]==2 and x["source"]=="javac" for x in rows)
                a = INVALID.splitlines()[1]
                col = utf16(a[:a.index("(0)")])
                assert rows[0]["range"] == {"start":{"line":1,"character":col},"end":{"line":1,"character":col+3}}, rows[0]

                delayed = INVALID.replace("long mod", "long modAgain")
                await update("Main.java", delayed, 1)
                await asyncio.sleep(.60)  # the compiled diagnostic slot admits work every .55s
                await ask("Main.java", 2, 2, "hold-delivery")
                await asyncio.wait_for(held_result.wait(), 19)
                assert completed and isinstance(completed[0],list) and len(completed[0])==len(EXPECTED), completed
                # New edits and a file switch while the real prior result is awaiting delivery.
                await update("Main.java", VALID_OR_UNKNOWN, 2)
                await update("Other.java", "class Other {}", 0)
                await asyncio.sleep(.60)  # actual edits/switch above were immediate
                await ask("Other.java", 1, 3)
                other = await expect(3, 1)
                assert other == [], other
                release.set()
                await asyncio.sleep(.60)
                await ask("Main.java", 3, 4)
                latest = await expect(4, 3)
                assert latest == [], latest
                await ask("Main.java", 2, 5)
                older = await ws.receive_json(timeout=4)
                assert older["id"] == 5 and older["type"] == "unavailable" and older["reason"] == "version-or-limit"
                assert not (Path(classes)/"Main.class").exists() and not (Path(classes)/"Other.class").exists()
                print("PASS Java25 loopback WS: 13 real advisories with UTF-16 ranges, fast edit + file switch, old revision never delivered", flush=True)
        finally:
            release.set()
            if gw is not None:
                await gw.cleanup()
            await wk.cleanup()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("jdk", type=Path)
    asyncio.run(exercise(parser.parse_args().jdk))
