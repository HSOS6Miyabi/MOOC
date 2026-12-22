"""Exercise the administrator workspace and the independent maintenance service together."""
import base64
import datetime
import json
import os
import pathlib
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
PASSWORD = "maintenance-integration-test-only"
TOKEN = "independent-service-test-token-0123456789abcdef"
ADMIN_TOKEN = "maintenance-main-integration-admin-token-2026"
DB_PASSWORD = "maintenance-main-test-db"
API = "http://127.0.0.1:18312"
SERVICE = "http://127.0.0.1:18311"


def main():
    binary = pathlib.Path(os.environ["SMARTCOURSE_MAINTENANCE_API_BINARY"]).resolve()
    with tempfile.TemporaryDirectory(prefix="smartcourse-maintenance-main-") as directory:
        root = pathlib.Path(directory)
        root.chmod(0o755)
        source = root / "source"
        source.mkdir()
        project = "maintmain" + uuid.uuid4().hex[:10]
        env = dict(os.environ, POSTGRES_PASSWORD=DB_PASSWORD, MAINTENANCE_PASSWORD=PASSWORD,
                   MAINTENANCE_API_TOKEN=TOKEN, MAINTENANCE_ROOT=str(root / "backup"),
                   MAINTENANCE_SOURCE_STORAGE=str(source), MAINTENANCE_PORT="18311")
        # Do not let fixture liveness open a client in the DB under the exclusive
        # backup check. Verify the target's Timescale extension separately below.
        readiness = root / "compose.fixture-health.yaml"
        readiness.write_text("""services:
  postgres:
    healthcheck:
      test:
        - CMD-SHELL
        - >-
          pg_isready -h 127.0.0.1 -U "$$POSTGRES_USER" -d postgres &&
          psql -XwAt -U "$$POSTGRES_USER" -d postgres -c 'SELECT 1'
""", encoding="utf-8")
        command = ["docker", "compose", "-p", project, "-f", str(ROOT / "compose.yaml"),
                   "-f", str(ROOT / "compose.maintenance.yaml"), "-f", str(readiness)]
        proc = None
        log = root / "api.log"
        sessions = {role: uuid.uuid4().hex for role in ("admin", "teacher", "student")}
        actor = None

        def compose(*args, **kwargs):
            return subprocess.run([*command, *args], env=env, check=True, text=True, **kwargs)

        def sql(statement, database="smartcourse"):
            return compose("exec", "-T", "postgres", "psql", "-U", "smartcourse", "-d", database,
                           "-v", "ON_ERROR_STOP=1", "-Atq", input=statement, capture_output=True).stdout.strip()

        def source_clients():
            # The observing connection must not contribute to the source count.
            return int(sql("""SELECT count(*) FROM pg_stat_activity
                              WHERE datname='smartcourse' AND backend_type='client backend'""",
                           database="postgres"))

        def http(url, method="GET", body=None, headers=None, expected=200):
            hdr = dict(headers or {})
            if body is not None:
                hdr["Content-Type"] = "application/json"
            req = urllib.request.Request(url, method=method, headers=hdr,
                                         data=json.dumps(body).encode() if body is not None else None)
            try:
                response = urllib.request.urlopen(req, timeout=20)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                data = response.read()
                assert response.status == expected, (method, url, response.status, expected, data)
                return json.loads(data) if response.headers.get_content_type() == "application/json" else data

        def independent(path="/api/state", method="GET", body=None, expected=200):
            return http(SERVICE + path, method, body, {
                "Authorization": "Basic " + base64.b64encode(("maintenance:" + PASSWORD).encode()).decode(),
                "X-Maintenance-Request": "1"}, expected)

        def internal(path="/internal/state", method="GET", body=None, expected=200, token=TOKEN):
            return http(SERVICE + path, method, body,
                        {"X-Maintenance-Token": token, "X-Maintenance-Request": "1"}, expected)

        def api(path, method="GET", body=None, role="admin", expected=200):
            headers = {"Origin": API}
            if role is not None:
                headers["Cookie"] = "smartcourse_session=" + sessions[role]
            return http(API + "/api/v1/admin/maintenance" + path, method, body, headers, expected)

        def wait_until(callback, timeout=90):
            until = time.monotonic() + timeout
            while time.monotonic() < until:
                try:
                    value = callback()
                    if value:
                        return value
                except (OSError, urllib.error.URLError):
                    pass
                time.sleep(1)
            raise AssertionError("condition not met before timeout")

        def wait_job(identifier):
            def terminal():
                return next((j for j in independent()["jobs"] if j["id"] == identifier
                             and j["status"] not in ("running", "planned")), None)
            return wait_until(terminal, 180)

        def start_api():
            nonlocal proc
            values = dict(os.environ, DATABASE_URL=f"postgres://smartcourse:{DB_PASSWORD}@127.0.0.1:15432/smartcourse",
                          ADMIN_TOKEN=ADMIN_TOKEN, ADMIN_MFA_REQUIRED="false", PUBLIC_URL=API,
                          BIND_ADDRESS="127.0.0.1:18312", STORAGE_PATH=str(source), RUST_LOG="warn",
                          MAINTENANCE_API_TOKEN=TOKEN, MAINTENANCE_INTERNAL_URL=SERVICE, MAINTENANCE_URL=SERVICE)
            with log.open("ab") as output:
                proc = subprocess.Popen([str(binary)], cwd=ROOT, env=values, stdout=output, stderr=output)
            wait_until(lambda: http(API + "/api/v1/health"))

        def stop_api():
            nonlocal proc
            if proc:
                proc.terminate()
                try:
                    proc.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()
                proc = None

        try:
            compose("up", "-d", "--build", "maintenance")
            assert sql("SELECT 1 FROM pg_extension WHERE extname='timescaledb'") == "1"
            wait_until(lambda: independent())
            start_api()
            actor = sql("SELECT id FROM users WHERE username='admin'")
            for role in ("teacher", "student"):
                sql(f"INSERT INTO users(id,username,display_name,platform_role) VALUES(gen_random_uuid(),'backup-{role}','Backup {role}','{role}')")
            for role, token in sessions.items():
                name = "admin" if role == "admin" else "backup-" + role
                sql(f"INSERT INTO sessions(token,user_id,expires_at) SELECT '{token}',id,now()+interval '1 hour' FROM users WHERE username='{name}'")
            api("/state", role=None, expected=401)
            for role in ("teacher", "student"):
                api("/state", role=role, expected=403)
                api("/backup", "POST", {"scope": "database"}, role=role, expected=403)
                api("/schedule", "PATCH", {"enabled":False,"frequency":"daily","time":"02:00","timezone":"UTC","weekday":0,"revision":"0"}, role=role, expected=403)
                api("/plan/cancel", "POST", {"id":"unknown"}, role=role, expected=403)
            internal(token="invalid", expected=403)
            independent("/internal/state", expected=403)
            internal("/api/state", expected=401)
            internal("/internal/restore", "POST", {"actor":actor}, expected=404)
            internal("/internal/plan/execute", "POST", {"actor":actor}, expected=404)
            info = api("/state")
            assert info["connected"] and info["configured"] and TOKEN not in json.dumps(info) and PASSWORD not in json.dumps(info)
            assert info["state"]["metrics"]["backup_count"] == 0
            job = api("/backup", "POST", {"scope":"database"})
            assert job["source"] == "main" and job["requested_by"] == actor
            assert wait_job(job["id"])["status"] == "completed"
            assert any(b["id"] == job["id"] for b in api("/state")["state"]["backups"])
            assert any(b["id"] == job["id"] for b in independent()["backups"])
            print("PASS administrator-only backup creation, history, credential isolation and shared state")
            initial = api("/state")["state"]["schedule"]
            values = {"enabled":True,"frequency":"weekly","time":"03:30","timezone":"Asia/Shanghai",
                      "weekday":2,"revision":initial["revision"]}
            api("/schedule", "PATCH", dict(values, timezone="invalid/timezone"), expected=400)
            saved = api("/schedule", "PATCH", values)
            assert saved["enabled"] and saved["timezone"] == "Asia/Shanghai"
            assert independent()["schedule"]["revision"] == saved["revision"]
            api("/schedule", "PATCH", values, expected=400)
            disabled = independent("/api/schedule", "POST", dict(values, enabled=False, revision=saved["revision"]))
            assert api("/state")["state"]["schedule"]["revision"] == disabled["revision"]
            plan = api("/backup", "POST", {"scope":"full"})
            assert plan["status"] == "planned"
            assert independent()["plan"]["id"] == plan["id"]
            api("/backup", "POST", {"scope":"full"}, expected=400)
            independent("/api/plan/execute", "POST", {"id":plan["id"],"confirm":"FULL_BACKUP"}, expected=400)
            assert independent()["plan"]["id"] == plan["id"]
            api("/plan/cancel", "POST", {"id":"unknown"}, expected=400)
            assert api("/plan/cancel", "POST", {"id":plan["id"]})["status"] == "cancelled"
            print("PASS concurrent schedule revisions, full backup request, active source rejection and cancellation")
            if os.environ.get("SMARTCOURSE_PLAYWRIGHT_PACKAGE"):
                subprocess.run(["node", str(ROOT / "tests/maintenance_main_browser.cjs")], check=True, cwd=ROOT,
                               env=dict(os.environ, MAINTENANCE_TEST_SESSION=sessions["admin"],
                                        MAINTENANCE_TEST_PASSWORD=PASSWORD, MAINTENANCE_TEST_ORIGIN=API,
                                        MAINTENANCE_TEST_SERVICE=SERVICE))
            # Exercise a real scheduled backup after restarting the service with an overdue plan.
            current = independent()["schedule"]
            scheduled = api("/schedule", "PATCH", {"enabled":True,"frequency":"daily","time":"02:00",
                                                    "timezone":"UTC","weekday":0,"revision":current["revision"]})
            compose("stop", "maintenance")
            compose("run", "--rm", "--no-deps", "--entrypoint", "/usr/bin/python3", "maintenance", "-c",
                    "import json, pathlib, datetime; p=pathlib.Path('/backups/schedule.json'); "
                    "s=json.loads(p.read_text()); s['next_run_at']=(datetime.datetime.now(datetime.timezone.utc)"
                    "-datetime.timedelta(days=2)).isoformat(); p.write_text(json.dumps(s))")
            assert not api("/state")["connected"]
            api("/backup", "POST", {"scope":"database"}, expected=503)
            compose("up", "-d", "maintenance")
            wait_until(lambda: independent())
            def scheduled_result():
                return next((j for j in independent()["jobs"] if j["source"] == "scheduled" and j["status"] != "running"), None)
            completed = wait_until(scheduled_result, 180)
            assert completed["status"] == "completed" and completed["components"] == ["database"]
            schedule = independent()["schedule"]
            assert schedule["last_job_id"] == completed["id"] and schedule["revision"] == scheduled["revision"]
            assert datetime.datetime.fromisoformat(schedule["next_run_at"]) > datetime.datetime.now(datetime.timezone.utc)
            compose("restart", "maintenance")
            wait_until(lambda: independent())
            time.sleep(6)
            assert len([j for j in independent()["jobs"] if j["source"] == "scheduled"]) == 1
            assert api("/state")["connected"]
            api("/schedule", "PATCH", {"enabled":False,"frequency":"daily","time":"02:00","timezone":"UTC",
                                        "weekday":0,"revision":schedule["revision"]})
            print("PASS scheduled database backup, restart catch-up, no duplicate execution and disconnected API")
            plan = api("/backup", "POST", {"scope":"full"})
            stop_api()
            wait_until(lambda: source_clients() == 0, timeout=15)
            # An ordinary external client must still block exactly this plan.
            client = subprocess.Popen(
                [*command, "exec", "-T", "postgres", "psql", "-XwAt", "-U", "smartcourse",
                 "-d", "smartcourse"],
                env=env, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            )
            try:
                wait_until(lambda: source_clients() == 1, timeout=10)
                blocked = independent("/api/plan/execute", "POST",
                                      {"id":plan["id"],"confirm":"FULL_BACKUP"}, expected=400)
                assert blocked.get("error") == "完整备份需要先停止 API 和所有 Worker；检测到数据库仍有其他连接。"
                assert independent()["plan"]["id"] == plan["id"]
            finally:
                client.stdin.close()
                client.wait(timeout=15)
            assert client.returncode == 0
            wait_until(lambda: source_clients() == 0, timeout=15)
            print("PASS full backup refused an ordinary connected client and retained the same plan")
            executed = independent("/api/plan/execute", "POST", {"id":plan["id"],"confirm":"FULL_BACKUP"}, expected=202)
            assert executed["id"] == plan["id"]
            final = wait_job(plan["id"])
            if final["status"] != "completed":
                # Failure evidence only: never print job identifiers, bodies, paths or connection data.
                status = final.get("status")
                phase = final.get("phase")
                progress = final.get("progress")
                error = final.get("error")
                categories = {
                    "完整备份需要先停止 API 和所有 Worker；检测到数据库仍有其他连接。": "database_busy_before",
                    "备份期间检测到其他数据库连接，请停止所有应用服务后重新备份。": "database_busy_during",
                    "pg_dump 执行失败，请检查数据库连接和维护服务日志。": "database_dump",
                    "文件引用了不存在的对象存储提供商。": "object_provider_missing",
                    "对象存储文件备份失败，请检查提供商连接及文件状态。": "object_backup",
                    "备份完整性校验失败。": "integrity",
                    "源文件不可用。": "source_unavailable",
                    "维护服务中断，请重新执行。": "service_interrupted",
                    "维护操作失败，请检查服务日志。": "unclassified_maintenance",
                }
                print("FULL_BACKUP_FAILURE " + json.dumps({
                    "status": status if status in ("failed", "cancelled", "running", "planned", "completed") else "unknown",
                    "phase": phase if phase in ("prepare", "database", "local", "objects", "verify", "failed", "cancelled", "complete", "awaiting_maintenance") else "unknown",
                    "progress": progress if type(progress) is int and 0 <= progress <= 100 else None,
                    "error_type": categories.get(error, "other") if isinstance(error, str) else "missing",
                }), flush=True)
            assert final["status"] == "completed"
            start_api()
            assert any(b["id"] == plan["id"] and set(b["components"]) == {"database","local","objects"}
                       for b in api("/state")["state"]["backups"])
            assert int(sql("SELECT count(*) FROM audit_log WHERE action LIKE 'admin_maintenance_%'")) >= 7
            print("PASS main-site full backup request survives application shutdown and is executed by the independent console")
        finally:
            stop_api()
            output = ROOT / "tests/.local/backup-restore-validation"
            output.mkdir(parents=True, exist_ok=True)
            if log.exists():
                (output / "maintenance-main-api.log").write_bytes(log.read_bytes())
            subprocess.run([*command, "logs", "--no-color", "maintenance"], env=env, check=False)
            subprocess.run([*command, "down", "-v", "--remove-orphans"], env=env, check=False)
            if (root / "backup").exists():
                subprocess.run(["sudo", "chown", "-R", f"{os.getuid()}:{os.getgid()}", str(root / "backup")], check=True)


if __name__ == "__main__":
    main()
