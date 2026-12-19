"""Trusted image-only probes and read-only runtime hints; no user files or shared heaps."""
import asyncio
import contextlib
import glob
import os
from pathlib import Path
import tempfile
import time

from pyright_protocol import Analyzer

MAX_ARCHIVE_BYTES = 96 * 1024 * 1024

def cache_root():
    return Path(os.getenv("SC_PREWARM_DIR", "/opt/editor-prewarm"))

def kotlin_classpath():
    # The same sorted jar list must be seen when dumping and consuming AppCDS.
    paths = []
    for entry in os.environ["KOTLIN_ANALYSIS_CP"].split(os.pathsep):
        paths.extend(sorted(glob.glob(entry[:-1] + "*.jar")) if entry.endswith("*") else [entry])
    return os.pathsep.join(paths)

def archive_options(lane):
    archive = cache_root() / (lane + ".jsa")
    if os.getenv("SC_DISABLE_APP_CDS") == "1" or not archive.is_file():
        return []
    return ["-Xshare:auto", "-XX:SharedArchiveFile=" + str(archive)]

async def _command(argv, root, stdin, *, timeout=22):
    task = asyncio.create_task(asyncio.create_subprocess_exec(
        *argv, cwd=root, stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    ))
    process = None
    try:
        process = await asyncio.shield(task)
        output, error = await asyncio.wait_for(process.communicate(stdin), timeout=timeout)
        return process.returncode, output, error
    finally:
        if process is None:
            with contextlib.suppress(Exception):
                process = await task
        if process and process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
            await process.wait()

def _small_archive(path):
    return path.is_file() and 0 < path.stat().st_size <= MAX_ARCHIVE_BYTES

async def _java_archive(lane, argv, root, stdin, accepts):
    """Build optional read-only CDS metadata; require a genuine analyzer answer either way."""
    path = cache_root() / (lane + ".jsa")
    def opts(flags):
        return argv[:1] + flags + argv[1:]
    started = time.monotonic()
    try:
        # The offline K2 archive dump can outlast a normal analysis request.
        built = await _command(opts(["-Xshare:auto", "-XX:ArchiveClassesAtExit=" + str(path)]), root, stdin,
                               timeout=60 if lane == "kotlin" else 22)
        if built[0] == 0 and accepts(built[1]) and _small_archive(path):
            # An absent/invalid archive cannot masquerade as a cached runtime.
            checked = await _command(opts(["-Xshare:on", "-XX:SharedArchiveFile=" + str(path)]), root, stdin)
            if checked[0] == 0 and accepts(checked[1]):
                print(f"prewarm {lane}: reusable AppCDS verified ({path.stat().st_size} bytes)")
                return
    except (OSError, TimeoutError):
        pass
    path.unlink(missing_ok=True)
    code, output, error = await _command(argv, root, stdin)
    if code != 0 or not accepts(output):
        raise RuntimeError(f"trusted {lane} probe failed: {error.decode(errors='replace')[-400:]}")
    print(f"prewarm {lane}: application CDS unavailable; baseline probe passed ({time.monotonic()-started:.2f}s)")

async def _java_build(root, jdk):
    sample = 'class Probe { int size() { String value="fixture"; return value.length(); } }'
    cursor = sample.index("length") + len("length")
    argv = [os.environ[f"JDK{jdk}_JAVA"], "--add-modules", "ALL-SYSTEM", "-Xmx256m",
            "-cp", os.environ["JDK_HINTS_CLASSES"], "JdkHints", str(cursor), "detail", "Probe.java"]
    def has_document(out):
        return any(len(row.split(b"\t")) >= 4 and row.split(b"\t")[3].strip()
                   for row in out.splitlines() if row.startswith(b"length\tmethod\t"))
    await _java_archive(f"java{jdk}", argv, root, sample.encode(), has_document)

async def _kotlin_build(root):
    sample = 'fun probe(): Int { val value = "fixture"; return value.__ScName }\n'
    path = root / "Probe.kt"
    path.write_text(sample, encoding="utf-8")
    start = sample.index("__ScName")
    def args(target):
        return [os.environ["ANALYSIS_JAVA"], "-Xmx768m", "-cp", kotlin_classpath(), "KotlinHintsKt",
                str(root), path.name, str(start), "length", os.environ[f"JDK{target}_HOME"],
                os.environ["KOTLIN_STDLIB"]]
    def has_member(out):
        return any(row.startswith(b"length\t") for row in out.splitlines())
    # Both assignments use the same pinned analysis JVM and immutable Kotlin jars.
    await _java_archive("kotlin", args(25), root, None, has_member)
    argv = args(21)
    flags = archive_options("kotlin")
    code, output, error = await _command(argv[:1] + flags + argv[1:], root, None)
    if code != 0 or not has_member(output):
        raise RuntimeError(f"trusted Kotlin JDK21 probe failed: {error.decode(errors='replace')[-400:]}")
    print("prewarm Kotlin: verified JDK21 and JDK25 target lookup")

async def _python_build(root):
    paths = os.environ["LSP_PY_TYPES"].split(os.pathsep)
    (root / "pyrightconfig.json").write_text(
        '{"pythonVersion":"3.15","pythonPlatform":"Windows","useLibraryCodeForTypes":true}', encoding="utf-8"
    )
    cfg = {"python": {"analysis": {"extraPaths": paths, "autoSearchPaths": False, "autoImportCompletions": False,
                                   "useLibraryCodeForTypes": True}}}
    source = "values: list[int] = []\nvalues.ap\n"
    path = root / "probe.py"
    path.write_text(source, encoding="utf-8")
    uri = path.as_uri()
    async with asyncio.timeout(24):
        analyzer = await Analyzer.start(["node", os.environ["PYRIGHT_CLI"], "--stdio"], root, cfg)
        try:
            await analyzer.send({"method": "textDocument/didOpen",
                "params": {"textDocument": {"uri": uri, "languageId": "python", "version": 1, "text": source}}})
            result = await analyzer.req("textDocument/completion", {
                "textDocument": {"uri": uri}, "position": {"line": 1, "character": len("values.ap")}}, timeout=14)
            items = result if isinstance(result, list) else (result or {}).get("items", [])
            if not any(it.get("label") == "append" for it in items):
                raise RuntimeError("trusted Pyright list completion probe failed")
            # Graceful LSP exit lets Node 22 persist its trusted module compile cache.
            await analyzer.req("shutdown", None, timeout=4)
            await analyzer.send({"method": "exit"})
            await asyncio.wait_for(analyzer.proc.wait(), timeout=4)
        finally:
            await analyzer.close()
    where = Path(os.environ["NODE_COMPILE_CACHE"])
    if any(p.is_file() for p in where.rglob("*")):
        print("prewarm Python: verified completion with reusable Node compile cache")
    else:
        print("prewarm Python: verified completion; Node compile cache unavailable")

async def build():
    cache_root().mkdir(parents=True, exist_ok=True)
    os.environ.setdefault("NODE_COMPILE_CACHE", str(cache_root() / "node-cache"))
    Path(os.environ["NODE_COMPILE_CACHE"]).mkdir(parents=True, exist_ok=True)
    # No user lease, credentials, outbound fetch or concurrency during image construction.
    for jdk in (21, 25):
        with tempfile.TemporaryDirectory(prefix="image-java-") as directory:
            await _java_build(Path(directory).resolve(), jdk)
    with tempfile.TemporaryDirectory(prefix="image-kotlin-") as directory:
        await _kotlin_build(Path(directory).resolve())
    with tempfile.TemporaryDirectory(prefix="image-python-") as directory:
        await _python_build(Path(directory).resolve())

def read_ahead():
    """Best-effort OS readahead once; never create a JVM/Node process or delay worker readiness."""
    root = cache_root()
    if not hasattr(os, "posix_fadvise"):
        return
    files = [root / n for n in ("java21.jsa", "java25.jsa", "kotlin.jsa")]
    with contextlib.suppress(OSError):
        files.extend(sorted((root / "node-cache").glob("*/*"))[:12])
    # Read-ahead quota, not a promise to keep pages resident.
    for path in files:
        with contextlib.suppress(OSError):
            if path.is_file():
                with path.open("rb") as stream:
                    os.posix_fadvise(stream.fileno(), 0, 512 * 1024, os.POSIX_FADV_WILLNEED)

if __name__ == "__main__":
    asyncio.run(build())
