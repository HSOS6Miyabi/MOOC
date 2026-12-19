
"""Exercise maintenance history pagination over the actual authenticated loopback handler."""
import contextlib
import http.client
import http.server
import importlib.util
import json
import os
from pathlib import Path
import tempfile
import threading
import unittest

TOKEN = "synthetic-pager-fixture"
SCRIPT = Path(__file__).resolve().parents[1] / "deploy" / "maintenance" / "server.py"


class MaintenancePaginationTest(unittest.TestCase):
    @contextlib.contextmanager
    def fixture(self):
        with tempfile.TemporaryDirectory(prefix="sc-maintenance-pager-") as temporary:
            env_key = "MAINTENANCE_ROOT"
            previous = os.environ.get(env_key)
            os.environ[env_key] = temporary
            try:
                spec = importlib.util.spec_from_file_location("maintenance_pager_fixture", SCRIPT)
                module = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(module)
            finally:
                if previous is None:
                    os.environ.pop(env_key, None)
                else:
                    os.environ[env_key] = previous
            module.backups = lambda: [
                {"id": f"backup-{i}", "valid": i != 0, "bytes": i + 1}
                for i in range(125)
            ]
            module.jobs = lambda: [
                {"id": f"job-{i}", "status": "running" if i == 95 else "planned" if i == 96 else "ready"}
                for i in range(105)
            ]
            module.schedule_config = lambda: {"enabled": False}
            module.Handler.log_message = lambda *_: None
            with http.server.ThreadingHTTPServer(("127.0.0.1", 0), module.Handler) as server:
                server.api_token = TOKEN
                thread = threading.Thread(target=server.serve_forever, daemon=True)
                thread.start()
                try:
                    def query(params="", token=TOKEN):
                        connection = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=4)
                        try:
                            headers = {"X-Maintenance-Token": token} if token else {}
                            connection.request("GET", "/internal/state" + params, headers=headers)
                            response = connection.getresponse()
                            return response.status, json.loads(response.read())
                        finally:
                            connection.close()
                    yield query
                finally:
                    server.shutdown()
                    thread.join(timeout=5)

    def test_defaults_and_separate_page_sizes(self):
        with self.fixture() as get:
            status, old = get()
            self.assertEqual(status, 200)
            self.assertEqual((len(old["backups"]), len(old["jobs"])), (20, 20))
            self.assertEqual((old["backup_page_size"], old["job_page_size"]), (20, 20))
            status, current = get("?backup_page=2&backup_page_size=30&job_page=3&job_page_size=50")
            self.assertEqual(status, 200)
            self.assertEqual([row["id"] for row in current["backups"]], [f"backup-{i}" for i in range(30, 60)])
            self.assertEqual([row["id"] for row in current["jobs"]], [f"job-{i}" for i in range(100, 105)])
            self.assertEqual((current["backup_page_size"], current["job_page_size"]), (30, 50))
            self.assertEqual((current["backup_total"], current["job_total"]), (125, 105))
            self.assertEqual(current["active"], [{"id": "job-95", "status": "running"}])
            self.assertEqual(current["plan"], {"id": "job-96", "status": "planned"})
            self.assertEqual(current["metrics"], old["metrics"])
            self.assertEqual(current["schedule"], old["schedule"])
            status, largest = get("?backup_page_size=100&job_page_size=100")
            self.assertEqual((status, len(largest["backups"]), len(largest["jobs"])), (200, 100, 100))

    def test_bad_values_and_authorization(self):
        with self.fixture() as get:
            for query in ("?backup_page_size=0", "?backup_page_size=101", "?job_page_size=-1",
                          "?job_page_size=x", "?backup_page=0"):
                with self.subTest(query=query):
                    self.assertEqual(get(query)[0], 400)
            self.assertEqual(get("?backup_page_size=30", token="")[0], 403)
            self.assertEqual(get("?backup_page_size=30", token="unrelated-fixture")[0], 403)


if __name__ == "__main__":
    unittest.main()

