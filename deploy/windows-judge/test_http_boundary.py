import contextlib
import http.client
import json
import threading
import unittest
from unittest.mock import Mock, patch

import runner


class RunnerMemoryBoundary(unittest.TestCase):
    def setUp(self):
        self.pool = Mock()
        self.guest = object()
        self.pool.checkout.return_value = 0, self.guest
        self.run_job = Mock(return_value={"compile": {"code": 0}, "run": {"code": 0, "stdout": "42"}})
        fixtures = contextlib.ExitStack()
        self.addCleanup(fixtures.close)
        fixtures.enter_context(patch.object(runner, "POOL", self.pool))
        fixtures.enter_context(patch.object(runner, "run_job", self.run_job))
        fixtures.enter_context(patch.object(runner.Handler, "log_message", lambda *args: None))
        self.server = runner.ThreadingHTTPServer(("127.0.0.1", 0), runner.Handler)
        thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        thread.start()
        def close():
            self.server.shutdown()
            thread.join(3)
            self.server.server_close()
        self.addCleanup(close)
        self.request = {"language": "java", "version": "21.0.0",
                        "files": [{"name": "student/Main.java", "content":
                                   "public class Main { public static void main(String[] args) {System.out.print(6*7);} }"}],
                        "args": ["stdin", "128", "Main"], "stdin": "",
                        "compile_timeout": 20000, "run_timeout": 5000, "run_cpu_time": 3000}

    def post(self, body, headers=None):
        client = http.client.HTTPConnection("127.0.0.1", self.server.server_port, timeout=3)
        try:
            data = body if isinstance(body, bytes) else json.dumps(body)
            client.request("POST", "/api/v2/execute", data, {"Content-Type": "application/json", **(headers or {})})
            response = client.getresponse()
            self.last_timing = response.getheader("Server-Timing")
            return response.status, json.load(response)
        finally:
            client.close()

    def test_omitted_memory_is_rejected_before_lease(self):
        self.assertEqual(self.post(self.request), (400, {"error": "invalid_run_memory_limit"}))
        self.pool.checkout.assert_not_called()
        self.run_job.assert_not_called()

    def test_invalid_memory_is_rejected_before_lease(self):
        for value in (None, True, False, "268435456", 268435456.0, {}, [], -1, 0, 2**31+1):
            with self.subTest(value=value):
                self.assertEqual(self.post({**self.request, "run_memory_limit": value}),
                                 (400, {"error": "invalid_run_memory_limit"}))
        self.pool.checkout.assert_not_called()
        self.run_job.assert_not_called()

    def test_malformed_json_or_length_is_bad_request(self):
        for value in (b"{", b"\xFF", [], None, {"language": []}):
            with self.subTest(value=value):
                self.assertEqual(self.post(value)[0], 400)
        self.assertEqual(self.post(b"{}", {"Content-Length": "invalid"})[0], 400)
        self.pool.checkout.assert_not_called()
        self.run_job.assert_not_called()

    def test_legal_values_cross_the_boundary_without_rewriting(self):
        for value in (64*1024**2, 256*1024**2, 512*1024**2, 2*1024**3):
            with self.subTest(value=value):
                req = {**self.request, "run_memory_limit": value}
                if value == 512*1024**2:
                    req.update(jdk_target=21, args=["stdin", "256", "Main"],
                               compile_timeout=60000, compile_cpu_time=30000, compile_memory_limit=1024**3)
                self.assertEqual(self.post(req),
                                 (200, {"compile": {"code": 0}, "run": {"code": 0, "stdout": "42"}}))
                self.run_job.assert_called_with(req, self.guest)
                self.pool.release.assert_called_with(0)
        self.assertEqual(self.pool.checkout.call_count, 4)

    def test_valid_request_records_nonnegative_separate_phases(self):
        self.assertEqual(self.post({**self.request, "run_memory_limit": 256*1024**2})[0], 200)
        parts = self.last_timing.split(", ")
        self.assertEqual([part.partition(";")[0] for part in parts], ["queue", "execute", "retire"])
        self.assertTrue(all(float(part.partition("=")[2]) >= 0 for part in parts))
        self.pool.release.assert_called_once_with(0)

    def test_lease_timeout_exposes_queue_phase_without_running(self):
        self.pool.checkout.side_effect = TimeoutError("synthetic")
        self.assertEqual(self.post({**self.request, "run_memory_limit": 256*1024**2}), (503, {}))
        self.assertRegex(self.last_timing, r"^queue;dur=[0-9.]+$")
        self.run_job.assert_not_called()
        self.pool.release.assert_not_called()

    def test_retire_failure_never_replies_with_success(self):
        self.pool.release.side_effect = RuntimeError("synthetic")
        self.assertEqual(self.post({**self.request, "run_memory_limit": 256*1024**2}), (502, {}))
        self.assertIn("retire;dur=", self.last_timing)

    def test_rejected_payload_reports_no_phase_or_job(self):
        self.assertEqual(self.post(self.request)[0], 400)
        self.assertIsNone(self.last_timing)
        self.run_job.assert_not_called()


if __name__ == "__main__":
    unittest.main()
