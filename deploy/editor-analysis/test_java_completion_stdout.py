"""Java hints: real HotSpot logging must not become completion suggestions."""
import argparse
import asyncio
import os
from pathlib import Path
import subprocess
import tempfile
from unittest.mock import patch
from aiohttp import web
import worker

HERE = Path(__file__).resolve().parent
# Match the UTF-8 Linux worker pipe on Windows JDKs with a local code page.
UTF8_JVM = "-Dstdout.encoding=UTF-8 -Dstderr.encoding=UTF-8"
CDS_ROWS = [
    "[0.010s][error][cds] An error has occurred while processing the shared archive file.",
    "[0.010s][error][cds] Mismatched values for property jdk.module.addmods: ALL-SYSTEM",
    "[0.010s][error][cds] Disabling optimized module handling",
    "[1.213s][info   ][cds,heap ] debug archive\tstill not a helper row",
    "[0.000s][warning][aot,cds] a second real tag",
]


def exe(home, name):
    return str(home / "bin" / (name + (".exe" if os.name == "nt" else "")))


def codepoint_case(source, name):
    before, after = source.split("¦")
    return {"name": "Main.java", "text": before + after, "op": "completion",
            "offset": len(before.encode("utf-16-le")) // 2}, name


CASES = [
    codepoint_case('class Main { int f() { String s="fixture"; return s.len¦; } }', "length"),
    codepoint_case('class Main { int 長度計算(){return 0;} int f(){ return this.長度¦; } }', "長度計算"),
]


def check_field_parser():
    parse = worker.java_hint_fields
    for line in CDS_ROWS:
        assert parse(line) is None, line
    for name in ["String", "長度計算", "@Override", "$局部", "_名称"]:
        assert parse(name) == [name, "", "", "", ""]
    assert parse("長度計算\tmethod\tint 長度計算()\t文档\t") == [
        "長度計算", "method", "int 長度計算()", "文档", ""]
    assert parse("length\tmethod") == ["length", "method", "", "", ""]
    assert parse("") is None
    assert parse("one\ttwo\tthree\tfour\tfive\tsix") is None
    # Not a JVM record: preserve compatible short helper rows rather than
    # applying a broad bracket prefix rule or requiring exactly five columns.
    plain = "[indexed] fictional helper label"
    assert parse(plain) == [plain, "", "", "", ""]


def visible(rows):
    return [{k: v for k, v in item.items() if k != "token"} for item in rows]


async def check_worker(jdk_version, java, classes, cache, baseline):
    env = {
        f"JDK{jdk_version}_JAVA": java,
        "JDK_HINTS_CLASSES": str(classes),
        "SC_PREWARM_DIR": str(cache),
        "JAVA_TOOL_OPTIONS": UTF8_JVM,
    }
    with patch.dict(os.environ, env):
        slot = worker.Slot()
        await slot.start(f"synthetic-{jdk_version}", "java", jdk_version)
        try:
            for request, expect in CASES:
                with patch.dict(os.environ, {"JAVA_TOOL_OPTIONS": UTF8_JVM}):
                    quiet = await slot.analyze(request)
                assert any(item["label"] == expect and item["kind"] == 2 for item in quiet), quiet
                with patch.dict(os.environ, {"JAVA_TOOL_OPTIONS": UTF8_JVM + " -Xlog:cds=info:stdout"}):
                    logged = await slot.analyze(request)
                noisy = [item for item in logged if "][cds" in item["label"]]
                if baseline:
                    assert noisy, (jdk_version, "fixture did not make HotSpot emit real stdout records")
                    assert [x for x in visible(logged) if "][cds" not in x["label"]] == visible(quiet)
                else:
                    assert visible(logged) == visible(quiet), (jdk_version, logged)
                assert any(item["label"] == expect and item["kind"] == 2 for item in logged)
            if not baseline:
                with patch.dict(os.environ, {"JAVA_TOOL_OPTIONS": UTF8_JVM + " -XX:SmartCourseInvalidFixtureVMFlag=1"}):
                    try:
                        await slot.analyze(CASES[0][0])
                    except web.HTTPServiceUnavailable as failure:
                        assert failure.status == 503
                    else:
                        raise AssertionError("failed JVM must not look like an empty successful result")
            assert not list(Path(slot.root.name).rglob("*.class")), "student fixture produced bytecode"
        finally:
            await slot.reset()
    print(f"JDK{jdk_version} {'baseline real JVM log leaks verified' if baseline else 'real Slot.analyze clean/log parity; Unicode; nonzero JVM stays 503'}", flush=True)


def check(home, baseline):
    java, javac = (exe(home, bin) for bin in ("java", "javac"))
    with patch.dict(os.environ, {"JAVA_TOOL_OPTIONS": UTF8_JVM}):
        check_version = subprocess.run([java, "-XshowSettings:properties", "-version"], check=True,
                                     capture_output=True, text=True, timeout=20)
    version = int(next(row.split("=", 1)[1] for row in check_version.stderr.splitlines()
                       if "java.specification.version =" in row))
    assert version in (21, 25)
    with tempfile.TemporaryDirectory(prefix="sc-java-completion-tool-") as temp:
        root = Path(temp)
        classes = root / "classes"
        classes.mkdir()
        with patch.dict(os.environ, {"JAVA_TOOL_OPTIONS": UTF8_JVM}):
            subprocess.run([javac, "--release", "21", "-proc:none", "-encoding", "UTF-8",
                            "-d", str(classes), str(HERE / "JdkHints.java")], check=True, timeout=45)
        asyncio.run(check_worker(version, java, classes, root / "cache", baseline))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--baseline", action="store_true")
    parser.add_argument("jdks", type=Path, nargs="+")
    args = parser.parse_args()
    if not args.baseline:
        check_field_parser()
    for home in args.jdks:
        check(home, args.baseline)
