"""Loopback maintenance SSE tests; no backups, storage or database services."""
import base64
import datetime
import http.client
import http.server
import importlib.util
from pathlib import Path
import select
import sys
import tempfile
import threading
import types
import unittest

# The sidecar is Linux-hosted. On Windows these tests exercise its handler and
# condition directly; they do not run main() or simulate the process file lock.
if sys.platform == "win32":
    sys.modules.setdefault("fcntl", types.ModuleType("fcntl"))

spec = importlib.util.spec_from_file_location(
    "maintenance_sse_fixture", Path(__file__).resolve().parents[1] / "deploy/maintenance/server.py"
)
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)
PASSWORD = "synthetic-maintenance-password"
TOKEN = "test_only_internal_012345678900000000"
BASIC = {"Authorization": "Basic " + base64.b64encode(("maintenance:" + PASSWORD).encode()).decode()}
INTERNAL = {"X-Maintenance-Token": TOKEN}
UTC = datetime.timezone.utc


class MaintenanceSseTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="sc-maintenance-events-test-")
        self.addCleanup(self.temp.cleanup)
        m.ROOT = Path(self.temp.name)
        for name in ("jobs", "backups", "restores"):
            (m.ROOT / name).mkdir()
        m.EVENT_SLOTS = threading.BoundedSemaphore(2)
        self.stop = threading.Event()
        self.http = http.server.ThreadingHTTPServer(("127.0.0.1", 0), m.Handler)
        self.http.password, self.http.api_token = PASSWORD, TOKEN
        self.http.event_stop = self.stop
        self.thread = threading.Thread(target=self.http.serve_forever, daemon=True)
        self.thread.start()
        self.addCleanup(self.shutdown)

    def shutdown(self):
        m.stop_threads(self.stop)
        self.http.shutdown()
        self.thread.join(1)
        self.http.server_close()

    def request(self, path, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=5)
        self.addCleanup(conn.close)
        conn.request("GET", path, headers=headers or {})
        response = conn.getresponse()
        self.addCleanup(response.close)
        return conn, response

    def event(self, response, name):
        self.assertEqual(response.readline(), ("event: " + name + "\n").encode())
        self.assertEqual(response.readline(), b"data: {}\n")
        self.assertEqual(response.readline(), b"\n")

    def test_routes_preserve_separate_existing_credential_types(self):
        self.assertEqual(self.request("/api/events")[1].status, 401)
        self.assertEqual(self.request("/internal/events")[1].status, 403)
        self.assertEqual(self.request("/internal/events", BASIC)[1].status, 403)
        self.assertEqual(self.request("/api/events", INTERNAL)[1].status, 401)
        self.assertEqual(self.request("/internal/events?x=1", INTERNAL)[1].status, 404)

    def test_both_subscribers_see_only_empty_events_after_a_persisted_change(self):
        _, public = self.request("/api/events", BASIC)
        _, internal = self.request("/internal/events", INTERNAL)
        self.assertEqual(public.status, 200)
        self.assertEqual(internal.status, 200)
        self.assertEqual(public.getheader("Cache-Control"), "no-store")
        self.event(public, "ready")
        self.event(internal, "ready")
        self.assertFalse(select.select([public.fp.raw._sock], [], [], .12)[0])
        job = m.new_job("backup", {"database"}, "independent")
        m.save_job(job, status="running", phase="prepare")
        self.assertEqual(m.jobs()[0]["status"], "running")
        self.event(public, "refresh")
        self.event(internal, "refresh")
        self.assertEqual(self.request("/internal/events", INTERNAL)[1].status, 503)
        m.stop_threads(self.stop)
        self.assertEqual(public.readline(), b"")
        self.assertEqual(internal.readline(), b"")
        self.assertTrue(m.EVENT_SLOTS.acquire(timeout=1))
        self.assertTrue(m.EVENT_SLOTS.acquire(timeout=1))
        m.EVENT_SLOTS.release()
        m.EVENT_SLOTS.release()


class MaintenanceSchedulerSseTests(unittest.TestCase):
    def scheduler(self, fake_tick):
        previous = m.scheduled_tick
        m.scheduled_tick = fake_tick
        stop = threading.Event()
        thread = threading.Thread(target=m.scheduler, args=(stop,), daemon=True)
        thread.start()

        def cleanup():
            m.stop_threads(stop)
            thread.join(1)
            m.scheduled_tick = previous
            self.assertFalse(thread.is_alive())

        self.addCleanup(cleanup)
        return thread

    def test_scheduler_disabled_does_not_rescan_after_the_old_five_second_interval(self):
        first, second = threading.Event(), threading.Event()
        ticks = []

        def tick():
            ticks.append(1)
            (first if len(ticks) == 1 else second).set()
            return None

        self.scheduler(tick)
        self.assertTrue(first.wait(2))
        m.state_changed()
        self.assertFalse(second.wait(5.15))
        self.assertEqual(len(ticks), 1)
        m.state_changed(schedule=True)
        self.assertTrue(second.wait(2))

    def test_scheduler_uses_exact_next_deadline(self):
        seen = threading.Event()
        ticks = []
        edge = datetime.datetime.now(UTC) + datetime.timedelta(milliseconds=120)

        def tick():
            ticks.append(datetime.datetime.now(UTC))
            if len(ticks) == 1:
                return edge
            seen.set()
            return None

        self.scheduler(tick)
        self.assertTrue(seen.wait(2))
        self.assertGreaterEqual(ticks[1], edge)
        self.assertLess((ticks[1] - edge).total_seconds(), 1.0)


if __name__ == "__main__":
    unittest.main()
