import ctypes
from ctypes import wintypes
from contextlib import contextmanager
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

class SHFILEOPSTRUCTW(ctypes.Structure):
    _fields_ = (("hwnd", wintypes.HWND), ("wFunc", wintypes.UINT),
                ("pFrom", wintypes.LPCWSTR), ("pTo", wintypes.LPCWSTR),
                ("fFlags", wintypes.WORD), ("fAnyOperationsAborted", wintypes.BOOL),
                ("hNameMappings", wintypes.LPVOID), ("lpszProgressTitle", wintypes.LPCWSTR))

def recycle(path):
    if not path.exists():
        return
    shell = ctypes.WinDLL("shell32", use_last_error=True)
    shell.SHFileOperationW.argtypes = (ctypes.POINTER(SHFILEOPSTRUCTW),)
    shell.SHFileOperationW.restype = ctypes.c_int
    source = ctypes.create_unicode_buffer(str(path) + "\0")
    operation = SHFILEOPSTRUCTW()
    operation.wFunc = 3  # FO_DELETE
    operation.pFrom = ctypes.cast(source, wintypes.LPCWSTR)
    operation.fFlags = 0x0004 | 0x0010 | 0x0040 | 0x0400  # silent, no prompt, allow undo, no error UI
    result = shell.SHFileOperationW(ctypes.byref(operation))
    if result or operation.fAnyOperationsAborted:
        raise OSError(result, "Could not send the Windows fixture to the Recycle Bin")

@contextmanager
def recycled_temporary_directory():
    directory = Path(tempfile.mkdtemp(prefix="sc-guest-result-test-"))
    try:
        yield directory
    finally:
        recycle(directory)

def hold_delete_access_share_read(path):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    create = kernel.CreateFileW
    create.argtypes = (wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD,
                       wintypes.LPVOID, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE)
    create.restype = wintypes.HANDLE
    handle = create(str(path), 0x00010000, 0x00000001, None, 3, 0x00000080, None)
    if handle in (None, ctypes.c_void_p(-1).value):
        raise ctypes.WinError(ctypes.get_last_error())
    kernel.CloseHandle.argtypes = (wintypes.HANDLE,)
    kernel.CloseHandle.restype = wintypes.BOOL
    return kernel, handle

def check_raises(error, callback, label):
    try:
        callback()
    except error:
        return
    raise AssertionError(label)

with recycled_temporary_directory() as directory:
    base = Path(directory)
    result = base / "immediate-result.json"
    # Synchronous atomic rename happens after the registry watch is armed,
    # before the function's first wait/snapshot, and must be returned at once.
    assert guest.wait_for_controller_result(result, lambda: publish(result), 2) == "fixture"
    check_raises(RuntimeError, lambda: guest.wait_for_controller_result(result, lambda: None, 2), "old result accepted")

    # A published result remains readable while its writer holds DELETE access
    # and allows readers, as can happen immediately after the atomic rename.
    result = base / "delete-access-result.json"
    held = []

    def publish_and_hold_delete_access():
        publish(result)
        held.append(hold_delete_access_share_read(result))

    try:
        assert guest.wait_for_controller_result(result, publish_and_hold_delete_access, 2) == "fixture"
    finally:
        if held:
            kernel, handle = held.pop()
            if not kernel.CloseHandle(handle):
                raise ctypes.WinError(ctypes.get_last_error())

    # Generate coalescible unrelated writes, then one true atomic rename.
    # Warm up the thread and then count only handles in an otherwise idle process.
    result = base / "coalesced-result.json"

    def changes():
        for index in range(32):
            p = base / f"unrelated-{index}.tmp"
            p.touch()
        time.sleep(0.06)
        publish(result)

    thread = threading.Thread(target=changes)
    assert guest.wait_for_controller_result(result, thread.start, 2) == "fixture"
    thread.join()
    recycle(result)
    assert not result.exists()

    start = time.monotonic()
    timeout_result = base / "timeout-result.json"
    check_raises(TimeoutError, lambda: guest.wait_for_controller_result(timeout_result, lambda: None, 0.1), "silent directory without timeout")
    assert 0.08 <= time.monotonic() - start < 2.0
    cancel = lambda: (_ for _ in ()).throw(KeyboardInterrupt())
    before = handles()
    for index in range(64):
        result = base / f"cancel-result-{index}.json"
        check_raises(KeyboardInterrupt, lambda: guest.wait_for_controller_result(result, cancel, 2), "cancellation ignored")
        assert guest.wait_for_controller_result(result, lambda: publish(result), 2) == "fixture"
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
    result = base / f"timed-result-{time.perf_counter_ns()}.json"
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
    assert observed == "fixture"
    return elapsed

with recycled_temporary_directory() as directory:
    samples = {"legacy_250ms_probe": [], "notification": []}
    for index, offset in enumerate([0.015, 0.060, 0.125, 0.195] * 3):
        order = list(samples) if index % 2 == 0 else list(reversed(samples))
        for arm in order:
            samples[arm].append(latency_sample(Path(directory), arm, offset))
    print(json.dumps({arm: {"n": len(values), "median_ms": round(statistics.median(values), 3),
                            "worst_observed_ms": round(max(values), 3)}
                      for arm, values in samples.items()}))
print("native Windows rename, coalesced notifications, timeout, cancellation and handle cleanup passed")
