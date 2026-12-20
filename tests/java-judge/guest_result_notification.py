import ctypes
from ctypes import wintypes
import importlib.util
from pathlib import Path
import tempfile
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
print("native Windows rename, coalesced notifications, timeout, cancellation and handle cleanup passed")
