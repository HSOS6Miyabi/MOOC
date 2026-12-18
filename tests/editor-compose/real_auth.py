"""Disposable, synthetic SmartCourse/V1 API + reverse proxy + actual WebSocket/analysis canary."""
import asyncio
import os
import secrets
import uuid

from aiohttp import ClientSession, CookieJar, WSMsgType, WSServerHandshakeError

TRANSPORT = os.environ["SC_COMPOSE_TEST_TRANSPORT"]
ORIGIN = os.environ["SC_COMPOSE_TEST_ORIGIN"]
DOCUMENT = "main.py"
PYTHON = "import scipy.optimize as opt\nopt.minim"


def tag():
    return str(uuid.uuid4())


async def request(client, path, payload=None):
    async with client.request(
        "GET" if payload is None else "POST", TRANSPORT + "/api/v1" + path,
        json=payload, headers={"Origin": ORIGIN}
    ) as response:
        assert response.status // 100 == 2, (path, response.status)
        return None if response.status == 204 else await response.json()


async def connect(client, path, origin=ORIGIN, resume=None):
    ws = await client.ws_connect(TRANSPORT + path, headers={"Origin": origin})
    await ws.send_json(dict(page=tag(), resume=resume))
    ready = await ws.receive_json(timeout=8)
    assert ready["type"] == "ready", ready.get("type")
    return ws, ready


async def command(ws, op, name=DOCUMENT, **kwargs):
    await ws.send_json(dict(op=op, name=name, **kwargs))
    return await ws.receive_json(timeout=32)


async def update(ws, name, text, base=0):
    answer = await command(ws, "update", name, base=base, text=text)
    assert answer.get("type") == "ack" and answer["rev"] == base + 1, answer.get("type")
    return answer["rev"]


async def analyze(ws, op, name, prefix, rev, ident, **opts):
    result = await command(ws, op, name, rev=rev, offset=len(prefix.encode("utf-16-le")) // 2, id=ident, **opts)
    assert result.get("type") == "result" and result["rev"] == rev, (op, result.get("type"), result.get("reason"))
    return result["data"]


async def main():
    async with (ClientSession(cookie_jar=CookieJar(unsafe=True)) as admin,
                ClientSession(cookie_jar=CookieJar(unsafe=True)) as teacher,
                ClientSession(cookie_jar=CookieJar(unsafe=True)) as first,
                ClientSession(cookie_jar=CookieJar(unsafe=True)) as peer,
                ClientSession(cookie_jar=CookieJar(unsafe=True)) as outsider,
                ClientSession(cookie_jar=CookieJar(unsafe=True)) as anon):
        await request(admin, "/auth/admin", {"token": os.environ["SC_COMPOSE_TEST_ADMIN"]})
        names = []
        for client, role in ((teacher, "teacher"), (first, "student"), (peer, "student"), (outsider, "student")):
            name, password = "compose-" + tag()[:10], secrets.token_urlsafe(24)
            await request(admin, "/admin/local-accounts", dict(role=role, username=name, display_name=name, password=password))
            await request(client, "/auth/local", dict(username=name, password=password))
            names.append(name)
        cid = (await request(teacher, "/classes", dict(name="Compose editor disposable")))["id"]
        for name in names[1:3]:
            await request(teacher, f"/classes/{cid}/members", dict(username="local:" + name, role="student", status="active"))

        async def lab(title):
            def question(i, language, target=21):
                return dict(id=i, type="java", language=language, jdk_target=target,
                            entrypoint={"java": "Main", "kotlin": "MainKt", "python": "main.py"}[language],
                            judge_mode="stdin", prompt="Synthetic", points=4,
                            tests=[{"input": "1", "expected": "1", "weight": 1}])
            return (await request(teacher, f"/classes/{cid}/assessments", dict(
                title=title, mode="lab", published=True, config={}, questions=[
                    question("python", "python"), question("samefile", "python"),
                    question("kotlin", "kotlin"), question("swing", "java"), question("java25", "java", 25)
                ])))["id"]

        lid = await lab("Compose mixed semantics")
        extra = await lab("Compose separate experiment")
        own = (await request(first, f"/assessments/{lid}/start", {}))["attempt_id"]
        others = (await request(peer, f"/assessments/{lid}/start", {}))["attempt_id"]
        another = (await request(first, f"/assessments/{extra}/start", {}))["attempt_id"]

        def url(question, attempt=own):
            return f"/editor-ws/attempts/{attempt}/{question}"

        teacher_url = f"/editor-ws/assessments/{lid}/python"
        for client, path, origin in (
            (anon, url("python"), ORIGIN), (outsider, url("python"), ORIGIN),
            (peer, url("python"), ORIGIN), (first, url("python"), "https://wrong-origin.invalid"),
            (first, teacher_url, ORIGIN), (first, url("not-an-assigned-question"), ORIGIN),
        ):
            try:
                ws, _ = await connect(client, path, origin)
            except WSServerHandshakeError as error:
                assert error.status in (400, 401, 403, 404), error.status
            else:
                await ws.close()
                raise AssertionError("unintended grant")
        tw, th = await connect(teacher, teacher_url)
        assert th["role"] == "writer"
        await tw.close()
        print('PASS real auth: anonymous/wrong origin/user/teacher route/question denied', flush=True)

        a, hi = await connect(first, url("python"))
        assert hi["role"] == "writer"
        rev = await update(a, DOCUMENT, PYTHON)
        items = await analyze(a, "completion", DOCUMENT, PYTHON, rev, 1)
        minimize = next(x for x in items if x["label"] == "minimize")
        help_ = await analyze(a, "resolve", DOCUMENT, PYTHON, rev, 2, token=minimize["token"])
        assert help_["documentation"] and minimize["label"] == "minimize"
        txt = "import pandas as pd\npd.DataFrame("
        rev = await update(a, DOCUMENT, txt, rev)
        sig = await analyze(a, "signature", DOCUMENT, txt, rev, 3)
        assert any("DataFrame" in entry["label"] for entry in sig["signatures"]), sig
        print('PASS real Pyright SciPy selection documentation and Pandas signature', flush=True)

        b, bh = await connect(first, url("python"))
        assert bh["role"] == "reader"
        assert (await command(b, "update", base=rev, text="wrong writer"))["type"] == "conflict"
        takeover = await command(b, "takeover")
        assert takeover["role"] == "writer" and (await a.receive_json(timeout=8))["role"] == "reader"
        assert (await command(a, "update", base=rev, text="stale"))["type"] == "conflict"
        await b.close()
        resumed, state = await connect(first, url("python"), resume=takeover["ticket"])
        assert state["role"] == "writer" and (await command(resumed, "read"))["text"] == txt
        assert (await command(resumed, "update", base=0, text="stale"))["type"] == "conflict"

        for client, path in ((first, url("samefile")), (peer, url("python", others)), (first, url("python", another))):
            x, _ = await connect(client, path)
            assert (await command(x, "read"))["text"] is None
            await x.close()

        print('PASS lease/takeover/stale write/resume and per-attempt/question document isolation', flush=True)

        # Open the second language on the same experiment: explicit takeover moves the one
        # writer lease; both private worker slots must support simultaneous analysis scopes.
        k, kh = await connect(first, url("kotlin"))
        assert kh["role"] == "reader"
        klease = await command(k, "takeover")
        assert klease["role"] == "writer"
        assert (await a.receive_json(timeout=8))["role"] == "reader"
        assert (await resumed.receive_json(timeout=8))["role"] == "reader"
        prep = "/** Compose source documentation. */\nfun String.courseProbe(times: Int): String = repeat(times)\nfun t(){ \"z\".coursePr"
        k_rev = await update(k, "Main.kt", prep + " }")
        hit = next(i for i in await analyze(k, "completion", "Main.kt", prep, k_rev, 4) if i["label"] == "courseProbe")
        resolved = await analyze(k, "resolve", "Main.kt", prep, k_rev, 5, token=hit["token"])
        assert "times: Int" in resolved["detail"] and "Compose source documentation" in resolved["documentation"]
        prep2 = prep.replace('"z".coursePr', "1.coursePr")
        k_rev = await update(k, "Main.kt", prep2 + " }", k_rev)
        assert not any(i["label"] == "courseProbe" for i in await analyze(k, "completion", "Main.kt", prep2, k_rev, 6))
        print('PASS Kotlin extension receiver validation and resolved KDoc using the second analysis slot', flush=True)
        await resumed.close()
        await a.close()
        await k.close()

        # One new question with the writer reclaim releases the old slots. Candidate admits only
        # public JDK modules and same-question sources; verify Swing/AWT and a real JDK25 API.
        j, jhi = await connect(first, url("swing"), resume=klease["ticket"])
        if jhi["role"] == "reader":
            await command(j, "takeover")
        pre = "import javax.swing.*; import java.awt.*; class Main { void f(JButton b) { b.addAct"
        jrev = await update(j, "Main.java", pre + "; } }")
        hit = next(i for i in await analyze(j, "completion", "Main.java", pre, jrev, 7) if i["label"] == "addActionListener")
        detail = await analyze(j, "resolve", "Main.java", pre, jrev, 8, token=hit["token"])
        assert "ActionListener" in detail["detail"] and detail["documentation"]
        pre = "import javax.swing.*; class Main {void f(){new JTable("
        jrev = await update(j, "Main.java", pre + ");}}", jrev)
        s = await analyze(j, "signature", "Main.java", pre, jrev, 9)
        assert len(s["signatures"]) > 2 and any("TableModel" in e["label"] for e in s["signatures"])
        await j.close()
        j25, jhi = await connect(first, url("java25"))
        if jhi["role"] == "reader":
            jhi = await command(j25, "takeover")
        pre = 'class Main { void f(){ ScopedValue.wh'
        jrev = await update(j25, "Main.java", pre + '; }}')
        j25_item = next(i for i in await analyze(j25, "completion", "Main.java", pre, jrev, 10) if i["label"] == "where")
        detail_25 = await analyze(j25, "resolve", "Main.java", pre, jrev, 11, token=j25_item["token"])
        assert detail_25["documentation"] and "ScopedValue" in detail_25["detail"]
        print('PASS actual Swing docs and JTable overloads on JDK21; newer ScopedValue with official docs on JDK25', flush=True)
        await j25.close()
        await asyncio.sleep(34)

        empty, _ = await connect(first, url("python"), resume=jhi["ticket"])
        assert (await command(empty, "read"))["text"] is None
        await request(first, "/auth/logout", {})
        await empty.send_json({"op": "read", "name": DOCUMENT})
        closed = await empty.receive(timeout=14)
        assert closed.type in (WSMsgType.CLOSE, WSMsgType.CLOSED, WSMsgType.CLOSING)
        await empty.close()
        print("PASS official Compose via nginx: real cookie/grants; pyright scipy/pandas; Kotlin extension/type/docs; Swing+JDK25; two writers/tabs and attempts isolated; reconnect, expiry and logout revoke.", flush=True)


if __name__ == "__main__":
    asyncio.run(main())
