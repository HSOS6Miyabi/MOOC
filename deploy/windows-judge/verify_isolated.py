"""Offline inputs, one candidate guest and no HTTP listener or production route."""
import argparse
import json
import os
from pathlib import Path
import re
import signal
import stat
import subprocess

import runner


def guest_port(value):
    port = int(value)
    if port != 0 and not 49152 <= port <= 65535:
        raise argparse.ArgumentTypeError("guest port must be 0 (automatic) or 49152–65535")
    return port


def standalone_qcow(info):
    if info.get("format") != "qcow2" or info.get("virtual-size", 0) <= 0:
        return False

    def external(node):
        if isinstance(node, dict):
            return any((key in ("data-file", "backing-filename", "full-backing-filename")
                        and bool(value)) or external(value) for key, value in node.items())
        if isinstance(node, list):
            return any(external(item) for item in node)
        return False
    return not external(info)


def checked_root(value, uid):
    allowed = Path("/var/tmp").resolve(strict=True)
    if value.parent != allowed or not re.fullmatch(r"sc-judge-verify-[0-9a-f]{32}", value.name):
        raise ValueError("use a dedicated /var/tmp/sc-judge-verify-<32 hex> directory")
    st = value.lstat()
    if (value.resolve(strict=True) != value or not stat.S_ISDIR(st.st_mode)
            or st.st_uid != uid or stat.S_IMODE(st.st_mode) != 0o700):
        raise ValueError("verification root must be an owned 0700 real directory")
    return value


def checked_file(path, root, uid, private=False):
    if path.parent != root or path.resolve(strict=True) != path:
        raise ValueError("candidate assets must be real direct children of the isolated directory")
    st = path.lstat()
    if not stat.S_ISREG(st.st_mode) or st.st_nlink != 1 or st.st_uid not in (0, uid):
        raise ValueError("unsafe verification asset")
    if st.st_mode & (0o077 if private else 0o222):
        raise ValueError("the key must be private; the image, marker and host pin must be read-only")
    return path


def configure(args, uid):
    root = checked_root(args.root, uid)
    state = args.state
    if state != root / "state" or state.exists() or state.is_symlink():
        raise ValueError("state must be the new state directory beneath the verification root")
    if args.base_image.suffix != ".qcow2":
        raise ValueError("expected a dedicated frozen qcow2 candidate image")
    image = checked_file(args.base_image, root, uid)
    checked_file(image.with_suffix(".ready"), root, uid)
    key = checked_file(root / "guest-key", root, uid, private=True)
    pin = checked_file(root / "guest_known_hosts", root, uid)
    if not re.fullmatch(r"smartcourse-guest ssh-ed25519 [A-Za-z0-9+/=]+\n?", pin.read_text("ascii")):
        raise ValueError("use a previously verified, dedicated candidate host key")
    info = subprocess.run(["qemu-img", "info", "--output=json", "-f", "qcow2", str(image)],
                          check=True, capture_output=True, timeout=20)
    if not standalone_qcow(json.loads(info.stdout)):
        raise ValueError("candidate must be a standalone qcow2 (no backing or external data files)")
    for name in ("guest.py", "runner.jar", "junit.jar", "sandbox.exe"):
        asset = runner.BUNDLE / name
        if asset.is_symlink() or not asset.is_file():
            raise ValueError("candidate runner bundle is incomplete")
    state.mkdir(mode=0o700)
    runner.STATE, runner.IMAGE, runner.ISOLATED_GUEST_PORT = state, image, args.guest_port
    runner.SSH = ["ssh", "-F", "/dev/null", "-i", str(key), "-o", "IdentitiesOnly=yes",
                  "-o", "BatchMode=yes", "-o", "StrictHostKeyChecking=yes",
                  "-o", "UserKnownHostsFile=" + str(pin), "-o", "GlobalKnownHostsFile=/dev/null",
                  "-o", "HostKeyAlias=smartcourse-guest", "-o", "HostKeyAlgorithms=ssh-ed25519",
                  "-o", "ClearAllForwardings=yes", "-o", "ConnectTimeout=3", "-o", "LogLevel=ERROR"]
    return state


def verify_mixed_result(request, expected, result):
    runtime = result.get("runtime", {})
    if (runtime.get("jvm_mixed") != 1 or runtime.get("language") != request["language"]
            or runtime.get("jdk_target") != request["jdk_target"]):
        raise RuntimeError("missing mixed runtime confirmation")
    for name in ("compile", "run"):
        stage = result.get(name, {})
        if stage.get("code") != 0 or stage.get("signal"):
            raise RuntimeError("mixed JVM " + name + " failed")
    output = result["run"].get("stdout", "").strip()
    if expected == "junit":
        marker, _, payload = output.partition(" ")
        counts = {"protocol": 2, "found": 2, "started": 2, "passed": 1,
                  "failed": 1, "skipped": 0, "aborted": 0}
        if marker != "SMARTCOURSE_JUNIT_RESULT" or json.loads(payload) != counts:
            raise RuntimeError("incorrect mixed JUnit result")
    elif output != expected:
        raise RuntimeError("incorrect mixed JVM output")


def verify_mixed_cases(state):
    from test_candidate_mixed_cases import cases

    completed = set()
    for label, request, expected in cases():
        if not request.get("jvm_mixed") or any(state.iterdir()):
            raise RuntimeError("expected a fresh isolated mixed JVM case")
        guest = runner.boot(0)
        try:
            result = runner.run_job(request, guest)
            verify_mixed_result(request, expected, result)
        finally:
            runner.retire(guest)
        if any(state.iterdir()):
            raise RuntimeError("mixed JVM guest state not reclaimed")
        completed.add((request["language"], request["jdk_target"], request["args"][0]))
        print("candidate passed:", label, flush=True)
    required = {(language, target, mode) for language in ("java", "kotlin")
                for target, mode in ((21, "stdin"), (25, "stdin"), (21, "junit"))}
    if completed != required:
        raise RuntimeError("incomplete mixed JVM coverage")


def smoke(args):
    if os.name != "posix" or not Path("/proc/self/net/tcp").is_file() or os.geteuid() == 0:
        raise ValueError("requires a Linux KVM host and a non-root candidate test account")

    def stop(*_):
        raise KeyboardInterrupt("isolated candidate verification stopped")
    signal.signal(signal.SIGTERM, stop)
    signal.signal(signal.SIGINT, stop)

    os.umask(0o077)
    state = configure(args, os.geteuid())
    guest = None
    try:
        guest = runner.boot(0)
        result = runner.run_job({
            "language": "java", "version": "21.0.0", "jdk_target": 21,
            "files": [{"name": "student/Main.java", "content":
                       "public class Main{public static void main(String[] a){System.out.print(6*7);}}"}],
            "args": ["stdin", "128", "Main"], "stdin": "", "compile_timeout": 20000,
            "run_timeout": 5000, "run_cpu_time": 3000, "run_memory_limit": 256*1024**2}, guest)
        if (result.get("compile", {}).get("code") != 0 or result.get("run", {}).get("code") != 0
                or result.get("run", {}).get("stdout", "").strip() != "42"):
            raise RuntimeError("candidate Java smoke did not pass")
        print("candidate Java 21 compile/execute passed", flush=True)
        if args.mixed_jvm:
            initial, guest = guest, None
            runner.retire(initial)
            verify_mixed_cases(state)
    finally:
        if guest is not None:
            runner.retire(guest)
        if any(state.iterdir()):
            raise RuntimeError("isolated state not empty; retain it for investigation")
        state.rmdir()
        print("candidate guest and isolated write layer reclaimed", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path)
    parser.add_argument("--base-image", required=True, type=Path)
    parser.add_argument("--state", required=True, type=Path)
    parser.add_argument("--guest-port", default=0, type=guest_port)
    parser.add_argument("--mixed-jvm", action="store_true",
                        help="Run fixed Java/Kotlin cases in separate candidate guests")
    args = parser.parse_args()
    try:
        smoke(args)
    except (OSError, ValueError, RuntimeError, subprocess.SubprocessError, KeyboardInterrupt) as exc:
        # Do not forward execution payloads, guest stderr, or identity material.
        print("candidate verification failed:", type(exc).__name__, flush=True)
        raise SystemExit(1)
