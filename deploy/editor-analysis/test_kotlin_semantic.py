"""Real loopback WS→K2:
python test_kotlin_semantic.py <java-executable> <analysis-classpath> <jdk-home> <stdlib-jar>
Compile the two Kotlin entry points as in the editor Dockerfile before running.
"""
import asyncio
import json
import os
import sys
import time
import uuid

from aiohttp import ClientSession, web

import gateway
import worker
from test_java_semantic import decode
from test_java_semantic_ws import bind

SOURCE = """package lab

annotation class Tag
interface Work
enum class Mode { READY, WAIT }
object Tools {
    @JvmStatic fun launch(input: Int): Int = input
    fun helper(input: Int): Int = input
}
const val LIMIT = 7
@Tag class Vec(val number: Int) : Work {
    var current = 3
    private val pristine = 4
    operator fun plus(other: Vec): Vec = Vec(number + other.number)
}
operator fun Vec.unaryMinus(): Vec = Vec(-number)

fun example(a: Vec, b: Vec) {
    val unicode = "emoji 🐑"; val c = a + b
    val negative = -c
    val ordinary = 1 + 2
    val text = "a" + "b"
    val state = Mode.READY
    val external = Sibling(1) + Sibling(2)
    val field = c.current
    val calculated = Tools.launch(LIMIT) + Tools.helper(field)
    val awt = java.awt.Point(1, 2)
    val left = awt.x
    val output = java.lang.System.out
    val unsupported = a + "not a Vec"
    unknown.halo()
}
""".replace("\n", "\r\n")
SIBLING = "package lab; class Sibling(val n: Int) { operator fun plus(o: Sibling): Sibling = Sibling(n + o.n) }"
DOCUMENT = "Main.kt"


def check_semantics(data, text):
    rows = decode(data, text)
    lines = text.splitlines()
    cases = [
        ("annotation class Tag", "Tag", "annotation", "declaration"),
        ("interface Work", "Work", "interface", "declaration"),
        ("enum class Mode", "Mode", "enum", "declaration"),
        ("enum class Mode", "READY", "enumMember", "declaration"),
        ("object Tools", "Tools", "object", "declaration"),
        ("@JvmStatic fun launch", "launch", "method", "static"),
        ("const val LIMIT", "LIMIT", "constant", "declaration"),
        ("@Tag class Vec", "Tag", "annotation", None),
        ("@Tag class Vec", "Vec", "class", "declaration"),
        ("@Tag class Vec", "number", "property", "declaration"),
        ("@Tag class Vec", "Work", "interface", None),
        ("var current", "current", "property", "declaration"),
        ("private val pristine", "pristine", "property", "readonly"),
        ("val c = a + b", "+", "operator", "overloaded"),
        ("val negative = -c", "-", "operator", "overloaded"),
        ("val external = Sibling", "+", "operator", "overloaded"),
        ("val external = Sibling", "Sibling", "constructor", None),
        ("val calculated", "launch", "method", "static"),
        ("val calculated", "helper", "method", None),
        ("val left = awt.x", "x", "field", None),
        ("val output = java.lang.System.out", "out", "field", "static"),
    ]
    for fragment, word, kind, mod in cases:
        line = next(i for i, text_line in enumerate(lines) if fragment in text_line)
        assert any(row[0] == line and row[3] == word and row[4] == kind and (mod is None or mod in row[5])
                   for row in rows), (fragment, word, kind, mod, [r for r in rows if r[0] == line])
    for fragment in ("val ordinary", 'val text = "a"', "val unsupported", "Tools.helper", "number + other"):
        line = next(i for i, text_line in enumerate(lines) if fragment in text_line)
        assert all(row[0] != line or row[4] != "operator" for row in rows), (fragment, rows)
    assert not {"halo","unknown"} & {row[3] for row in rows}
    line = next(i for i, text_line in enumerate(lines) if "🐑" in text_line)
    col = len(lines[line][:lines[line].index("c =")].encode("utf-16-le")) // 2
    assert any(row[0] == line and row[1] == col and row[3] == "c" for row in rows)
    return len(rows)


async def test(runtime, cp, jdk, stdlib):
    origin = "http://fixture.invalid"
    lab = str(uuid.uuid4())
    os.environ.update(
        LSP_ORIGINS=origin, LSP_WORKER_SECRET="kotlin-fixture-loopback-only-" + lab,
        ANALYSIS_JAVA=runtime, KOTLIN_ANALYSIS_CP=cp, KOTLIN_STDLIB=stdlib, JDK21_HOME=jdk,
    )
    wk, worker_port = await bind(worker.app())
    async def grant(r, kind, id, q):
        if r.cookies.get("smartcourse_session") != "fixture":raise web.HTTPForbidden()
        return dict(user="fixture",experiment=id,attempt=id,question=q,language="kotlin",jdk=21)
    service = gateway.Gateway(auth=grant, workers=[f"http://127.0.0.1:{worker_port}"])
    gw, port = await bind(service.app())
    try:
        async with ClientSession() as client:
            async with client.ws_connect(f"http://127.0.0.1:{port}/editor-ws/attempts/{lab}/k",
                    headers={"Origin":origin,"Cookie":"smartcourse_session=fixture"}) as socket:
                async def ask(**fields):
                    await socket.send_json(fields)
                    return await socket.receive_json(timeout=16)

                assert (await ask(page=str(uuid.uuid4())))["role"] == "writer"
                assert (await ask(op="update", name=DOCUMENT, text=SOURCE, base=0))["rev"] == 1
                request = dict(op="semanticTokens", name=DOCUMENT, rev=1, offset=0,
                        context=[dict(name="Sibling.kt",content=SIBLING)])
                started=time.perf_counter()
                reply=await ask(id=1, **request)
                cold=time.perf_counter()-started
                assert reply["type"] == "result" and reply["rev"] == 1 and reply["data"], reply
                n=check_semantics(reply["data"], SOURCE)
                started=time.perf_counter()
                cached=await ask(id=2, **request)
                hot=time.perf_counter()-started
                assert cached["data"]==reply["data"] and hot < max(0.12,cold/4)
                assert await ask(id=3, **{**request,"rev":0}) == {
                    "type":"unavailable","id":3,"reason":"version-or-limit"
                }

                changed=SOURCE.replace("\r\n","\n")+"\nfun suggest(v: Vec) { v.cu }\n"
                assert (await ask(op="update",name=DOCUMENT,text=changed,base=1))["rev"]==2
                await asyncio.sleep(1.55)
                await socket.send_json(dict(id=4, **{**request,"rev":2}))
                for _ in range(100):
                    analyzer=worker.slot.kotlin_semantic
                    if analyzer is not None and analyzer.process is not None:
                        retired=analyzer.process
                        break
                    await asyncio.sleep(.01)
                else:raise AssertionError("real K2 background child did not start")
                assert retired.returncode is None
                pos=changed.index("v.cu")+len("v.cu")
                offset=len(changed[:pos].encode("utf-16-le"))//2
                started=time.perf_counter()
                await socket.send_json(dict(id=5,op="completion",name=DOCUMENT,rev=2,offset=offset,
                                            context=request["context"]))
                values={}
                for _ in range(2):
                    received=await socket.receive_json(timeout=16)
                    values[received["id"]]=received
                elapsed=time.perf_counter()-started
                assert retired.returncode not in (None,0), retired.returncode
                assert values[4]["data"] is None
                assert values[5]["type"] == "result" and any(t["label"]=="current" for t in values[5]["data"]), values[5]
                print(json.dumps({"result":"PASS real K2 symbols and successful custom operators over WS",
                    "tokens":n,"cold_s":round(cold,3),"cached_s":round(hot,5),"foreground_completion_with_preemption_s":round(elapsed,3),
                    "foreground_preempted_running_child":True,"jdk":jdk}))
    finally:
        await gw.cleanup()
        await wk.cleanup()


if __name__ == "__main__":
    if len(sys.argv) != 5:
        raise SystemExit(__doc__)
    asyncio.run(test(*sys.argv[1:]))
