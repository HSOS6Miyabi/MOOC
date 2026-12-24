import base64
import json
import os
from pathlib import Path
import socket
import subprocess
import threading
import time
import uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

IMAGE = Path("/home/kenvix/mooc-java/windows.qcow2")
BUNDLE = Path(__file__).resolve().parent
STATE = Path("state")
ISOLATED_GUEST_PORT = None
from pool import WarmPool, UncleanGuest
RUNTIMES = {"java":("21.0.0","25.0.5.1+2"),"kotlin":("2.5.0",),"python":("3.15.3",)}
POOL = None
MAX_RUN_MEMORY_BYTES = 2 * 1024**3
BOOT_LOCK=threading.Lock()
SSH = ["/usr/bin/ssh", "-F", "/dev/null", "-o", "GlobalKnownHostsFile=/dev/null",
       "-o", "HostKeyAlgorithms=ssh-ed25519", "-o", "ClearAllForwardings=yes",
       "-i", "state/windows-key", "-o", "IdentitiesOnly=yes", "-o", "BatchMode=yes",
       "-o", "UserKnownHostsFile=state/guest_known_hosts", "-o", "HostKeyAlias=smartcourse-guest", "-o", "StrictHostKeyChecking=yes",
       "-o", "ConnectTimeout=3", "-o", "LogLevel=ERROR"]


def junit_receipt(events):
    lines = events.splitlines()
    if not lines or lines[0] != "BEGIN" or lines[-1] != "END":
        raise ValueError("Missing test plan")
    states = {}
    for line in lines[1:-1]:
        event, number = line.split()
        test = int(number)
        if event == "TEST" and test == len(states)+1:
            states[test] = "TEST"
        elif event in ("START", "SKIP") and states.get(test) == "TEST":
            states[test] = event
        elif event in ("SUCCESSFUL", "FAILED", "ABORTED") and states.get(test) == "START":
            states[test] = event
        else:
            raise ValueError("Inconsistent test event")
    values = list(states.values())
    started = len(values)-values.count("SKIP")
    if not started or "START" in values or "TEST" in values:
        raise ValueError("Incomplete test events")
    counts = dict(found=len(values), started=started, passed=values.count("SUCCESSFUL"),
                  failed=values.count("FAILED"), skipped=values.count("SKIP"),
                  aborted=values.count("ABORTED"), protocol=2)
    return "SMARTCOURSE_JUNIT_RESULT " + json.dumps(counts, separators=(",", ":")) + "\n"


def validate_result(request, result):
    if "internal_error" in result:
        raise RuntimeError("Windows controller failed")
    data=request.get("runtime_files",[])
    if data and result.get("runtime_input_receipt")!=[{"name":x["name"],"sha256":x["sha256"]} for x in data]:raise RuntimeError("Missing runtime data confirmation")
    run = result.get("run")
    if request["args"][0] == "junit" and run and run["code"] == 0 and not run["signal"]:
        try:
            run["stdout"] = junit_receipt(run["stdout"])
        except (ValueError, TypeError, KeyError):
            run.update(code=1, stdout="", stderr="Incomplete JUnit execution")
    # Only attach a stamp after the guest has responded and its startup probes have passed.
    lang=request["language"];target=request.get("jdk_target",21)
    actual={21:"21.0.13.1+2-LTS",25:"25.0.5.1+2"}[target]
    result["runtime"]={"language":lang,"version":actual if lang=="java" else RUNTIMES[lang][0],"jdk_target":None if lang=="python" else target,"jdk_version":None if lang=="python" else actual}
    mixed_receipt = result.pop("jvm_mixed_receipt", None)
    if request.get("jvm_mixed") is True:
        if type(mixed_receipt) is not int or mixed_receipt != 1:
            raise RuntimeError("Missing mixed JVM guest receipt")
        result["runtime"]["jvm_mixed"] = 1
    elif mixed_receipt is not None:
        raise RuntimeError("Unexpected mixed JVM guest receipt")
    return result


def retire(guest):
    vm,disk,_ = guest
    if vm is not None:
        if vm.poll() is None: vm.terminate()
        try: vm.wait(timeout=8)
        except subprocess.TimeoutExpired:
            vm.kill();vm.wait(timeout=8)
    disk.unlink(missing_ok=True)

def owns_ssh_listener(vm, port):
    # The listen socket must belong to the exact QEMU process we started.
    # A port reservation can race; never deliver a guest payload to its winner.
    if vm.poll() is not None:
        return False
    proc = Path("/proc") / str(vm.pid)
    listener = f"0100007F:{port:04X}"
    try:
        with (proc / "net/tcp").open() as stream:
            sockets = {parts[9] for line in stream if len(parts := line.split()) > 9
                       and parts[1] == listener and parts[3] == "0A"}
        if len(sockets) != 1:
            return False
        inode = "socket:[" + next(iter(sockets)) + "]"
        for descriptor in (proc / "fd").iterdir():
            try:
                if os.readlink(descriptor) == inode:
                    return vm.poll() is None
            except FileNotFoundError:
                continue
    except OSError:
        return False
    return False


def boot(slot):
    disk = STATE / (uuid.uuid4().hex + ".qcow2")
    if ISOLATED_GUEST_PORT is None:
        port=int(os.environ.get("JUDGE_GUEST_PORT_BASE","24000"))+slot
    else:
        with socket.socket() as reserve:
            reserve.bind(("127.0.0.1", ISOLATED_GUEST_PORT))
            port = reserve.getsockname()[1]
    ssh = SSH + ["-p", str(port), "Administrator@127.0.0.1"]
    vm = None
    start = time.monotonic()
    try:
        # Recheck resource headroom under lock until the previous guest has actually allocated RAM.
        with BOOT_LOCK:
            available=int(next(line.split()[1] for line in Path("/proc/meminfo").read_text().splitlines() if line.startswith("MemAvailable:")))*1024
            if available < (8+int(os.getenv("JUDGE_HOST_RESERVE_GIB","4")))*1024**3: raise RuntimeError("host memory headroom")
            import shutil
            if shutil.disk_usage(STATE).free < int(os.getenv("JUDGE_MIN_FREE_GIB","24"))*1024**3: raise RuntimeError("host storage headroom")
            return _boot_locked(slot,disk,port,ssh,time.monotonic())
    except Exception: raise

def _boot_locked(slot,disk,port,ssh,start):
    vm=None
    try:
        subprocess.run(["qemu-img", "create", "-q", "-f", "qcow2", "-F", "qcow2",
                        "-b", str(IMAGE), str(disk)], check=True)
        if not IMAGE.with_suffix(".ready").is_file():
            raise RuntimeError("Template under maintenance")
        prefix = [] if ISOLATED_GUEST_PORT is None else ["setpriv", "--pdeathsig", "KILL", "--"]
        vm = subprocess.Popen(prefix + ["qemu-system-x86_64", "-name", f"mooc-judge-{slot}", "-enable-kvm",
           "-cpu", "host", "-smp", "4", "-m", "8G", "-mem-prealloc", "-machine", "q35",
           "-device", "ich9-ahci,id=sata", "-drive", f"file={disk},format=qcow2,if=none,id=osdisk",
           "-device", "ide-hd,drive=osdisk,bus=sata.0", "-netdev",
           f"user,id=net0,restrict=on,hostfwd=tcp:127.0.0.1:{port}-:22",
           "-device", "e1000,netdev=net0", "-display", "none", "-monitor", "none",
           "-no-reboot"], stdin=subprocess.DEVNULL)
        while time.monotonic() - start < 60 and vm.poll() is None:
            time.sleep(2)
            if not owns_ssh_listener(vm, port):
                continue
            try:
                ready = subprocess.run(ssh + ["python --version"], timeout=6, capture_output=True)
                if ready.returncode == 0 and b"Python 3" in ready.stdout:
                    break
            except subprocess.TimeoutExpired:
                continue
        else:
            raise RuntimeError("Windows startup failed")
        # An old Java-only template must not be advertised as multilingual.
        probe=subprocess.run(ssh + ['C:\\SmartCourseRuntime\\python\\python.exe -I C:\\SmartCourseRuntime\\smoke-python.py'],capture_output=True,timeout=120 if ISOLATED_GUEST_PORT is not None else 35)
        if probe.returncode or b"science imports and operations passed" not in probe.stdout: raise RuntimeError("Python snapshot probe failed")
        kotlin_version = (r'C:\SmartCourseRuntime\jdk21\bin\java.exe '
                          r'-cp "C:\SmartCourseRuntime\kotlinc\lib\*" '
                          'org.jetbrains.kotlin.cli.jvm.K2JVMCompiler -version')
        probe=subprocess.run(ssh + [kotlin_version],capture_output=True,timeout=20)
        if probe.returncode or b"kotlinc-jvm 2.5.0" not in probe.stdout+probe.stderr: raise RuntimeError("Kotlin snapshot probe failed")
        probe=subprocess.run(ssh+[r'C:\SmartCourseRuntime\jdk21\bin\java.exe -version'],capture_output=True,timeout=10)
        if probe.returncode or b"21.0.13.1" not in probe.stdout+probe.stderr: raise RuntimeError("JDK21 snapshot probe failed")
        probe=subprocess.run(ssh+[r'C:\SmartCourseRuntime\jdk25\bin\java.exe -version'],capture_output=True,timeout=10)
        if probe.returncode or b"25.0.5.1" not in probe.stdout+probe.stderr: raise RuntimeError("JDK25 snapshot probe failed")
        return vm,disk,ssh
    except BaseException:
        try: retire((vm,disk,ssh))
        except Exception as exc: raise UncleanGuest("boot cleanup failed") from exc
        raise

def run_job(request, guest):
        vm,disk,ssh = guest
        if vm.poll() is not None: raise RuntimeError("guest exited")
        if not owns_ssh_listener(vm, int(ssh[-2])):
            raise RuntimeError("guest no longer owns the SSH listener")
        start=time.monotonic()
        for name in ("runner.jar", "junit.jar", "sandbox.exe"):
            request[name] = base64.b64encode((BUNDLE/name).read_bytes()).decode()
        controller = base64.b64encode((BUNDLE/"guest.py").read_bytes())
        request["controller.py"] = controller.decode()
        payload = controller + b"\n" + json.dumps(request).encode()
        command = 'python -I -c "import sys,base64;exec(base64.b64decode(sys.stdin.buffer.readline()))"'
        proc = subprocess.Popen(ssh + [command], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL)
        try:
            def send():
                try:
                    with proc.stdin:
                        proc.stdin.write(payload)
                except OSError:
                    pass
            threading.Thread(target=send,daemon=True).start()
            timer = threading.Timer(max(1, 113 - (time.monotonic()-start)), proc.kill)
            timer.start()
            try:
                data = proc.stdout.read(18*1024*1024+1)
                if len(data) > 18*1024*1024 or proc.wait(timeout=3):
                    raise RuntimeError("Guest command failed")
                return validate_result(request, json.loads(data))
            finally:
                timer.cancel()
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()


def mixed_jvm_enabled():
    # The Windows host must explicitly qualify its unchanged AppContainer,
    # compiler and grading fixtures before advertising this protocol.
    return os.environ.get("SMARTCOURSE_JVM_MIXED_VALIDATED") == "1"


class Handler(BaseHTTPRequestHandler):
    def respond(self, status, obj, *, timing=()):
        data = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        if timing:
            # The judge is bound to loopback. Only fixed phase names and durations
            # are exposed; submissions, user identifiers and command lines are not.
            server_timing = ", ".join(
                f"{phase};dur={duration * 1000:.3f}" for phase, duration in timing
            )
            self.send_header("Server-Timing", server_timing)
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/pool/status": return self.respond(200, POOL.snapshot())
        if self.path != "/api/v2/runtimes":
            return self.respond(404, {})
        available = POOL is not None and any(POOL.snapshot()[k] for k in ("ready","busy","resetting"))
        offered = [{"language":k,"version":v} for k,versions in RUNTIMES.items() for v in versions]
        # Installed Java and Kotlin versions alone are not a mixed capability.
        # The matched runner/guest implementation uses the existing boot probes.
        if mixed_jvm_enabled():
            offered.append({"language":"jvm-mixed","version":"1"})
        self.respond(200, offered if available else [])

    def do_POST(self):
        try:
            size = int(self.headers.get("Content-Length", 0))
        except ValueError:
            return self.respond(400, {})
        if self.path != "/api/v2/execute" or not 0 < size <= 8*1024*1024:
            return self.respond(400, {})
        try:
            req = json.loads(self.rfile.read(size))
        except (ValueError, UnicodeError):
            return self.respond(400, {})
        if not isinstance(req, dict):
            return self.respond(400, {})
        lang = req.get("language")
        if not isinstance(lang, str) or lang not in RUNTIMES or req.get("version") not in RUNTIMES[lang]:
            return self.respond(400, {})
        mixed = req.get("jvm_mixed", False)
        if type(mixed) is not bool or (mixed and lang not in ("java", "kotlin")):
            return self.respond(400, {"error":"invalid_jvm_workspace"})
        if mixed and not mixed_jvm_enabled():
            return self.respond(503, {"error":"mixed_jvm_not_qualified"})
        # The application always sends an integer byte limit. Never turn an
        # omitted/invalid request into a guest-controller failure and a 502.
        memory = req.get("run_memory_limit")
        if type(memory) is not int or not 1 <= memory <= MAX_RUN_MEMORY_BYTES:
            return self.respond(400, {"error": "invalid_run_memory_limit"})
        target=req.get("jdk_target",21)
        if (target not in (21,25) or not isinstance(req.get("args"),list) or not req["args"]
            or (req["args"][0]=="junit" and (target!=21 or req["language"]=="python"))
            or (req["language"]=="java" and (req["version"]=="21.0.0")!=(target==21))):
            return self.respond(400,{})
        enqueued = time.monotonic()
        try: slot,guest=POOL.checkout(max(1,min(45,int(os.getenv("JUDGE_POOL_WAIT_SECONDS","45")))))
        except TimeoutError:
            return self.respond(503, {}, timing=(("queue", time.monotonic() - enqueued),))
        checked_out = time.monotonic()
        status = 200
        try:
            try:
                result = run_job(req, guest)
            finally:
                executed = time.monotonic()
                try:
                    POOL.release(slot)
                finally:
                    retired = time.monotonic()
        except Exception as error:
            print("Execution failed:", type(error).__name__, flush=True)
            status, result = 502, {}
        self.respond(status, result, timing=(
            ("queue", checked_out - enqueued),
            ("execute", executed - checked_out),
            ("retire", retired - executed),
        ))


if __name__ == "__main__":
    import fcntl
    guard=open("state/pool.lock","a")
    fcntl.flock(guard,fcntl.LOCK_EX|fcntl.LOCK_NB)
    POOL=WarmPool(boot,retire,int(os.getenv("JUDGE_MAX_VMS","6")),int(os.getenv("JUDGE_BASE_VMS","4")),int(os.getenv("JUDGE_SCALE_AT","2")),queue_limit=int(os.getenv("JUDGE_POOL_WAITER_LIMIT","32")))
    ThreadingHTTPServer(("127.0.0.1", int(os.getenv("JUDGE_PORT","21921"))), Handler).serve_forever()
