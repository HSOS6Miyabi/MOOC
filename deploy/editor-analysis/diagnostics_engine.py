"""Bounded, per-worker static diagnostics over one immutable editor snapshot."""
import asyncio
import bisect
from collections import OrderedDict
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import tempfile
import time

from python_literal_checks import supplement_python_literals

_MAX_OUTPUT = 384 * 1024
_MAX_ITEMS = 120
_MAX_MESSAGE = 600
_BUSY = asyncio.Lock()


def utf16(value):
    return len(value.encode("utf-16-le")) // 2


def message(text, root):
    if not isinstance(text, str):
        return ""
    for path in (str(root), root.as_posix(), root.as_uri()):
        text = text.replace(path, "<workspace>")
    return " ".join(text.split())[:_MAX_MESSAGE]


def lines(text):
    parts = re.split(r"(\r\n|\r|\n)", text)
    starts, lengths = [], []
    offset = 0
    for idx in range(0, len(parts), 2):
        starts.append(offset)
        n = utf16(parts[idx])
        lengths.append(n)
        offset += n + (len(parts[idx + 1]) if idx + 1 < len(parts) else 0)
    return starts, lengths, offset


def point(starts, lengths, offset):
    line = bisect.bisect_right(starts, offset) - 1
    return {"line": line, "character": min(offset - starts[line], lengths[line])}


def record(start, end, severity, msg, source):
    return {"range": {"start": start, "end": end}, "severity": severity,
            "message": msg, "source": source}


def tsv_rows(raw, text, root, source):
    starts, lengths, size = lines(text)
    output = []
    for row in raw.decode("utf-8").splitlines():
        severity, start, end, notice = row.split("\t", 3)
        severity, start, end = int(severity), int(start), int(end)
        notice = message(notice, root)
        if severity in (1, 2, 3, 4) and 0 <= start <= end <= size and notice:
            output.append(record(point(starts, lengths, start),
                                 point(starts, lengths, end), severity, notice, source))
            if len(output) == _MAX_ITEMS:
                break
    return output


async def python_diagnostics(analyzer, ident, text, root):
    from pyright_protocol import AnalyzerError
    try:
        data = await analyzer.req("textDocument/diagnostic", {"textDocument": ident}, timeout=16)
    except (AnalyzerError, OSError, TimeoutError):
        return None
    if not isinstance(data, dict) or data.get("kind") != "full":
        return None
    # Pinned Pyright returns no resultId when a live document could not be found.
    result_id, diagnostics = data.get("resultId"), data.get("items")
    if not isinstance(result_id, str) or not result_id or not isinstance(diagnostics, list):
        return None
    _, lengths, _ = lines(text)
    def valid(p):
        return (isinstance(p, dict) and type(p.get("line")) is int
                and type(p.get("character")) is int and 0 <= p["line"] < len(lengths)
                and 0 <= p["character"] <= lengths[p["line"]])
    result = []
    for row in diagnostics:
        if not isinstance(row, dict) or not isinstance(row.get("range"), dict):
            continue
        start, end = row["range"].get("start"), row["range"].get("end")
        if not (valid(start) and valid(end)):
            continue
        if (start["line"], start["character"]) > (end["line"], end["character"]):
            continue
        severity = row.get("severity")
        notice = message(row.get("message"), root)
        if type(severity) is int and 1 <= severity <= 4 and notice:
            result.append(record({"line": start["line"], "character": start["character"]},
                                 {"line": end["line"], "character": end["character"]},
                                 severity, notice, "Pyright"))
        if len(result) == _MAX_ITEMS:
            break
    if len(result) < _MAX_ITEMS:
        return await asyncio.to_thread(supplement_python_literals, text, result)
    return result


async def invoke(args, *, cwd, data=None, env=None):
    # The caller only selects a shipped analysis executable. Drain a finite buffer
    # and kill the child on cancellation, excess output or deadline.
    spawn = asyncio.create_task(asyncio.create_subprocess_exec(
        *args, cwd=cwd, env=env,
        stdin=asyncio.subprocess.PIPE if data is not None else asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL))
    proc = None
    async def read():
        if data is not None:
            proc.stdin.write(data)
            await proc.stdin.drain()
            proc.stdin.close()
        chunks = []
        size = 0
        while chunk := await proc.stdout.read(16384):
            size += len(chunk)
            if size > _MAX_OUTPUT:
                raise ValueError("diagnostic output limit")
            chunks.append(chunk)
        return await proc.wait(), b"".join(chunks)
    try:
        try:
            proc = await asyncio.shield(spawn)
        except asyncio.CancelledError:
            # Obtain the child handle even if cancellation arrived during spawn.
            proc = await spawn
            raise
        return await asyncio.wait_for(read(), timeout=12)
    finally:
        if proc is not None and proc.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                proc.kill()
            async def reap():
                # Drain only the killed child's pipe. Otherwise a saturated
                # stream may keep its transport from observing EOF.
                while await proc.stdout.read(16384):
                    pass
                await proc.wait()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(reap(), timeout=2)


async def snapshot_diagnostics(language, target, name, text, files):
    if os.getenv("LSP_STATIC_DIAGNOSTICS", "0") != "1" or _BUSY.locked():
        return None
    if language not in ("java", "kotlin") or target not in (21, 25):
        return None
    async with _BUSY:
        try:
            with tempfile.TemporaryDirectory(prefix="sc-static-diagnostics-") as temp:
                root = Path(temp).resolve()
                for n, contents in files.items():
                    p = root / n
                    p.parent.mkdir(parents=True, exist_ok=True)
                    # Kotlin PSI normalizes the editor's line breaks; preserve line coordinates.
                    if language == "kotlin":
                        contents = contents.replace("\r\n", "\n").replace("\r", "\n")
                    p.write_text(contents, encoding="utf-8", newline="\n")
                if language == "java":
                    rc, stdout = await invoke([
                        os.environ[f"JDK{target}_JAVA"], "--add-modules", "ALL-SYSTEM", "-Xmx256m",
                        "-cp", os.environ["JDK_HINTS_CLASSES"], "JdkHints", "0", "diagnostics", name,
                        *sorted(files.keys() - {name})], cwd=root, data=text.encode("utf-8"))
                    return tsv_rows(stdout, text, root, "javac") if rc == 0 else None
                if language == "kotlin":
                    rc, stdout = await invoke([
                        os.environ["ANALYSIS_JAVA"], "-Xmx512m", "-XX:MaxMetaspaceSize=192m",
                        "-XX:ReservedCodeCacheSize=48m", "-cp", os.environ["KOTLIN_ANALYSIS_CP"],
                        "KotlinSemanticTokensKt", str(root), name, os.environ[f"JDK{target}_HOME"],
                        os.environ["KOTLIN_STDLIB"], "--diagnostics"], cwd=root)
                    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
                    return tsv_rows(stdout, normalized, root, "Kotlin") if rc == 0 else None
        except (OSError, TimeoutError, ValueError, KeyError, TypeError):
            # Unsupported/missing runtime, limit exceeded or invalid response
            # is not a successful "no diagnostics" result.
            return None


class StaticDiagnosticSlot:
    """Low-priority admission and one exact snapshot result per open document."""

    def __init__(self):
        self.task = None
        self.cached = OrderedDict()
        self.started = -1.0

    @property
    def busy(self):
        return self.task is not None and not self.task.done()

    def submit(self, lease, language, target, name, text, files, resident=None):
        # Called under the existing Slot.lock. Do not queue work for old edits.
        digest = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(",", ":")).encode()).digest()
        key = (lease, language, target, name)
        now = time.monotonic()
        prior = self.cached.get(key)
        if prior is not None and prior[0] == digest:
            self.cached.move_to_end(key)
            _, value, retry = prior
            if value is not None or retry > now:
                return value
        if self.busy or (resident is None and now - self.started < .55):
            return None
        self.started = now
        async def run():
            if resident is not None:
                value = await resident()
            else:
                value = await snapshot_diagnostics(language, target, name, text, files)
            self.cached[key] = (digest, value, time.monotonic() + 2)
            self.cached.move_to_end(key)
            if len(self.cached) > 20:
                self.cached.popitem(last=False)
            return value
        self.task = asyncio.create_task(run())
        return self.task

    async def preempt(self, *, clear=False):
        task = self.task
        if task is not None and not task.done():
            if not task.cancelling():
                task.cancel()
            try:
                await asyncio.shield(task)
            except asyncio.CancelledError:
                if asyncio.current_task().cancelling():
                    raise
        if self.task is task:
            self.task = None
        if clear:
            self.cached.clear()
            self.started = -1.0


diagnostics_slot = StaticDiagnosticSlot()
