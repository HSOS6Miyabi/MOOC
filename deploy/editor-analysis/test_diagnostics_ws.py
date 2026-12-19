"""Real synthetic WebSocket/gateway/worker checks with pinned javac, K2 and Pyright.
Set the same runtime variables as the worker image, including real analysis jars.
"""
import asyncio
import os
import secrets
import time
import uuid

from aiohttp import ClientSession, web

import gateway
import diagnostics_engine
import worker
from pyright_protocol import Analyzer
from test_java_semantic_ws import bind

real_invoke = diagnostics_engine.invoke
invocations = []


async def observed_invoke(args, **kwargs):
    invocations.append(args[0])
    return await real_invoke(args, **kwargs)


diagnostics_engine.invoke = observed_invoke
real_request = Analyzer.req

async def observed_request(self, method, params, **kwargs):
    if method == "textDocument/diagnostic":
        invocations.append(method)
    return await real_request(self, method, params, **kwargs)

Analyzer.req = observed_request


SAMPLES = {
    "java": ("Main.java", 'class Main { String emoji = "🐑"; int x = MissingMember; }',
             "class Main { int x = ; }", "class Main {}"),
    "kotlin": ("Main.kt", 'val emoji = "🐑"; val x = MissingMember',
               "val x = ]", "val x = 1"),
    "python": ("main.py", 'emoji = "🐑"; x = MissingMember',
               "x = )", "x = 1"),
}


def validate_ranges(rows, text, source):
    lengths = [len(v.encode("utf-16-le")) // 2 for v in text.split("\n")]
    assert isinstance(rows, list)
    for row in rows:
        assert row["source"] == source and row["severity"] in (1, 2, 3, 4)
        assert 0 < len(row["message"]) <= 600
        start, end = row["range"]["start"], row["range"]["end"]
        assert (start["line"], start["character"]) <= (end["line"], end["character"])
        for p in (start, end):
            assert 0 <= p["line"] < len(lengths) and 0 <= p["character"] <= lengths[p["line"]]


async def run(language, jdk=21):
    name, bad, syntax, clean = SAMPLES[language]
    origin = "http://fixture.invalid"
    os.environ.update(LSP_STATIC_DIAGNOSTICS="1", LSP_WORKER_SECRET=secrets.token_urlsafe(32), LSP_ORIGINS=origin)
    async def grant(request, kind, rid, question):
        if request.cookies.get("smartcourse_session")!="static-fixture":
            raise web.HTTPForbidden()
        return dict(user="fixture", experiment=rid, attempt=rid, question=question, language=language, jdk=jdk)
    wk, worker_port = await bind(worker.app())
    gw = None
    source = {"java":"javac","kotlin":"Kotlin","python":"Pyright"}[language]
    try:
        gw, port = await bind(gateway.Gateway(auth=grant, workers=[f"http://127.0.0.1:{worker_port}"]).app())
        async with ClientSession() as session, session.ws_connect(
            f"http://127.0.0.1:{port}/editor-ws/attempts/{uuid.uuid4()}/coding",
            headers={"Origin":origin,"Cookie":"smartcourse_session=static-fixture"}
        ) as ws:
            await ws.send_json({"page":str(uuid.uuid4())})
            ready=await ws.receive_json(timeout=4)
            assert ready["capabilities"]["diagnostics"] is True and ready["role"]=="writer", ready
            async def edit(text, rev, additional=None):
                await ws.send_json(dict(op="update",name=name,text=text,base=rev))
                ack=await ws.receive_json(timeout=5)
                assert ack["rev"]==rev+1,ack
                await ws.send_json(dict(op="diagnostics",id=rev+1,name=name,rev=rev+1,
                                        offset=0,context=additional or []))
                reply=await ws.receive_json(timeout=19)
                assert reply["type"]=="result" and reply["rev"]==rev+1,reply
                validate_ranges(reply["data"],text,source)
                return reply["data"]
            started=time.monotonic()
            origin_rows=await edit(bad,0)
            elapsed_ms=round((time.monotonic()-started)*1000)
            anchor=len(bad.split("MissingMember",1)[0].encode("utf-16-le"))//2
            key=[r for r in origin_rows if r["severity"]==1 and "MissingMember" in r["message"]]
            end=anchor+len("MissingMember")
            assert any(row["range"]=={"start":{"line":0,"character":anchor},"end":{"line":0,"character":end}}
                       for row in key), (language,anchor,origin_rows)
            print(f"PASS {language}/{jdk}: semantic undefined name at UTF-16 0:{anchor}..{end}, {elapsed_ms} ms",flush=True)
            syntax_rows=await edit(syntax,1)
            assert any(r["severity"]==1 for r in syntax_rows),(language,syntax_rows)
            print(f"PASS {language}/{jdk}: compiler/parser syntax error",flush=True)
            clean_rows=await edit(clean,2)
            assert clean_rows==[],(language,clean_rows)
            print(f"PASS {language}/{jdk}: analyzed clean snapshot is []",flush=True)
            launched=len(invocations)
            await ws.send_json(dict(op="diagnostics",id=30,name=name,rev=3,offset=0,context=[]))
            cached=await ws.receive_json(timeout=3)
            assert cached["type"]=="result" and cached["rev"]==3 and cached["data"]==[],cached
            assert launched >= 3 and len(invocations)==launched, (language,"invalid analyzer count or unchanged snapshot analyzed again")
            print(f"PASS {language}/{jdk}: exact snapshot reuses the static result",flush=True)
            await ws.send_json(dict(op="diagnostics",id=40,name=name,rev=2,offset=0,context=[]))
            stale=await ws.receive_json(timeout=4)
            assert stale["type"]=="unavailable" and stale["reason"]=="version-or-limit",stale
            print(f"PASS {language}/{jdk}: older revision not dispatched",flush=True)
            if language=="kotlin":
                await asyncio.sleep(.60)
                await ws.send_json(dict(op="update",name=name,text=bad+"\nval other=2",base=3))
                assert (await ws.receive_json(timeout=5))["rev"]==4
                launched=len(invocations)
                await ws.send_json(dict(op="diagnostics",id=41,name=name,rev=4,offset=0,context=[]))
                for _ in range(100):
                    if len(invocations)>launched:break
                    await asyncio.sleep(.01)
                assert len(invocations)>launched,"K2 static process was not admitted"
                await ws.send_json(dict(op="hover",id=42,name=name,rev=4,offset=1,context=[]))
                replies={}
                while len(replies)<2:
                    row=await ws.receive_json(timeout=18)
                    replies[row["id"]]=row
                assert replies[41]["type"]=="result" and replies[41]["data"] is None,replies
                assert replies[42]["type"]=="result",replies
                assert not diagnostics_engine.diagnostics_slot.busy
                print("PASS Kotlin: foreground preempts and joins the actual pinned K2 process",flush=True)
    finally:
        if gw is not None:await gw.cleanup()
        await wk.cleanup()

async def main():
    for language in ("java","kotlin","python"):
        await run(language)
    if os.getenv("TEST_DIAGNOSTICS_JDK25")=="1":
        await run("java",25)

if __name__=="__main__":
    asyncio.run(main())
