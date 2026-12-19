"""Python compiler AST regressions + real loopback WS against a selected existing Pyright executable.

Usage: python test_python_semantic.py /path/to/pyright/langserver.index.js
"""
import asyncio
import os
from pathlib import Path
import secrets
import sys
import tempfile
import time
import uuid

from aiohttp import ClientSession, web

import gateway
import worker
from python_semantic import tokens
from test_java_semantic import decode
from test_java_semantic_ws import bind

SAMPLE = """class Point:
    @property
    def value(self):
        raise RuntimeError("must not execute")
    @staticmethod
    async def create(number):
        return number
    @classmethod
    def setup(cls):
        return cls
    def __add__(self, other):
        return self
def make():
    return Point()
"before 🐑"; result = Point()
made = make()
fake = mystery + result
raise RuntimeError("must not execute")
""".replace("\n","\r\n")

NEGATIVE = (
    ("def staticmethod(f): return f\nclass C:\n @staticmethod\n def func(self): pass", ["func"]),
    ("class C:\n property = object\n @property\n def prop(self): pass", ["prop"]),
    ("from alias import property\nclass C:\n @property\n def prop(self): pass", ["prop"]),
    ("from alias import *\nclass C:\n @staticmethod\n def func(self): pass", ["func"]),
    ("import builtins\nbuiltins.property=fn\nclass C:\n @property\n def prop(self): pass", ["prop"]),
    ("class C(metaclass=Unknown):\n @staticmethod\n def func(self): pass", ["func"]),
    ("class C:\n @another\n @property\n def prop(self): pass", ["prop"]),
    ("if switch:\n property = object\nclass C:\n @property\n def prop(self): pass", ["prop"]),
)


def check_main(payload):
    assert payload is not None
    found = decode(payload,SAMPLE)
    checks = [
        ("Point","class",["declaration"]), ("Point","class",[]), ("value","property",["declaration"]),
        ("create","method",["declaration","static"]), ("setup","method",["declaration"]),
        ("number","parameter",["declaration"]), ("__add__","method",["declaration"]),
        ("make","function",["declaration"]), ("make","function",[]),
    ]
    for name,kind,mods in checks:
        assert any(r[3]==name and r[4]==kind and r[5]==mods for r in found), (name,kind,mods,found)
    assert not any(x[3] in ("+","mystery","RuntimeError","staticmethod","property","classmethod") for x in found)
    line=next(i for i,row in enumerate(SAMPLE.splitlines()) if "🐑" in row)
    txt=SAMPLE.splitlines()[line]
    col=len(txt[:txt.index("Point")].encode("utf-16-le"))//2
    assert any(r[0]==line and r[1]==col and r[3]=="Point" for r in found)
    return len(found)


async def check_ws(cli):
    origin="http://fixture.invalid"; iid=str(uuid.uuid4())
    with tempfile.TemporaryDirectory(prefix="sc-py-ast-ws-") as local:
        os.environ.update(LSP_ORIGINS=origin,LSP_WORKER_SECRET=secrets.token_urlsafe(40),
                          PYRIGHT_CLI=str(Path(cli).resolve()),LSP_PY_TYPES=local)
        wk, port=await bind(worker.app())
        async def grant(req,*args):
            if req.cookies.get("smartcourse_session")!="synthetic":raise web.HTTPForbidden()
            return dict(user="synthetic",experiment=iid,attempt=iid,question="py",language="python",jdk=21)
        service=gateway.Gateway(auth=grant,workers=[f"http://127.0.0.1:{port}"])
        gw, public=await bind(service.app())
        try:
            async with ClientSession() as client:
                async with client.ws_connect(f"http://127.0.0.1:{public}/editor-ws/attempts/{iid}/py",
                    headers={"Origin":origin,"Cookie":"smartcourse_session=synthetic"}) as ws:
                    async def ask(**fields):
                        await ws.send_json(fields)
                        return await ws.receive_json(timeout=10)
                    assert (await ask(page=str(uuid.uuid4())))["role"]=="writer"
                    name="main.py"
                    assert (await ask(op="update",base=0,name=name,text=SAMPLE))["rev"]==1
                    src=dict(op="semanticTokens",rev=1,name=name,offset=0)
                    good=await ask(id=1,**src)
                    assert good["type"]=="result" and good["rev"]==1,good
                    n=check_main(good["data"])
                    assert (await ask(id=2,**src))["data"]==good["data"]
                    assert (await ask(id=3,**{**src,"rev":0}))["reason"]=="version-or-limit"
                    print("PASS loopback WS Python AST subset, typed roles, warm cache and stale rejection;",n,"tokens")
        finally:
            await gw.cleanup()
            await wk.cleanup()


if __name__=="__main__":
    check_main(tokens(SAMPLE))
    for source,targets in NEGATIVE:
        rows=decode(tokens(source),source)
        for word in targets:
            assert any(r[3]==word and r[4]=="method" and r[5]==["declaration"] for r in rows),rows
            assert not any(r[3]==word and (r[4]=="property" or "static" in r[5]) for r in rows),rows
    shadow="class Target: pass\nTarget = another\ncall = Target()"
    assert [(r[3],r[5]) for r in decode(tokens(shadow),shadow) if r[3]=="Target"]==[("Target",["declaration"])]
    assert tokens("def unfinished(") is None and tokens("A"*40001) is None
    stress="".join(f"def f{i}(x): return x\n" for i in range(1350))
    t=time.perf_counter()
    assert tokens(stress)
    print("PASS Python AST direct, 8 overwrite/ambiguity cases; bounded synthetic parser seconds",round(time.perf_counter()-t,4))
    asyncio.run(check_ws(sys.argv[1]))
