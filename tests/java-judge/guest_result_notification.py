import ctypes
from ctypes import wintypes
import importlib.util
from pathlib import Path
import tempfile
import json
import statistics
import sys
import threading
import time

root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("smartcourse_guest", root / "deploy/windows-judge/guest.py")
guest = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guest)

def handles():
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.GetCurrentProcess.restype = wintypes.HANDLE
    count = wintypes.DWORD()
    kernel.GetProcessHandleCount.argtypes = (wintypes.HANDLE, ctypes.POINTER(wintypes.DWORD))
    kernel.GetProcessHandleCount.restype = wintypes.BOOL
    if not kernel.GetProcessHandleCount(kernel.GetCurrentProcess(), ctypes.byref(count)):
        raise ctypes.WinError(ctypes.get_last_error())
    return count.value

def publish(result):
    tmp = result.with_suffix(".tmp")
    tmp.write_text("fixture", "utf8")
    tmp.rename(result)

def check_raises(error, callback, label):
    try:
        callback()
    except error:
        return
    raise AssertionError(label)

with tempfile.TemporaryDirectory() as directory:
    base = Path(directory)
    result = base / "result.json"
    # Synchronous atomic rename happens after the registry watch is armed,
    # before the function's first wait/snapshot, and must be returned at once.
    assert guest.wait_for_controller_result(result, lambda: publish(result), 2) == "fixture"
    check_raises(RuntimeError, lambda: guest.wait_for_controller_result(result, lambda: None, 2), "old result accepted")
    result.unlink()

    # Generate coalescible unrelated writes, then one true atomic rename.
    # Warm up the thread and then count only handles in an otherwise idle process.
    def changes():
        for index in range(32):
            p = base / f"unrelated-{index}.tmp"
            p.touch()
            p.unlink()
        time.sleep(0.06)
        publish(result)

    thread = threading.Thread(target=changes)
    assert guest.wait_for_controller_result(result, thread.start, 2) == "fixture"
    thread.join()
    result.unlink()
    assert not result.exists()

    start = time.monotonic()
    check_raises(TimeoutError, lambda: guest.wait_for_controller_result(result, lambda: None, 0.1), "silent directory without timeout")
    assert 0.08 <= time.monotonic() - start < 2.0
    cancel = lambda: (_ for _ in ()).throw(KeyboardInterrupt())
    before = handles()
    for _ in range(64):
        check_raises(KeyboardInterrupt, lambda: guest.wait_for_controller_result(result, cancel, 2), "cancellation ignored")
        assert guest.wait_for_controller_result(result, lambda: publish(result), 2) == "fixture"
        result.unlink()
    assert handles() <= before + 1, (before, handles())
def report_publication_failure(arm, error, result, thread):
    # Diagnostic only: preserve the original test failure and do not retry reads.
    # No path, result contents, credentials, or actual judge data are logged.
    state = {"arm": arm, "error_type": type(error).__name__,
             "errno": error.errno, "winerror": getattr(error, "winerror", None),
             "writer_alive": thread.is_alive()}
    for name, predicate in (("is_file", result.is_file), ("exists", result.exists)):
        try:
            state[name] = predicate()
        except OSError as probe_error:
            state[name] = None
            state[name + "_errno"] = probe_error.errno
            state[name + "_winerror"] = getattr(probe_error, "winerror", None)
    print("synthetic publication failure: " + json.dumps(state, sort_keys=True),
          file=sys.stderr, flush=True)


def latency_sample(base, arm, offset):
    result = base / "timed-result.json"
    started_publish = []

    def write():
        time.sleep(offset)
        temp = result.with_suffix(".tmp")
        temp.write_text("fixture", "utf8")
        started_publish.append(time.perf_counter())
        temp.rename(result)

    thread = threading.Thread(target=write)
    if arm == "notification":
        try:
            observed = guest.wait_for_controller_result(result, thread.start, 2)
        except OSError as error:
            try:
                report_publication_failure(arm, error, result, thread)
            except Exception:
                # A diagnostic failure must not replace the original test error.
                pass
            raise
    else:
        # Benchmark control only: model the exact shipped 250 ms result probe
        # cadence on the same trusted synthetic fixture.
        thread.start()
        deadline = time.monotonic() + 2
        while not result.is_file():
            if time.monotonic() >= deadline:
                raise TimeoutError("legacy control deadline")
            time.sleep(0.25)
        observed = result.read_text("utf8")
    elapsed = 1000 * (time.perf_counter() - started_publish[0])
    thread.join()
    result.unlink()
    assert observed == "fixture"
    return elapsed

with tempfile.TemporaryDirectory() as directory:
    samples = {"legacy_250ms_probe": [], "notification": []}
    for index, offset in enumerate([0.015, 0.060, 0.125, 0.195] * 3):
        order = list(samples) if index % 2 == 0 else list(reversed(samples))
        for arm in order:
            samples[arm].append(latency_sample(Path(directory), arm, offset))
    print(json.dumps({arm: {"n": len(values), "median_ms": round(statistics.median(values), 3),
                            "worst_observed_ms": round(max(values), 3)}
                      for arm, values in samples.items()}))
print("native Windows rename, coalesced notifications, timeout, cancellation and handle cleanup passed")
