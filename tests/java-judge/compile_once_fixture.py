"""Synthetic compile/transfer stdio A/B. No VM/isolation measurements implied."""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import os
import shutil
import statistics
import subprocess
import tempfile
import time
from pathlib import Path, PurePosixPath

SOURCES = {
    "java": ("Main.java", """import java.nio.file.*; import java.util.*;
public final class Main {
 public static void main(String[] ignored) throws Exception {
  Path marker=Path.of("fresh-marker");
  if(Files.exists(marker)) throw new IllegalStateException("workspace reused");
  Files.writeString(marker,"fixture");
  try(Scanner scanner=new Scanner(System.in)) { System.out.println(2*scanner.nextInt()); }
 }
}
"""),
    "kotlin": ("Main.kt", """import java.nio.file.Files
import java.nio.file.Path
fun main() {
    val marker = Path.of("fresh-marker")
    check(!Files.exists(marker))
    Files.writeString(marker, "fixture")
    println(readln().toInt() * 2)
}
"""),
}
MAX_FILES = 64
MAX_BYTES = 512 * 1024

def elapsed(start):
    return (time.perf_counter() - start) * 1000

def process(argv, directory, stdin=b"", home=None):
    env = dict(os.environ)
    for key in ("JAVA_TOOL_OPTIONS", "JDK_JAVA_OPTIONS", "_JAVA_OPTIONS", "CLASSPATH"):
        env.pop(key, None)
    if home is not None:
        env.update(HOME=str(home), USERPROFILE=str(home), TMPDIR=str(home), TEMP=str(home), TMP=str(home))
    return subprocess.run(argv, cwd=directory, env=env, input=stdin, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, check=True, timeout=40)

def token(text):
    return hashlib.sha256(text).hexdigest()

def compile_source(java, libs, target, language, directory):
    name, source = SOURCES[language]
    source_file = directory / name
    source_file.write_text(source, encoding="utf-8", newline="\n")
    classes = directory / "compiled"
    classes.mkdir()
    command = ([java, "-m", "jdk.compiler/com.sun.tools.javac.Main", "--release", target]
               if language == "java" else
               [java, "-cp", str(libs / "*"), "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler",
                "-kotlin-home", str(libs.parent), "-no-reflect", "-jvm-target", target])
    start = time.perf_counter()
    r = process(command + ["-d", str(classes), str(source_file)], directory)
    assert not r.stdout, "fixture compiler emitted unexpected stdout"
    return classes, elapsed(start)

def capture(directory, identity):
    checked, total = [], 0
    for f in sorted(directory.rglob("*")):
        if f.is_symlink():
            raise ValueError("unexpected file link")
        if not f.is_file():
            continue
        name = f.relative_to(directory).as_posix()
        kind = PurePosixPath(name)
        if kind.suffix != ".class" and not (kind.parts[0] == "META-INF" and kind.suffix == ".kotlin_module"):
            raise ValueError("non compiler artifact")
        contents = f.read_bytes()
        total += len(contents)
        if total > MAX_BYTES or len(checked) >= MAX_FILES:
            raise ValueError("artifact envelope too large")
        checked.append((name, token(contents), contents))
    if not checked:
        raise ValueError("empty artifact")
    return identity, checked

def install(artifact, expected, directory):
    identity, files = artifact
    if identity != expected or not 1 <= len(files) <= MAX_FILES:
        raise ValueError("source or runtime identity mismatch")
    total, paths = 0, set()
    for name, digest, contents in files:
        p = PurePosixPath(name)
        if not p.parts or p.is_absolute() or ".." in p.parts or "\\" in name or name in paths:
            raise ValueError("invalid artifact name")
        paths.add(name)
        if p.suffix != ".class" and not (p.parts[0] == "META-INF" and p.suffix == ".kotlin_module"):
            raise ValueError("unexpected artifact type")
        total += len(contents)
        if total > MAX_BYTES or token(contents) != digest:
            raise ValueError("artifact size or bytes mismatch")
        if p.suffix == ".class" and contents[:4] != b"\xca\xfe\xba\xbe":
            raise ValueError("not a class file")
    directory.mkdir()
    for name, _, contents in files:
        target = directory.joinpath(*PurePosixPath(name).parts)
        target.parent.mkdir(parents=True, exist_ok=True)
        with target.open("xb") as f:
            f.write(contents)
        target.chmod(0o444)

def sample(root, java, libs, target, language, cases, optimizer, runtime):
    root.mkdir()
    t = time.perf_counter()
    stats = dict(compile_ms=0., package_ms=0., stage_ms=0., run_ms=0., cleanup_ms=0.)
    identity = (language, target, runtime, token(SOURCES[language][1].encode()))
    if optimizer:
        compile_dir = root / "compiler-only"
        compile_dir.mkdir()
        classes, took = compile_source(java, libs, target, language, compile_dir)
        stats["compile_ms"] += took
        tick = time.perf_counter()
        artifact = capture(classes, identity)
        stats["package_ms"] = elapsed(tick)
        try:
            install(artifact, (*identity[:3], "other-source"), root / "must-not-exist")
        except ValueError:
            assert not (root / "must-not-exist").exists()
        else:
            raise AssertionError("mismatched source identity accepted")
        shutil.rmtree(compile_dir)
    for index, case in enumerate(cases):
        work = root / f"case-{index}"
        work.mkdir()
        home = work / "home"
        home.mkdir()
        if optimizer:
            classes = work / "readonly-classes"
            tick = time.perf_counter()
            install(artifact, identity, classes)
            stats["stage_ms"] += elapsed(tick)
            assert not any(w.is_file() and w.with_suffix(".java").exists() for w in classes.rglob("*"))
        else:
            classes, took = compile_source(java, libs, target, language, work)
            stats["compile_ms"] += took
        cp = str(classes)
        if language == "kotlin":
            cp += os.pathsep + str(libs / "kotlin-stdlib.jar")
        tick = time.perf_counter()
        out = process([java, "-cp", cp, "Main" if language == "java" else "MainKt"], work,
                      (str(case) + "\n").encode(), home)
        stats["run_ms"] += elapsed(tick)
        assert out.stdout.replace(b"\r\n", b"\n") == (str(2 * case) + "\n").encode()
        assert not out.stderr and (work / "fresh-marker").read_text() == "fixture"
        tick=time.perf_counter()
        if os.name == "nt":
            for f in work.rglob("*.class"):
                f.chmod(0o600)
            for f in work.rglob("*.kotlin_module"):
                f.chmod(0o600)
        shutil.rmtree(work)
        stats["cleanup_ms"] += elapsed(tick)
    stats["total_ms"] = elapsed(t)
    return stats

def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--java",default=shutil.which("java"))
    parser.add_argument("--target",default="25",choices=["21","25"])
    parser.add_argument("--expected-jdk",required=True)
    parser.add_argument("--kotlin-lib",type=Path)
    parser.add_argument("--expected-kotlin",default="2.5.0")
    parser.add_argument("--samples",type=int,default=4)
    parser.add_argument("--artifact",type=Path)
    opt=parser.parse_args()
    assert opt.java and 2<=opt.samples<=8
    java=str(Path(opt.java).resolve())
    cases=(3,-18,0,250)
    with tempfile.TemporaryDirectory(prefix="sc-synthetic-compile-once-") as name:
        root=Path(name)
        jvm=process([java,"-version"],root).stderr.decode()
        assert opt.expected_jdk in jvm, jvm
        versions={"java":jvm.splitlines()[0]}
        if opt.kotlin_lib:
            compiler=process([java,"-cp",str(opt.kotlin_lib/"*"),
                              "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-version"],root)
            version=(compiler.stdout+compiler.stderr).decode()
            assert "kotlinc-jvm "+opt.expected_kotlin in version, version
            versions["kotlin"]=opt.expected_kotlin+" @ "+versions["java"]
        results={}
        for language,runtime in versions.items():
            groups={False:[],True:[]}
            for i in range(opt.samples):
                for optimized in ([False,True] if i%2==0 else [True,False]):
                    groups[optimized].append(sample(root / f"{language}-{i}-{optimized}",java,opt.kotlin_lib,
                                                    opt.target,language,cases,optimized,runtime))
            results[language]={}
            for mode,samples in groups.items():
                results[language]["compile_once" if mode else "repeated_compile"]={
                    "median_ms":{k:round(statistics.median(x[k] for x in samples),2) for k in samples[0]},
                    "p95_total_ms":round(sorted(x["total_ms"] for x in samples)[math.ceil(.95*len(samples))-1],2),
                    "samples":len(samples),
                }
        out={"versions":versions,"target":opt.target,"fixture_cases":len(cases),"results":results,
             "excluded":"VM/pool/SSH/Windows sandbox/media/database/SSE",
             "test_scope":"synthetic inputs; fresh isolated temporary directory and process per case; no production"}
        encoded=json.dumps(out,ensure_ascii=False,indent=2)
        print(encoded)
        if opt.artifact:
            opt.artifact.write_text(encoded+"\n",encoding="utf-8")

if __name__=="__main__":
    main()
