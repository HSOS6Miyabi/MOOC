import base64
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import threading

import time
import tempfile
import traceback

runtime_root=Path(r"C:\SmartCourseRuntime")
pyexe=runtime_root/"python/python.exe"
kthome=runtime_root/"kotlinc"
KT_LIB=str(kthome/"lib/kotlin-stdlib.jar")


def system(*args):
    subprocess.run(args, check=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                   stderr=subprocess.DEVNULL, timeout=15)


def read_published_result(result):
    import ctypes
    import msvcrt
    from ctypes import wintypes

    # The rename notification can precede the publisher closing its DELETE handle.
    # Share that handle while keeping concurrent writers out.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                       wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
    create.restype = wintypes.HANDLE
    generic_read, share_read_delete, open_existing = 0x80000000, 0x1 | 0x4, 3
    handle = create(str(result), generic_read, share_read_delete, None, open_existing, 0, None)
    if handle == ctypes.c_void_p(-1).value:
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        kernel.CloseHandle(wintypes.HANDLE(handle))
        raise
    with os.fdopen(fd, "r", encoding="utf8") as stream:
        return stream.read()


def wait_for_controller_result(result, launch, timeout=105.0):
    """Wait for an atomic publication without probing the filesystem on a timer."""
    import ctypes
    from ctypes import wintypes

    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    first = kernel.FindFirstChangeNotificationW
    first.argtypes = (wintypes.LPCWSTR, wintypes.BOOL, wintypes.DWORD)
    first.restype = wintypes.HANDLE
    renew = kernel.FindNextChangeNotification
    renew.argtypes = (wintypes.HANDLE,)
    renew.restype = wintypes.BOOL
    close = kernel.FindCloseChangeNotification
    close.argtypes = (wintypes.HANDLE,)
    close.restype = wintypes.BOOL
    wait = kernel.WaitForSingleObject
    wait.argtypes = (wintypes.HANDLE, wintypes.DWORD)
    wait.restype = wintypes.DWORD

    # Watch direct name changes only. The controller publishes an atomic rename
    # in this dedicated directory; unrelated activity is not completion.
    handle = first(str(result.parent.resolve()), False, 0x00000001)
    if handle in (None, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    try:
        if result.exists():
            raise RuntimeError("Unexpected existing controller result")
        launch()
        deadline = time.monotonic() + timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError("Controller timeout")
            if result.is_file():
                return read_published_result(result)
            state = wait(handle, max(1, int(remaining * 1000 + 0.999999)))
            if state == 0x00000102:  # WAIT_TIMEOUT
                raise TimeoutError("Controller timeout")
            if state != 0:  # WAIT_OBJECT_0
                raise ctypes.WinError(ctypes.get_last_error())
            # Rearm before checking the final name so a second rename cannot be
            # lost between reading result state and re-establishing the watch.
            if not renew(handle):
                raise ctypes.WinError(ctypes.get_last_error())
    finally:
        close(handle)


def bootstrap():
    global request, work, sandbox, groups, root
    request = json.load(sys.stdin.buffer)
    root = Path(tempfile.mkdtemp(prefix="ScJudge", dir="C:\\"))
    os.chdir(root)
    system("icacls", str(root), "/inheritance:r", "/grant:r",
           "*S-1-5-18:(OI)(CI)F", "*S-1-5-32-544:(OI)(CI)F")
    Path("sandbox.exe").write_bytes(base64.b64decode(request.pop("sandbox.exe")))
    Path("controller.py").write_bytes(base64.b64decode(request.pop("controller.py")))
    work = root / "work"
    sandbox = root / "sandbox.exe"
    groups = {"student": [], "tests": []}
    setup()
    request["groups"] = groups
    Path("request.json").write_text(json.dumps(request), encoding="utf8")
    for path in ("request.json", "controller.py", "sandbox.exe"):
        system("icacls", path, "/grant", "ScStudent:RX")
    Path("private").mkdir()
    system("icacls", "private", "/grant", "ScStudent:(OI)(CI)M")
    task = root.name
    for _ in range(50):
        probe = subprocess.run(["tasklist", "/fi", "IMAGENAME eq explorer.exe", "/nh"],capture_output=True)
        if b"explorer.exe" in probe.stdout.lower():
            break
        time.sleep(0.5)
    else:
        raise RuntimeError("No interactive Windows desktop")
    action = f'{sys.executable} -I {root}\\controller.py'
    system("schtasks", "/create", "/tn", task, "/sc", "ONCE", "/st", "00:00", "/it", "/ru", "ScStudent", "/tr", action)
    print(wait_for_controller_result(
        Path("private/result.json"),
        lambda: system("schtasks", "/run", "/tn", task),
    ))


def selected_jdk():
    target=request.get("jdk_target",21)
    if target not in (21,25) or (request["args"][0]=="junit" and target!=21): raise ValueError("Unsupported JVM target")
    return runtime_root/("jdk25" if target==25 else "jdk21")

def reserved_name(n):
    if hasattr(os.path,"isreserved"): return os.path.isreserved(n)
    from pathlib import PureWindowsPath
    return PureWindowsPath(n).is_reserved()

def install_public_data(work,data):
    # Fresh trusted boot root, before running any camper code. Work inherits read+traverse only
    # for both restricted AppContainer SIDs; no write/delete permission on these files or parent.
    names=set();total=0
    if not isinstance(data,list) or len(data)>8:raise ValueError("Invalid data manifest")
    for item in data:
        n=item["name"];digest=item["sha256"];encoded=item["base64"]
        if not isinstance(n,str) or len(n.encode("utf8"))>140 or n!=n.strip() or n.startswith(".") or not re.fullmatch(r"[\w .-]+\.(?:txt|png|jpg|jpeg|gif|webp|bmp)",n,re.IGNORECASE) or reserved_name(n) or n.casefold() in names or n.casefold()=="capture.png":raise ValueError("Invalid data filename")
        if not isinstance(encoded,str) or len(encoded)>2796204:raise ValueError("Data size")
        raw=base64.b64decode(encoded,validate=True);total+=len(raw)
        if len(raw)>2097152 or total>4194304 or hashlib.sha256(raw).hexdigest()!=digest:raise ValueError("Invalid data bytes")
        with (work/n).open("xb") as out:out.write(raw)
        names.add(n.casefold())
    return [f["name"] for f in data]

def setup():
    sid = "*" + subprocess.check_output([sandbox, "sid"], text=True).strip()
    compiler = "*" + subprocess.check_output([sandbox, "compiler-sid"], text=True).strip()
    system("icacls", "C:\\", "/grant", sid+":(RX)", compiler+":(RX)")
    system("icacls", str(root), "/grant", "ScStudent:RX", sid+":RX", compiler+":RX")
    work.mkdir()
    system("icacls", str(work), "/grant", "ScStudent:(OI)(CI)RX", sid+":(OI)(CI)RX", compiler+":(OI)(CI)RX")
    if request["language"] in ("kotlin","python") or request.get("jdk_target")==25:
        system("icacls", str(runtime_root), "/grant", sid+":(OI)(CI)RX",compiler+":(OI)(CI)RX")
    elif request.get("jvm_mixed") is True:
        system("icacls", str(runtime_root), "/grant", sid+":RX", compiler+":RX")
        system("icacls", str(kthome), "/grant", sid+":(OI)(CI)RX", compiler+":(OI)(CI)RX")
    for exe in (selected_jdk()/"bin/java.exe",selected_jdk()/"bin/javac.exe",pyexe):
        system("netsh", "advfirewall", "firewall", "add", "rule", "name=SmartCourse-"+exe.stem,
               "dir=out", "action=block", "profile=any", "program="+str(exe))
    for part in ("temp", "classes/student", "classes/tests"):
        path = work / part
        path.mkdir(parents=True)
        system("icacls", str(path), "/grant", "ScStudent:(OI)(CI)M", compiler+":(OI)(CI)M",
               *([sid+":(OI)(CI)M"] if part == "temp" else []),
               "/setintegritylevel", "(OI)(CI)L")
    for name in ("junit.jar", "runner.jar"):
        (work/name).write_bytes(base64.b64decode(request.pop(name)))
    manifest=request.pop("runtime_files",[])
    request["public_data_names"]=install_public_data(work,manifest)
    request["public_data_receipt"]=[{"name":x["name"],"sha256":x["sha256"]} for x in manifest]
    language = request["language"]
    mixed = request.get("jvm_mixed", False)
    if type(mixed) is not bool or (mixed and language not in ("java", "kotlin")):
        raise ValueError("Unsupported source workspace")
    extensions = (".java", ".kt") if mixed else ({"java":".java","kotlin":".kt","python":".py"}[language],)
    for item in request["files"]:
        parts = item["name"].split("/")
        if (len(parts) < 2 or parts[0] not in groups or not parts[-1].endswith(extensions)
                or any(not re.fullmatch(r"[\w.$-]+", s) or s.endswith(".") or reserved_name(s) for s in parts)):
            raise ValueError("Invalid source path")
        source = Path(*parts)
        (work/source).parent.mkdir(exist_ok=True, parents=True)
        with (work/source).open("x", encoding="utf-8") as out:
            out.write(item["content"])
        groups[parts[0]].append(str(source))


def execute(cmd, data, timeout, compiler=False, compile_cpu=30000):
    compile_stage = compiler or cmd[0] == "javac"
    cpu = compile_cpu if compile_stage else min(30000, max(1, int(request.get("run_cpu_time", timeout*1000))))
    memory = 1024**3 if compile_stage else min(2*1024**3, max(1, int(request["run_memory_limit"])))
    cmd[0] = str(pyexe if cmd[0]=="python" else selected_jdk() / "bin" / (cmd[0]+".exe"))
    wrapped = [sandbox, cmd[0], str(cpu), str(memory), subprocess.list2cmdline(cmd)] + (["compile"] if compiler else [])
    proc = subprocess.Popen(wrapped, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    buffers = [bytearray(), bytearray()]

    def drain(pipe, target):
        while block := pipe.read1(8192):
            target.extend(block[:65536-len(target)])

    def feed():
        try:
            proc.stdin.write(data.encode())
            proc.stdin.close()
        except OSError:
            pass

    readers = [threading.Thread(target=drain, args=(pipe, buf), daemon=True)
               for pipe, buf in zip((proc.stdout, proc.stderr), buffers)]
    for thread in readers:
        thread.start()
    threading.Thread(target=feed, daemon=True).start()
    signal = None
    try:
        proc.wait(timeout=timeout)
    except subprocess.TimeoutExpired:
        signal = "SIGKILL"
        proc.kill()
        proc.wait()
    for thread in readers:
        thread.join(0.3)
    if proc.returncode == 240 and buffers[1].startswith(b"Sandbox:"):
        raise RuntimeError(buffers[1].decode()[:150])
    if proc.returncode in (0xC0000044, 0xC0000017, 0xC0000007, 0xC000012D, 0xC000013A):
        signal = "SIGKILL"
    return dict(code=proc.returncode, signal=signal, stdout=buffers[0].decode("utf8", "replace"),
                stderr=buffers[1].decode("utf8", "replace"))


def compile_mixed_group(sources, target, cp):
    java_files = [s for s in sources if s.endswith(".java")]
    kotlin_files = [s for s in sources if s.endswith(".kt")]
    if len(java_files) + len(kotlin_files) != len(sources):
        raise ValueError("Unsupported mixed source")
    steps = []
    if kotlin_files:
        # K2 sees Java source declarations for resolution but emits Kotlin classes only.
        steps.append((["java", "-Xmx384m", "-Dfile.encoding=UTF-8",
                       "-Djava.io.tmpdir="+str(work/"temp"), "-cp", str(kthome/"lib/*"),
                       "org.jetbrains.kotlin.cli.jvm.K2JVMCompiler", "-kotlin-home", str(kthome),
                       "-jvm-target", str(request.get("jdk_target",21)), "-no-reflect",
                       "-cp", cp+";"+KT_LIB, "-d", str(target), *kotlin_files, *java_files],
                      True))
    if java_files:
        steps.append((["javac", "-J-Xmx256m", "-J-Dfile.encoding=UTF-8", "-proc:none",
                       "--release", str(request.get("jdk_target",21)), "-encoding", "UTF-8",
                       "-cp", cp+";"+str(target)+";"+KT_LIB, "-d", str(target), *java_files],
                      False))
    if not steps:
        raise ValueError("Empty mixed group")
    # Keep one existing wall/CPU budget per source group; no extra permission
    # or alternate process launcher. Each compiler uses the same AppContainer.
    deadline = time.monotonic() + 28
    cpu_per_step = 30000 // len(steps)
    for command, compiler in steps:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            return dict(code=1, signal="SIGKILL", stdout="", stderr="")
        report = execute(command, "", remaining, compiler=compiler, compile_cpu=cpu_per_step)
        if report["code"] or report["signal"]:
            return report
    return report


def judge():
    mixed = request.get("jvm_mixed") is True
    result = {"jvm_mixed_receipt":1} if mixed else {}
    language=request["language"]
    if language=="python":
        mode,_,entry=request["args"]
        if mode!="stdin" or not re.fullmatch(r"(?:[\w]+/)*[\w]+\.py",entry) or str(Path("student")/entry) not in groups["student"]: raise ValueError("Invalid Python entry")
        # -I and the pinned ._pth ignore inherited module paths. Never pip install during execution.
        loader="import runpy,sys,pathlib;s=pathlib.Path('student').resolve();sys.path.extend([str(s),str(s/'__smartcourse_dependencies'),str((s/sys.argv[1]).parent)]);sys.argv=sys.argv[1:];runpy.run_path(str(s/sys.argv[0]),run_name='__main__')"
        result["run"]=execute(["python","-I","-B","-X","utf8","-c",loader,entry],request.get("stdin",""),min(32,request["run_timeout"]/1000))
        return result
    for group, sources in groups.items():
        target = Path("classes") / group
        if not sources:
            continue
        cp = "junit.jar" if group == "student" else "classes/student;junit.jar"
        if mixed:
            stage = compile_mixed_group(sources, target, cp)
        elif language=="kotlin":
            stage=execute(["java","-Xmx384m","-Dfile.encoding=UTF-8","-Djava.io.tmpdir="+str(work/"temp"),"-cp",str(kthome/"lib/*"),"org.jetbrains.kotlin.cli.jvm.K2JVMCompiler","-kotlin-home",str(kthome),"-jvm-target",str(request.get("jdk_target",21)),"-no-reflect","-cp",cp+";"+KT_LIB,"-d",str(target),*sources],"",28,compiler=True)
        else:
            stage = execute(["javac", "-J-Xmx256m", "-J-Dfile.encoding=UTF-8", "-proc:none",
                         "-encoding", "UTF-8", "-cp", cp, "-d", str(target), *sources], "", 28)
        result["compile"] = stage
        if stage["code"] or stage["signal"]:
            return result
    for f in (work/"classes/tests").rglob("*.class"):
        if (work/"classes/student" / f.relative_to(work/"classes/tests")).exists():
            result["compile"].update(code=1, stderr="Student and teacher test classes must have distinct names")
            return result
    mode, heap, *names = request["args"]
    if mode not in ("stdin", "junit") or not names or not all(re.fullmatch(r"[\w.$]+", n) for n in names):
        raise ValueError("Unsupported Java entry point")
    cmd = ["java", "-Dfile.encoding=UTF-8", "-Dstdout.encoding=UTF-8", "-Dstderr.encoding=UTF-8",
           "-Djava.awt.headless=false", "-Dsun.java2d.d3d=false", "-Dsun.java2d.noddraw=true", "-XX:ActiveProcessorCount=2", "-Xss512k",
           "-Xmx%dm" % min(1536, max(16, int(heap))), "-XX:-UsePerfData"]
    if mode == "junit":
        cmd += ["-Dsc.public.data."+str(i)+"="+n for i,n in enumerate(request.get("public_data_names",[]))]
        cmd += ["-Djava.security.manager=allow", "-cp", "runner.jar;junit.jar"+(";"+KT_LIB if language=="kotlin" or mixed else ""), "WindowsJUnit"]
    else:
        cmd += ["-cp", "classes/student;junit.jar"+(";"+KT_LIB if language=="kotlin" or mixed else "")]
    result["run"] = execute(cmd + names, request.get("stdin", ""), min(32, request["run_timeout"]/1000))
    png = Path("capture.png")
    if png.is_file() and 0 < png.stat().st_size <= 12 * 1024 * 1024:
        with png.open("rb") as stream:
            result["run"]["window_png"] = base64.b64encode(stream.read(12 * 1024 * 1024)).decode()
    return result


if __name__=="__main__":
    try:
        if not globals().get("__file__"):
            bootstrap()
            sys.exit(0)
        root = Path(__file__).resolve().parent
        os.chdir(root / "private")
        sandbox = root / "sandbox.exe"
        work = root / "work"
        os.environ["SC_WORK"] = str(work)
        request = json.loads((root / "request.json").read_text("utf8"))
        groups = request.pop("groups")
        output = judge()
        output["runtime_input_receipt"]=request.get("public_data_receipt",[])
    except Exception:
        if not globals().get("__file__"):
            raise
        output = {"internal_error": traceback.format_exc(limit=4)[-800:]}
    Path("result.tmp").write_text(json.dumps(output, ensure_ascii=True), "utf8")
    Path("result.tmp").rename("result.json")
