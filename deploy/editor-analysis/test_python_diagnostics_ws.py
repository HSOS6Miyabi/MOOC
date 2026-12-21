"""Python-only diagnostics regression: locked Pyright via real local gateway + worker.

Run after npm ci in deploy/editor-analysis and installing its Python requirements:
    python test_python_diagnostics_ws.py
PYRIGHT_CLI can instead point to the bundled langserver.index.js. All analyzed
documents are synthetic strings; they are not imported or executed.
"""

import asyncio
import os
from pathlib import Path
import secrets
import uuid
from unittest.mock import patch

from aiohttp import ClientSession, web

import gateway
from pyright_protocol import Analyzer
from test_java_semantic_ws import bind
import worker


FILES = [
    ("typed expressions", """\
from typing import Callable, TypeVar, overload
@overload
def convert(value: int) -> int: ...
@overload
def convert(value: str) -> str: ...
def convert(value: int | str) -> int | str:
    return value
bad_overload = convert(object())  # overload
count = 1
count()  # noncallable
number: int = "x"  # assignment
bad_operator = 1 + "x"  # operator
class Box:
    def __init__(self, count: int) -> None: self.count = count
Box("x")  # constructor
Box(1).bogus  # member
Box(missing=1)  # keyword
def use_callback(cb: Callable[[int], str]) -> str: return cb(0)
def callback(value: str) -> str: return value
use_callback(callback)  # callback
T = TypeVar("T")
def combine(a: list[T], b: T) -> T: return b
combine([1], "x")  # generic
def nullable(value: list[int] | None) -> int:
    return value[0]  # none subscript
value = [1]["x"]  # bad index
def condition(flag: bool) -> int:
    if flag: answer = 1
    return answer  # possibly unbound
def optional_call(fn: Callable[[int], str] | None) -> str:
    return fn(1)  # none call
""", {"overload": "No overloads", "noncallable": "not callable",
      "assignment": "not assignable", "operator": 'Operator "+"',
      "constructor": 'parameter "count"', "member": 'attribute "bogus"',
      "keyword": 'parameter named "missing"', "callback": 'parameter "cb"',
      "generic": 'parameter "b"', "none subscript": "not subscriptable",
      "bad index": "__getitem__", "possibly unbound": "possibly unbound",
      "none call": "cannot be called"}),
    ("declarations and explicit invoke", """\
from typing import Callable, Final, Protocol
value: Final[int] = 1
value = 2  # final
duplicate: int = 3  # redeclared
duplicate: str = "x"
class Parent:
    def setup(self, n: int) -> str: return str(n)
class Child(Parent):
    def setup(self, n: str) -> int: return 1  # override
class CallableClass:
    def __call__(self, n: int) -> int: return n
CallableClass().__call__("x")  # explicit class call
class Callback(Protocol):
    def __call__(self, n: int) -> int: ...
def check_invoke(callback: Callback):
    return callback.__call__("x")  # explicit protocol call
def check_function(func: Callable[[int], int]):
    return func("x")  # typed function call
""", {"final": "Final and cannot be reassigned", "redeclared": "obscured by a declaration",
      "override": "incompatible manner", "explicit class call": 'parameter "n"',
      "explicit protocol call": 'parameter "n"', "typed function call": "cannot be assigned"}),
    ("iteration", """\
from typing import Iterable, Iterator
def bad_iter() -> None:
    for item in 1: pass  # for
def wrong_unpack(items: list[tuple[int, int]]) -> None:
    for a, b, c in items: pass  # unpack
def wrong_yield() -> Iterator[int]:
    yield "hello"  # yield
def wrong_yield_from(items: Iterable[str]) -> Iterator[int]:
    yield from items  # yield from
def wrong_next(items: Iterable[int]) -> None:
    next(items)  # next
async def sync_as_async(items: list[int]) -> None:
    async for item in items: pass  # async for
def wrong_comprehension() -> None:
    _ = [item for item in 1]  # comprehension
class NotIterator:
    def __iter__(self) -> int: return 1
def bad_iterator_method() -> None:
    for item in NotIterator(): pass  # bad __iter__
def optional_iter(items: Iterable[int] | None) -> None:
    for item in items: pass  # none iterable
""", {"for": "not iterable", "unpack": "Tuple size mismatch",
      "yield": "Return type of generator", "yield from": "Return type of generator",
      "next": "SupportsNext", "async for": "not iterable",
      "comprehension": "not iterable", "bad __iter__": "not iterable",
      "none iterable": "cannot be used as iterable value"}),
    ("valid Python", """\
from collections.abc import AsyncIterator, Iterable, Iterator
from dataclasses import dataclass
from typing import Any, Callable, NamedTuple, Protocol
def untyped(callback, items):
    return [callback(item).dynamic_member() for item in items]
def dynamic(value: Any) -> None:
    value.unknown(1)
    for item in value:
        item()
@dataclass
class Record:
    count: int
class Product(NamedTuple):
    amount: int
class Counter(Protocol):
    count: int
class LateInit:
    value: int
    def configure(self, value: int) -> None: self.value = value
    def get(self) -> int: return self.value
def typed_and_narrowed(items: list[int] | None) -> int:
    if items is None: return 0
    return items[0]
def iter_and_unpack(items: Iterable[tuple[int, int]]) -> Iterator[int]:
    for first, second in items:
        yield first + second
async def async_items() -> AsyncIterator[int]:
    yield 1
async def consume_async() -> list[int]:
    return [value async for value in async_items()]
def call_clean(fn: Callable[[int], int]) -> int:
    return fn(1)
""", {}),
]


def validate_rows(rows, source, sources=("Pyright",)):
    lengths = [len(line.encode("utf-16-le")) // 2 for line in source.split("\n")]
    assert isinstance(rows, list), rows
    for row in rows:
        assert row["source"] in sources and row["severity"] in (1, 2, 3, 4), row
        assert 0 < len(row["message"]) <= 600, row
        start, end = [(p["line"], p["character"])
                      for p in (row["range"]["start"], row["range"]["end"])]
        assert start <= end, row
        assert all(0 <= line < len(lengths) and 0 <= col <= lengths[line]
                   for line, col in (start, end)), row


async def run():
    origin = "http://fixture.invalid"
    os.environ.update(LSP_STATIC_DIAGNOSTICS="1", LSP_WORKER_SECRET=secrets.token_urlsafe(32),
                      LSP_ORIGINS=origin)
    os.environ.setdefault("LSP_PY_TYPES", "")
    os.environ.setdefault("PYRIGHT_CLI", str(Path(__file__).resolve().parent /
                                               "node_modules" / "pyright" / "langserver.index.js"))
    if not Path(os.environ["PYRIGHT_CLI"]).is_file():
        raise RuntimeError("Set PYRIGHT_CLI to the locked Pyright LSP from the worker image or npm ci.")

    async def grant(request, kind, resource, question):
        if request.cookies.get("smartcourse_session") != "python-fixture":
            raise web.HTTPForbidden()
        return dict(user="fixture", experiment=resource, attempt=resource,
                    question=question, language="python", jdk=21)

    worker_runner, worker_port = await bind(worker.app())
    gateway_runner = None
    try:
        gateway_runner, port = await bind(gateway.Gateway(
            auth=grant, workers=[f"http://127.0.0.1:{worker_port}"]
        ).app())
        async with ClientSession() as session, session.ws_connect(
            f"http://127.0.0.1:{port}/editor-ws/attempts/{uuid.uuid4()}/coding",
            headers={"Origin": origin, "Cookie": "smartcourse_session=python-fixture"}
        ) as ws:
            await ws.send_json({"page": str(uuid.uuid4())})
            ready = await ws.receive_json(timeout=5)
            assert ready["role"] == "writer" and ready["capabilities"]["diagnostics"] is True, ready
            revisions = {}
            request_id = 0

            async def edit(source, context=None, name="main.py", sources=("Pyright",)):
                nonlocal request_id
                base = revisions.get(name, 0)
                await ws.send_json(dict(op="update", name=name, text=source, base=base))
                ack = await ws.receive_json(timeout=5)
                revision = base + 1
                assert (ack["type"], ack["name"], ack["rev"]) == ("ack", name, revision), ack
                revisions[name] = revision
                request_id += 1
                await ws.send_json(dict(op="diagnostics", id=request_id, name=name, rev=revision,
                                        offset=0, context=context or []))
                result = await ws.receive_json(timeout=19)
                assert (result["type"], result["id"], result["rev"]) == (
                    "result", request_id, revision
                ), result
                rows = result["data"]
                validate_rows(rows, source, sources)
                return rows

            for label, source, expected in FILES:
                rows = await edit(source)
                markers = {line.split("  # ", 1)[1]: number
                           for number, line in enumerate(source.splitlines()) if "  # " in line}
                if not expected:
                    assert rows == [], (label, rows)
                for marker, message in expected.items():
                    assert any(row["severity"] == 1
                               and row["range"]["start"]["line"] == markers[marker]
                               and message in row["message"] for row in rows), (
                                   label, marker, message, rows)
                print(f"PASS {label}: {len(expected)} required errors, {len(rows)} total", flush=True)


            literal_sources = ("Pyright", "SmartCourse Python")
            def ours(rows):
                return [row for row in rows if row["source"] == literal_sources[1]]

            for source, snippet in [
                ("result = 'ab'[2]\n", "2"),
                ("result = b'ab'[2]\n", "2"),
                ("result = [1, 2][-3]\n", "-3"),
                ("result = [][-1]\n", "-1"),
                ("a = '🐑'; result = '🐑b'[2]\r\n", "2"),
            ]:
                rows = await edit(source, name="literal.py", sources=literal_sources)
                extra = ours(rows)
                assert len(extra) == 1 and len(rows) == 1, (source, rows)
                begin = source.rindex(snippet)
                start = len(source[:begin].encode("utf-16-le")) // 2
                row = extra[0]
                assert row["severity"] == 2 and "IndexError" in row["message"], row
                assert row["range"] == dict(
                    start=dict(line=0, character=start),
                    end=dict(line=0, character=start + len(snippet))), row
            await asyncio.sleep(1.05)  # fixture pacing under the real gateway's rate budget
            for source in [
                "answer = 'xy'[-2]\n",
                "answer = '🐑b'[1]\n",
                "answer = 'abc'[99:100:1]\n",
                "answer = 'abc'[::0]\n", # a different concern deliberately out of scope
                "if False:\n    x = 'ab'[9]\n",
                "x = False and 'ab'[9]\n",
                "x = 0 if True else 'ab'[9]\n",
                "def unused() -> None:\n    x = 'ab'[9]\n",
                "x = ['ab'][0]\nresult = x[9]\n",
                "base = [1, 2]\nresult = [*base][9]\n",
                "value = [x for x in [1, 2]][9]\n",
                "def risky(): raise ValueError()\nanswer = [risky()][9]\n",
                "raise RuntimeError()\nanswer = 'ab'[9]\n",
                "try:\n    answer = 'ab'[9]\nexcept IndexError:\n    pass\n",
                "answer = 'ab'[9]  # type: ignore\n",
                "broken = 'ab'[\n",
            ]:
                assert not ours(await edit(source, name="literal.py", sources=literal_sources)), source
            unchanged_tuple = await edit("answer = (1, 2)[3]\n", name="literal.py", sources=literal_sources)
            assert len(unchanged_tuple) == 1 and unchanged_tuple[0]["source"] == "Pyright" and \
                "out of range" in unchanged_tuple[0]["message"], unchanged_tuple
            print("PASS supplemental literal bounds, precise UTF-16 emoji/CRLF, skips effect/alias/dead/tuple and type control", flush=True)

            # Same resident analyzer, actual revisions: errors disappear after a fix
            # and a later edit can correctly contain a warning instead of an error.
            assert await edit("answer: int = 42\n") == []
            warning_rows = await edit('answer = "\\q"\n')
            assert len(warning_rows) == 1 and warning_rows[0]["severity"] == 2 and \
                "escape" in warning_rows[0]["message"].lower(), warning_rows
            assert await edit("answer = 'q'\n") == []
            print("PASS revision clean -> real warning -> clean; warning severity preserved", flush=True)

            # Keep the current editor source unchanged while the accepted sibling
            # text changes. This must invalidate both resolved and missing imports.
            watched = []
            original_send = Analyzer.send

            async def watch_send(analyzer, message):
                if message.get("method") == "workspace/didChangeWatchedFiles":
                    watched.append(message["params"]["changes"])
                return await original_send(analyzer, message)

            with patch.object(Analyzer, "send", watch_send):
                for module, preexisting in [("project_helper", True), ("late_helper", False)]:
                    # Keep this fast local fixture below the real gateway's 40 messages/s.
                    await asyncio.sleep(1.05)
                    name = f"{module}.py"
                    main = f"from {module} import process\nsymbol = '\U0001f411'; result = process('text')\n"
                    int_helper = "def process(number: int) -> int: return number\n"
                    str_helper = "def process(number: str) -> str:\r\n    return number\r\n"
                    bad = [dict(name=name, content=int_helper)]
                    good = [dict(name=name, content=str_helper)]
                    stages = [
                        ("mismatch", bad, [1], "type"),
                        ("fixed", good, [2], "clear"),
                        ("unchanged", good, [], "clear"),
                        ("returned", bad, [2], "type"),
                        ("removed", [], [3], "missing"),
                        ("readded", good, [1], "clear"),
                    ]
                    if not preexisting:
                        stages.insert(0, ("first-missing", [], [], "missing"))
                    for step, context, events, result in stages:
                        watched.clear()
                        rows = await edit(main, context)
                        assert len(watched) == (1 if events else 0), (module, step, watched)
                        if events:
                            assert all(change["uri"].endswith("/" + name) for change in watched[0]), watched
                            assert [change["type"] for change in watched[0]] == events, watched
                        if result == "clear":
                            assert rows == [], (module, step, rows)
                        else:
                            assert len(rows) == 1 and rows[0]["severity"] == 1, (module, step, rows)
                            row = rows[0]
                            if result == "missing":
                                assert f'Import "{module}" could not be resolved' in row["message"], row
                            else:
                                assert "not assignable to" in row["message"] and '"int"' in row["message"], row
                                col = len(main.splitlines()[1].split("'text'")[0].encode("utf-16-le")) // 2
                                assert row["range"] == dict(start=dict(line=1, character=col),
                                                            end=dict(line=1, character=col + len("'text'"))), row
                    # Once a sibling is opened as its own document, updates
                    # continue through didChange and still require no file event.
                    watched.clear()
                    await edit(str_helper, [dict(name="main.py", content=main)], name=name)
                    assert watched == [], watched
                    rows = await edit(main, bad)
                    assert len(rows) == 1 and '"int"' in rows[0]["message"] and watched == [], (rows, watched)
                    rows = await edit(main, [])
                    assert len(rows) == 1 and "could not be resolved" in rows[0]["message"], rows
                    assert len(watched) == 1 and [change["type"] for change in watched[0]] == [3], watched
                    print(f"PASS {module}: create/change/no-op/delete/recreate + open-sibling updates and UTF-16",
                          flush=True)
    finally:
        if gateway_runner is not None:
            await gateway_runner.cleanup()
        await worker_runner.cleanup()


if __name__ == "__main__":
    asyncio.run(run())
