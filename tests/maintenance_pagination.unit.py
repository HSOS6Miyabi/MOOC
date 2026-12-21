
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
    def fixture(self, history=False):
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
            original_backups = module.backups
            module.backups = lambda: [
                {"id": f"backup-{i}", "valid": i != 0, "bytes": i + 1}
                for i in range(125)
            ]
            module.jobs = lambda: [
                {"id": f"job-{i}", "status": "running" if i == 95 else "planned" if i == 96 else "ready"}
                for i in range(105)
            ]
            if history:
                module.backups = lambda: [
                    {"id": id, "created_at": t, "valid": valid, "bytes": 10 if valid else 0, **({} if valid else {"history_time_source":"directory_mtime"})}
                    for id, t, valid in [("before", "2040-06-14T23:59:59.999999Z", True),
                        ("start", "2040-06-15T08:00:00+0800", True), ("tie-a", "2040-06-15T12:00:00Z", True),
                        ("tie-b", "2040-06-15T12:00:00Z", True), ("bad", "2040-06-15T23:59:59.999999Z", False),
                        ("next", "2040-06-16T00:00:00Z", True), ("unknown", "2040-06-15T12:00:00", True)]
                ]
                module.jobs = lambda: [
                    {"id": id, "created_at": t, "kind": kind, "status": status}
                    for id, t, kind, status in [("active-outside", "2040-06-16T01:00:00Z", "backup", "running"),
                        ("plan-outside", "2040-06-14T12:00:00Z", "backup", "planned"),
                        ("success", "2040-06-15T00:00:00Z", "backup", "completed"),
                        ("failure", "2040-06-15T23:59:59Z", "restore", "failed"),
                        ("next", "2040-06-16T00:00:00Z", "restore", "failed")]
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
                    query.standalone_state = module.standalone_history_state
                    def broken_manifest():
                        directory = module.ROOT / "backups" / ("a" * 32)
                        directory.mkdir(parents=True)
                        (directory / "manifest.json").write_text("{", encoding="utf8")
                        os.utime(directory, (2223334444, 2223334444))
                        summary = original_backups()[0]
                        return summary, module.history_utc_time(summary), module.history_matches(summary, (None,None))
                    query.broken_manifest = broken_manifest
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

    def test_compound_history_dates_filter_before_pagination(self):
        with self.fixture(history=True) as get:
            status, default = get()
            self.assertEqual(status, 200)
            self.assertEqual(default["backup_total"], 7)
            self.assertEqual(default["history_filter_version"], 1)
            self.assertEqual(default["history_filters"], {})
            self.assertNotIn("history_utc_timestamp", default["backups"][0])
            standalone = get.standalone_state()
            self.assertEqual(standalone["backup_total"], default["backup_total"])
            self.assertEqual({row["id"]:row["history_utc_timestamp"] for row in standalone["backups"]}["start"], "2040-06-15T00:00:00.000000+00:00")
            self.assertIsNone({row["id"]:row["history_utc_timestamp"] for row in standalone["backups"]}["unknown"])
            self.assertIsNone({row["id"]:row["history_utc_timestamp"] for row in standalone["backups"]}["bad"])
            summary, utc_time, remains_visible = get.broken_manifest()
            self.assertFalse(summary["valid"])
            self.assertEqual(summary["history_time_source"], "directory_mtime")
            self.assertIsNone(utc_time)
            self.assertTrue(remains_visible)
            self.assertIn("unknown", [row["id"] for row in default["backups"]])
            filters = "?backup_date_from=2040-06-15&backup_date_to=2040-06-15&backup_status=available&backup_page_size=2&job_date_from=2040-06-15&job_date_to=2040-06-15&job_kind=restore&job_status=failed"
            status, first = get(filters)
            self.assertEqual(status, 200)
            self.assertEqual((first["backup_total"], first["job_total"]), (3, 1))
            self.assertEqual(first["history_filters"], {"backup_date_from":"2040-06-15","backup_date_to":"2040-06-15","backup_status":"available","job_date_from":"2040-06-15","job_date_to":"2040-06-15","job_kind":"restore","job_status":"failed"})
            self.assertEqual([row["id"] for row in first["backups"]], ["tie-b", "tie-a"])
            self.assertEqual([row["id"] for row in first["jobs"]], ["failure"])
            self.assertEqual([row["id"] for row in get(filters + "&backup_page=2")[1]["backups"]], ["start"])
            for key in ("metrics", "active", "plan", "schedule"):
                self.assertEqual(first[key], default[key])
            status, invalid = get("?backup_date_from=2040-06-15&backup_date_to=2040-06-15&backup_status=invalid")
            self.assertEqual(status, 200)
            self.assertEqual(invalid["backups"], [])
            self.assertEqual(invalid["backup_total"], 0)
            self.assertEqual([row["id"] for row in get("?backup_status=invalid")[1]["backups"]], ["bad"])
            self.assertEqual(get("?backup_date_to=2040-06-15")[1]["backup_total"], 4)
            self.assertEqual(get("?backup_date_from=2040-06-15")[1]["backup_total"], 4)
            self.assertEqual(get("?job_date_from=2040-06-15&job_date_to=2040-06-15")[1]["job_total"], 2)
            for bad in ("?backup_date_from=2040-06-16&backup_date_to=2040-06-15", "?job_date_from=2040-02-30",
                        "?job_date_from=20400615", "?backup_status=other", "?job_kind=other", "?job_status=other",
                        "?job_date_from=2040-06-15&job_date_from=2040-06-16"):
                with self.subTest(bad=bad):
                    self.assertEqual(get(bad)[0], 400)
            self.assertEqual(get(filters, token="")[0], 403)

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
