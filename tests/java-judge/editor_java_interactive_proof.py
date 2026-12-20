"""Native trusted JVM prototype acceptance, not an application deployment."""
import argparse
import contextlib
import asyncio
import ctypes
from ctypes import wintypes
import json
import math
from pathlib import Path
import re
import statistics
import subprocess
import sys
import tempfile
import time

root = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(root / "deploy/editor-analysis"))
import java_interactive as protocol  # noqa: E402

EXAMPLES = {
    "completion": ('class Probe { int f() { return "test".len@; } }', "length"),
    "detail": ('class Probe { int f() { return "test".length@(); } }', "length"),
    "signature": ('class Probe { String f() { return "test".substring(@); } }', "substring"),
}
# Signature position differs from completion: existing Python dispatcher
# translates the call position to the actual identifier, not its opening paren.
EXAMPLES["signature"] = ('class Probe { String f() { return "test".substring@(); } }', "substring")


def sizes(pid):
    class Counters(ctypes.Structure):
        _fields_ = [("size", wintypes.DWORD), ("page_faults", wintypes.DWORD)] + [
            (name, ctypes.c_size_t) for name in (
                "peak_rss", "rss", "peak_paged", "paged", "peak_nonpaged", "nonpaged",
                "pagefile", "peak_pagefile", "private_usage",
            )
        ]
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = (wintypes.DWORD, wintypes.BOOL, wintypes.DWORD)
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    library = ctypes.WinDLL("psapi", use_last_error=True)
    hook = library.GetProcessMemoryInfo
    hook.argtypes = (wintypes.HANDLE, ctypes.POINTER(Counters), wintypes.DWORD)
    hook.restype = wintypes.BOOL
    handle = kernel.OpenProcess(0x1000 | 0x10, False, pid)
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        out = Counters()
        out.size = ctypes.sizeof(out)
        if not hook(handle, ctypes.byref(out), out.size):
            raise ctypes.WinError(ctypes.get_last_error())
        return {k + "_mib": round(getattr(out, k) / 1024**2, 2)
                for k in ("rss", "peak_rss", "private_usage")}
    finally:
        kernel.CloseHandle(handle)


def read_fixture(mode):
    source, expected = EXAMPLES[mode]
    before, after = source.split("@")
    return before + after, len(before), expected


def cold(java, classes, cwd, cursor, mode, text, siblings=()):
    result = subprocess.run([
        java, "--add-modules", "ALL-SYSTEM", "-Xmx256m",
        "-XX:MaxMetaspaceSize=160m", "-XX:ReservedCodeCacheSize=48m",
        "-cp", classes, "JdkHints", str(cursor), mode, "Probe.java", *siblings,
    ], cwd=cwd, input=text.encode(), stdout=subprocess.PIPE, stderr=subprocess.PIPE,
        timeout=14, check=True)
    # Standard stdout line endings differ on Windows; compare TSV meanings.
    return result.stdout.replace(b"\r\n", b"\n")


def summarize(samples):
    return {"n": len(samples), "median_ms": round(statistics.median(samples), 3),
            "p95_ms": round(sorted(samples)[math.ceil(len(samples) * .95) - 1], 3)}


async def lifecycle_controls(java, classes, cwd):
    class Recorder(protocol.JavaInteractive):
        def __init__(self, *args):
            super().__init__(*args)
            self.pids = []
        async def _reap(self, process):
            await super()._reap(process)
            assert process.returncode is not None
            self.pids.append(process.pid)

    host = Recorder(java, classes, (), cwd)
    actual = host.command
    text, cursor, expected = read_fixture("completion")
    try:
        baseline = await host.hints(cursor, "completion", "Probe.java", (), text)
        original_pid = host.process.pid
        host.process.kill()
        await host.process.wait()
        assert await host.hints(cursor, "completion", "Probe.java", (), text) == baseline
        assert original_pid in host.pids

        # A deliberately silent, disposable process exercises the client's
        # deadline. This never invokes the compiler on artificial hostile input.
        await host.close()
        stub = Recorder(java, classes, (), cwd)
        try:
            stub.command = (sys.executable, "-c", "import time; time.sleep(10)")
            previous = protocol._TIMEOUT
            protocol._TIMEOUT = 0.4
            try:
                try:
                    await stub.hints(cursor, "completion", "Probe.java", (), text)
                except TimeoutError:
                    pass
                else:
                    raise AssertionError("silent host returned success")
            finally:
                protocol._TIMEOUT = previous
            stub.command = actual
            assert expected.encode() in await stub.hints(cursor, "completion", "Probe.java", (), text)
            assert stub.pids, "failed host was not killed/reaped before restart"

            crashed_pid = stub.process.pid
            stub._retire(stub.process)
            await stub._drain()
            stub.command = (sys.executable, "-c", "import time; time.sleep(10)")
            request = asyncio.create_task(stub.hints(cursor, "completion", "Probe.java", (), text))
            await asyncio.sleep(0.5)
            assert stub.process is not None
            canceled_pid = stub.process.pid
            request.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await request
            stub.command = actual
            assert expected.encode() in await stub.hints(cursor, "completion", "Probe.java", (), text)
            assert canceled_pid in stub.pids and crashed_pid in stub.pids
        finally:
            await stub.close()
    finally:
        await host.close()


async def run(java, classes):
    samples = {mode: {"cold": [], "resident": [], "first": []} for mode in EXAMPLES}
    roles = []
    for role in ("student", "teacher", "admin"):
        # Labels identify synthetic independent leases, not application
        # authentication roles. Same filenames across leases verify no reuse.
        with tempfile.TemporaryDirectory() as local:
            cwd = Path(local)
            host = protocol.JavaInteractive(java, classes, (), cwd)
            host.command = (host.command[0], "-Xlog:gc:file=gc-fixture.log", *host.command[1:])
            try:
                # Alternate ordering against identical per-request inputs.
                for index in range(7):
                    for mode in EXAMPLES:
                        text, cursor, expected = read_fixture(mode)
                        text += "\n" * (1 + index % 2)
                        def once():
                            start = time.perf_counter()
                            data = cold(java, classes, cwd, cursor, mode, text)
                            return data, (time.perf_counter()-start)*1000
                        async def resident():
                            start = time.perf_counter()
                            data = await host.hints(cursor, mode, "Probe.java", (), text)
                            return data, (time.perf_counter()-start)*1000
                        if index % 2:
                            got, warm_ms = await resident()
                            old, old_ms = await asyncio.to_thread(once)
                        else:
                            old, old_ms = await asyncio.to_thread(once)
                            got, warm_ms = await resident()
                        assert got == old and expected.encode() in got, (role, mode)
                        samples[mode]["cold"].append(old_ms)
                        samples[mode]["first" if index == 0 and mode == "completion" else "resident"].append(warm_ms)
                sibling = cwd / "Support.java"
                name = role + "OnlyMember"
                sibling.write_text(f"class Support {{ static int {name}; }}", encoding="utf8")
                code = "class Probe { int f() { return Support.; } }"
                cursor = code.index("Support.") + len("Support.")
                output = await host.hints(cursor, "completion", "Probe.java", ("Support.java",), code)
                assert name.encode() in output and all(
                    (other + "OnlyMember").encode() not in output
                    for other in ("student","teacher","admin") if other != role
                )
                sibling.write_text("class Support { static int replacementMember; }", encoding="utf8")
                output = await host.hints(cursor, "completion", "Probe.java", ("Support.java",), code)
                assert b"replacementMember" in output and name.encode() not in output
                roles.append({"role_fixture": role, **sizes(host.process.pid),
                              "gc_pause_events": len(re.findall(r"\bPause\b", (cwd/"gc-fixture.log").read_text()))})
            finally:
                await host.close()
    with tempfile.TemporaryDirectory() as local:
        await lifecycle_controls(java, classes, Path(local))
    return {"scope": "native trusted JDK process only, distinct synthetic leases, no browser/gateway",
            "times": {m:{a:summarize(v) for a,v in x.items() if v} for m,x in samples.items()},
            "resident_memory": roles}


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--java", required=True)
    parser.add_argument("--classes", required=True)
    p = parser.parse_args()
    print(json.dumps(asyncio.run(run(p.java,p.classes)), indent=2))
