"""Isolated latency probe for the exact built editor-analysis worker image."""
import argparse
import json
import math
import secrets
import statistics
import subprocess
import time
import urllib.error
import urllib.request

EXAMPLES = {
    "java": ("Probe.java", {
        "completion": ('class Probe { int f() { return "test".len@; } }', "length"),
        "signature": ('class Probe { String f() { return "test".substring(@); } }', "substring"),
        "hover": ('class Probe { int f() { return "test".length@(); } }', "length"),
        "diagnostics": ('class Probe { int f() { return "bad"; } }@', None),
    }),
    "kotlin": ("Probe.kt", {
        "completion": ('fun probe(): Int { val value = "fixture"; return value.len@ }', "length"),
        "signature": ('fun probe() { val value = "fixture"; value.substring(@) }', "substring"),
        "hover": ('fun probe(): Int { val value = "fixture"; return value.length@ }', "length"),
        "diagnostics": ('fun probe(): Int { return "bad" }@', None),
    }),
    "python": ("probe.py", {
        "completion": ("values: list[int] = []\nvalues.ap@\n", "append"),
        "signature": ("def signature_probe(signature_probe_index: int) -> None:\n    return None\n\nsignature_probe(@)\n", "signature_probe_index"),
        "hover": ("values: list[int] = []\nvalues.app@end(1)\n", "append"),
        "diagnostics": ("def probe() -> int:\n    return 'bad'@\n", None),
    }),
}


def docker(*args):
    return subprocess.run(["docker", *args], text=True, check=True, capture_output=True).stdout.strip()


def post(base, op, token, payload, timeout=28):
    req = urllib.request.Request(
        base + "/" + op, method="POST", data=json.dumps(payload).encode(),
        headers={"Content-Type": "application/json", "Authorization": "Bearer " + token},
    )
    start = time.monotonic()
    with urllib.request.urlopen(req, timeout=timeout) as response:
        out = json.load(response)
    return out, (time.monotonic() - start) * 1000


def require_result(op, language, output, marker):
    if op == "completion":
        valid = isinstance(output, list) and any(item.get("label") == marker for item in output)
    elif op == "signature":
        valid = isinstance(output, dict) and any(
            marker in item.get("label", "") for item in output.get("signatures", [])
        )
    elif op == "hover":
        valid = isinstance(output, str) and marker in output
    else:
        valid = isinstance(output, list) and len(output) > 0
    if not valid:
        raise RuntimeError(f"no expected real {op} result for {language}: {str(output)[:350]}")


def sequence(base, token, language, target, repeats):
    lease = secrets.token_urlsafe(24)
    _, start_ms = post(base, "start", token, {
        "lease": lease, "language": language, "jdk": target,
    })
    filename, examples = EXAMPLES[language]
    times = {op: [] for op in examples}
    try:
        for index in range(repeats):
            for op, (source, marker) in examples.items():
                before, after = source.split("@", 1)
                # A different private buffer revision exercises actual sync as one types,
                # without changing source semantics or offset.
                text = before + after + ("\n" * (1 + index % 2))
                payload = {"lease": lease, "name": filename, "op": op, "text": text,
                           "offset": len(before.encode("utf-16-le")) // 2}
                out, elapsed = post(base, "ask", token, payload)
                require_result(op, language, out, marker)
                times[op].append(round(elapsed, 3))
    finally:
        post(base, "close", token, {"lease": lease})
    return start_ms, times


def run_case(image, arm, language, target, repeats):
    token = secrets.token_urlsafe(36)
    container = docker(
        "run", "-d", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges",
        "--tmpfs", "/tmp:rw,nosuid,nodev,size=256m", "--cpus=2", "--memory=3g",
        "-p", "127.0.0.1::8082", "-e", "LSP_WORKER_SECRET=" + token, "-e", "LSP_STATIC_DIAGNOSTICS=1",
        *([] if arm == "baked" else [
            "-e", "SC_PREWARM_DIR=/tmp/nonexistent-prewarm", "-e", "NODE_DISABLE_COMPILE_CACHE=1",
        ]),
        image,
    )
    try:
        port = docker("port", container, "8082/tcp").removeprefix("127.0.0.1:")
        if not port.isdecimal():
            raise RuntimeError("expected a loopback-only worker")
        base = "http://127.0.0.1:" + port
        deadline = time.monotonic() + 16
        while True:
            try:
                post(base, "touch", token, {"lease": secrets.token_urlsafe(24)}, timeout=2)
            except urllib.error.HTTPError as ready:
                if ready.code != 409:
                    raise
                break
            except (TimeoutError, ConnectionError, urllib.error.URLError):
                if time.monotonic() >= deadline:
                    print(docker("logs", "--tail", "30", container))
                    raise
                time.sleep(0.10)
            else:
                raise RuntimeError("worker accepted a lease that was never started")
        return sequence(base, token, language, target, repeats)
    finally:
        docker("rm", "-f", container)


def summarize(values):
    return {
        "n": len(values), "median_ms": round(statistics.median(values), 3),
        "p95_ms": round(sorted(values)[math.ceil(len(values) * 0.95) - 1], 3),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--image", required=True)
    parser.add_argument("--language", choices=EXAMPLES, required=True)
    parser.add_argument("--target", choices=[21, 25], type=int, default=25)
    parser.add_argument("--repeats", type=int, default=6)
    args = parser.parse_args()
    data = {arm: [] for arm in ("baked", "without_cache")}
    for arm in ("without_cache", "baked", "baked", "without_cache"):
        data[arm].append(run_case(args.image, arm, args.language, args.target, args.repeats))
    report = {}
    for arm, observations in data.items():
        report[arm] = {
            "lease_start": summarize([start for start, _ in observations]),
            "first_per_container": {
                op: summarize([times[op][0] for _, times in observations])
                for op in EXAMPLES[args.language][1]
            },
            "subsequent": {
                op: summarize([elapsed for _, times in observations for elapsed in times[op][1:]])
                for op in EXAMPLES[args.language][1]
            },
        }
    print(json.dumps({"language": args.language, "target": args.target, "observations": report,
                      "scope": "worker HTTP only, no gateway/browser/API authorization or VM"},
                     indent=2))


if __name__ == "__main__":
    main()
