"""Real synthetic Gateway WS -> worker HTTP -> pinned JDK21 completion import metadata."""
import asyncio
import os
from pathlib import Path
import secrets
import subprocess
import sys
import tempfile
import uuid

from aiohttp import ClientSession, web

import gateway
import worker
from test_java_semantic import HERE, executable
from test_java_semantic_ws import bind


async def run(jdk):
    with tempfile.TemporaryDirectory(prefix="sc-java-import-") as tmp:
        classes = Path(tmp)
        java = executable(jdk, "java")
        subprocess.run([executable(jdk, "javac"), "--release", "21", "-encoding", "UTF-8",
                        "-d", str(classes), str(HERE / "JdkHints.java")], check=True)
        subprocess.run([java, "--add-modules", "ALL-SYSTEM", "-cp", str(classes),
                        "JdkHints", "--index", str(classes / "jdk21-symbols.tsv")], check=True)
        origin = "http://fixture.invalid"
        os.environ.update(LSP_WORKER_SECRET=secrets.token_urlsafe(32), LSP_ORIGINS=origin,
                          JDK_HINTS_CLASSES=str(classes), JDK21_JAVA=java)

        async def grant(request, kind, rid, question):
            if kind != "attempts" or request.cookies.get("smartcourse_session") != "fixture":
                raise web.HTTPForbidden()
            return dict(user="fixture", experiment=rid, attempt=rid, question=question, language="java", jdk=21)

        wk, worker_port = await bind(worker.app())
        gw = None
        try:
            gw, port = await bind(gateway.Gateway(auth=grant, workers=[f"http://127.0.0.1:{worker_port}"]).app())
            url = f"http://127.0.0.1:{port}/editor-ws/attempts/{uuid.uuid4()}/coding"
            async with ClientSession() as session, session.ws_connect(
                url, headers={"Origin": origin, "Cookie": "smartcourse_session=fixture"}
            ) as ws:
                await ws.send_json({"page": str(uuid.uuid4())})
                assert (await ws.receive_json(timeout=3))["role"] == "writer"
                cases = [
                    ("class Demo { Collec| value; }", "java.util.Collections", "java.util.Collections", True),
                    ("class Demo { Arra| value; }", "java.util.Arrays", "java.util.Arrays", True),
                    ("class Demo { JBut| value; }", "javax.swing.JButton", "javax.swing.JButton", True),
                    ("class Demo { Elem| value; }", "org.w3c.dom.Element", "org.w3c.dom.Element", False),
                    ("import java.util.Collec|;\nclass Demo {}", "java.util.Collections", "Collections", False),
                    ("class Demo { java.util.\n Collec| value; }", "java.util.Collections", "java.util.Collections", False),
                ]
                name = "Demo.java"
                for i, (sample, detail, insertion, imports) in enumerate(cases):
                    left, right = sample.split("|")
                    await ws.send_json(dict(op="update", name=name, text=left + right, base=i))
                    assert (await ws.receive_json(timeout=5))["rev"] == i + 1
                    await ws.send_json(dict(op="completion", id=i, name=name, rev=i + 1,
                                            offset=len(left.encode("utf-16-le")) // 2))
                    result = await ws.receive_json(timeout=20)
                    assert result["type"] == "result", result
                    row = next((item for item in result["data"] if item["detail"] == detail), None)
                    assert row and row["insertText"] == insertion, (sample, row, result)
                    if imports:
                        assert row["importTarget"] == detail and row["label"] == detail.rsplit(".", 1)[1], row
                    else:
                        assert "importTarget" not in row, (sample, row)
                    print("PASS", detail, row.get("importTarget", "no import action"), flush=True)
        finally:
            if gw is not None:
                await gw.cleanup()
            await wk.cleanup()


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("usage: test_java_import_target_ws.py /path/to/jdk21")
    asyncio.run(run(sys.argv[1]))
