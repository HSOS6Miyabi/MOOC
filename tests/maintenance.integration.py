"""Exercise the independent maintenance console with real PostgreSQL and S3."""
import base64
import json
import os
import pathlib
import re
import subprocess
import tempfile
import time
import urllib.error
import urllib.request
import uuid

ROOT = pathlib.Path(__file__).resolve().parents[1]
PASSWORD = "maintenance-integration-test-only"
COMPONENTS = ["database", "local", "objects"]
MINIO = "ghcr.io/coollabsio/minio@sha256:a4938f37f1be1841b8e7b627ad0207b265345fd0d063e42d7410c78af0e63e68"


def run(*args, **kwargs):
    return subprocess.run(args, check=True, text=True, **kwargs)


def main():
    with tempfile.TemporaryDirectory(prefix="smartcourse-maintenance-") as directory:
        root = pathlib.Path(directory)
        root.chmod(0o755)
        source = root / "source"
        source.mkdir(mode=0o755)
        (source / "课程 文件.pdf").write_bytes(b"course file")
        (source / "preview.pdf").write_bytes(b"preview")
        (source / "pending.docx").write_bytes(b"pending original")
        project = "maint" + uuid.uuid4().hex[:12]
        env = dict(os.environ, POSTGRES_PASSWORD="maintenance-db-test-only",
                   MAINTENANCE_PASSWORD=PASSWORD, MAINTENANCE_ROOT=str(root / "backup"),
                   MAINTENANCE_SOURCE_STORAGE=str(source), MAINTENANCE_PORT="18310")
        # The production readiness probe itself uses a short-lived target-DB
        # client. Keep its exact extension readiness gate until maintenance starts.
        # Only this isolated fixture switches subsequent health probes to the
        # maintenance database so the target's offline precondition is deterministic.
        compose_source = (ROOT / "compose.yaml").read_text()
        probe = re.search(r'pg_isready -U "\$\$POSTGRES_USER" -d "\$\$POSTGRES_DB" &&\s+test "\$\$\(psql -XwAt -U "\$\$POSTGRES_USER" -d "\$\$POSTGRES_DB" -c "SELECT 1 FROM pg_extension WHERE extname=\'timescaledb\'"\)" = 1', compose_source)
        assert probe is not None, "fixture must retain the current production readiness command"
        marker = "/tmp/smartcourse-maintenance-fixture-offline"
        health = f'if test -f {marker}; then pg_isready -U "$$POSTGRES_USER" -d postgres; else {probe.group(0)}; fi'
        override = root / "fixture-health.json"
        override.write_text(json.dumps({"services":{"postgres":{"healthcheck":{"test":["CMD-SHELL",health]}}}}))
        compose_args = ["docker", "compose", "-p", project, "-f", str(ROOT / "compose.yaml"),
                        "-f", str(ROOT / "compose.maintenance.yaml"), "-f", str(override)]
        def compose(*args, **kwargs):
            return run(*compose_args, *args, env=env, **kwargs)
        def sql(statement, database="smartcourse"):
            return compose("exec", "-T", "postgres", "psql", "-U", "smartcourse", "-d", database,
                           "-v", "ON_ERROR_STOP=1", "-Atq", input=statement, capture_output=True).stdout.strip()
        def request(path, body=None, expected=200, authenticated=True, guard=True):
            headers = {}
            if authenticated:
                headers["Authorization"] = "Basic " + base64.b64encode(("maintenance:" + PASSWORD).encode()).decode()
            if body is not None:
                headers["Content-Type"] = "application/json"
                if guard:
                    headers["X-Maintenance-Request"] = "1"
            req = urllib.request.Request("http://127.0.0.1:18310" + path, headers=headers,
                                         data=json.dumps(body).encode() if body is not None else None)
            try:
                response = urllib.request.urlopen(req, timeout=15)
            except urllib.error.HTTPError as error:
                response = error
            with response:
                data = response.read()
                assert response.status == expected, (response.status, expected, data)
                return json.loads(data) if response.headers.get_content_type() == "application/json" else data
        def wait_job(job):
            for _ in range(180):
                state = request("/api/state")
                record = next(j for j in state["jobs"] if j["id"] == job["id"])
                if record["status"] != "running":
                    return record
                time.sleep(1)
            raise AssertionError("job did not finish")
        def start(kind, components, **extra):
            return wait_job(request("/api/jobs", dict(kind=kind, components=components, **extra), expected=202))
        def read_backup_file(path):
            return compose("exec", "-T", "maintenance", "cat", "/backups/" + path,
                           capture_output=True).stdout
        provider, user, asset, remote, pending, derived = [str(uuid.uuid4()) for _ in range(6)]
        container = project + "-s3"
        try:
            compose("up", "-d", "--build", "maintenance")
            for _ in range(90):
                try:
                    request("/api/state")
                    break
                except (OSError, urllib.error.URLError):
                    time.sleep(1)
            else:
                raise AssertionError("maintenance did not start")
            for migration in sorted((ROOT / "backend/migrations").glob("*.sql")):
                sql(migration.read_text())
            run("docker", "run", "-d", "--name", container, "--network", project + "_default",
                "-e", "MINIO_ROOT_USER=maintenance", "-e", "MINIO_ROOT_PASSWORD=maintenance-s3-test-only",
                MINIO, "server", "/data")
            compose("exec", "-T", "maintenance", "/usr/bin/python3", "-c", """
import boto3, time
from botocore.config import Config
s=boto3.client('s3',endpoint_url='http://""" + container + """:9000',region_name='us-east-1',
 aws_access_key_id='maintenance',aws_secret_access_key='maintenance-s3-test-only',
 config=Config(signature_version='s3v4',s3={'addressing_style':'path'}))
for i in range(60):
    try:
        s.list_buckets()
        break
    except Exception:
        time.sleep(1)
else:
    raise RuntimeError('S3 service did not start')
s.create_bucket(Bucket='course-files')
s.put_object(Bucket='course-files', Key='prefix/remote.avif', Body=b'object content')
""")
            sql(f"""
                INSERT INTO users(id,username,display_name,platform_role) VALUES ('{user}','maintenance-test','Test user','teacher');
                INSERT INTO sessions(token,user_id,expires_at) VALUES ('test-session','{user}',now()+interval '1 day');
                INSERT INTO system_settings(key,value) VALUES ('smtp','{{"enabled":true}}'::jsonb);
                INSERT INTO user_notifications(user_id,event_key,kind,title,body,email_status,email_lease) VALUES
                    ('{user}','maintenance-mail-pending','announcement','Pending','Test','pending',NULL),
                    ('{user}','maintenance-mail-sending','announcement','Sending','Test','sending',gen_random_uuid()),
                    ('{user}','maintenance-mail-sent','announcement','Sent','Test','sent',NULL);
                INSERT INTO storage_providers(id,name,endpoint,bucket,region,key_prefix,access_key,secret_key)
                    VALUES ('{provider}','S3','http://{container}:9000','course-files','us-east-1','prefix','maintenance','maintenance-s3-test-only');
                UPDATE storage_default SET provider_id='{provider}';
                UPDATE scheduled_tasks SET run_requested=true WHERE task_key='learning_insights';
                INSERT INTO assets(id,owner_id,name,path,media_type,size,preview_path) VALUES
                    ('{asset}','{user}','课程 文件.pdf','课程 文件.pdf','application/pdf',11,'preview.pdf'),
                    ('{remote}','{user}','remote.avif','s3/{provider}/remote.avif','image/avif',14,NULL);
                INSERT INTO assets(id,owner_id,name,path,media_type,size,state) VALUES
                    ('{pending}','{user}','pending.docx','pending.docx','application/vnd.openxmlformats-officedocument.wordprocessingml.document',16,'processing'),
                    ('{derived}','{user}','output.mp4','output.mp4','video/mp4',0,'processing');
            """)
            request("/api/state", expected=401, authenticated=False)
            request("/api/jobs", {"kind":"backup","components":COMPONENTS}, expected=403, guard=False)
            assert b"RESTORE" in request("/")
            # The service was already started through the original health gate.
            # The marker applies only to this disposable Compose project.
            compose("exec", "-T", "postgres", "touch", marker)
            def wait_target_idle():
                for _ in range(30):
                    # Observe from postgres so this check does not create a target client.
                    if sql("SELECT count(*) FROM pg_stat_activity WHERE datname='smartcourse' AND backend_type='client backend'", "postgres") == "0":
                        return
                    time.sleep(0.05)
                raise AssertionError("fixture target database did not become idle")
            wait_target_idle()
            # A legitimate application client must still be rejected by the real
            # unchanged maintenance service, not merely by an imitation SQL query.
            client = subprocess.Popen([*compose_args, "exec", "-T", "postgres", "psql", "-XwAtq",
                                       "-U", "smartcourse", "-d", "smartcourse", "-v", "ON_ERROR_STOP=1"],
                                      env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                      stderr=subprocess.PIPE, text=True, bufsize=1)
            try:
                client.stdin.write("SELECT 1;\n")
                client.stdin.flush()
                assert client.stdout.readline().strip() == "1"
                blocked = start("backup", COMPONENTS)
                assert blocked["status"] == "failed" and "检测到数据库仍有其他连接" in blocked["error"], blocked
                assert not any(b["id"] == blocked["id"] for b in request("/api/state")["backups"])
                print("PASS real full backup rejects a held normal target database client")
            finally:
                if client.poll() is None:
                    client.stdin.write("\\q\n")
                    client.stdin.flush()
                    client.wait(timeout=10)
            wait_target_idle()
            backup = start("backup", COMPONENTS)
            assert backup["status"] == "completed", backup
            bid = backup["id"]
            history = request("/api/state")["backups"]
            assert any(b["id"] == bid and b["file_count"] == 5 for b in history), history
            request("/api/jobs", {"kind":"restore","components":["local"],"backup_id":"../bad","confirm":"RESTORE"}, expected=400)
            request("/api/jobs", {"kind":"restore","components":["local"],"backup_id":bid,"confirm":"wrong"}, expected=400)
            partial = start("restore", ["local"], backup_id=bid, confirm="RESTORE")
            assert partial["status"] == "completed" and partial.get("database") is None, partial
            assert read_backup_file(partial["storage"] + "/课程 文件.pdf") == "course file"
            assert read_backup_file(partial["storage"] + "/pending.docx") == "pending original"
            full = start("restore", COMPONENTS, backup_id=bid, confirm="RESTORE")
            assert full["status"] == "completed", full
            assert sql(f"SELECT path FROM assets WHERE id='{remote}'", full["database"]) == "restored-s3/" + provider + "/remote.avif"
            assert read_backup_file(full["storage"] + "/restored-s3/" + provider + "/remote.avif") == "object content"
            assert sql("SELECT count(*) FROM sessions", full["database"]) == "0"
            assert sql("SELECT value->>'enabled' FROM system_settings WHERE key='smtp'", full["database"]) == "false"
            assert sql("SELECT count(*) FROM user_notifications WHERE email_status='skipped' AND email_lease IS NULL", full["database"]) == "2"
            assert sql("SELECT count(*) FROM user_notifications WHERE email_status='sent'", full["database"]) == "1"
            assert sql("SELECT count(*) FROM storage_providers", full["database"]) == "0"
            assert sql("SELECT paused FROM job_scheduling WHERE kind='*'", full["database"]) == "t"
            assert sql("SELECT bool_and(NOT enabled AND NOT run_requested) FROM scheduled_tasks WHERE manageable", full["database"]) == "t"
            assert sql("SELECT bool_and(enabled) FROM scheduled_tasks WHERE NOT manageable", full["database"]) == "t"
            assert sql(f"SELECT count(*) FROM assets WHERE id IN ('{pending}','{derived}') AND state='failed'", full["database"]) == "2"
            assert sql(f"SELECT path FROM assets WHERE id='{remote}'") == "s3/" + provider + "/remote.avif"
            assert sql("SELECT count(*) FROM sessions") == "1"
            assert sql("SELECT enabled AND run_requested FROM scheduled_tasks WHERE task_key='learning_insights'") == "t"
            assert sql("SELECT value->>'enabled' FROM system_settings WHERE key='smtp'") == "true"
            assert sql("SELECT count(*) FROM user_notifications WHERE email_status IN ('pending','sending')") == "2"
            assert sql("SELECT count(*) FROM user_notifications WHERE email_status='sending' AND email_lease IS NOT NULL") == "1"
            if os.environ.get("SMARTCOURSE_PLAYWRIGHT_PACKAGE"):
                run("node", str(ROOT / "tests/maintenance_browser.cjs"), cwd=ROOT)
            online = start("backup", ["database"])
            assert online["status"] == "completed", online
            request("/api/jobs", {"kind":"restore","components":["objects"],"backup_id":online["id"],"confirm":"RESTORE"}, expected=400)
            compose("exec", "-T", "maintenance", "/usr/bin/python3", "-c",
                    "from pathlib import Path; Path('/backups/backups/" + bid + "/storage/preview.pdf').write_bytes(b'corrupt')")
            corrupted = start("restore", ["local"], backup_id=bid, confirm="RESTORE")
            assert corrupted["status"] == "failed", corrupted
            # Completed outputs remain available even if the process stops before
            # persisting the final task state; abandoned staging files are removed.
            bad_id, unfinished_id = uuid.uuid4().hex, uuid.uuid4().hex
            compose("exec", "-T", "maintenance", "/usr/bin/python3", "-c", """
import json
from pathlib import Path
root=Path('/backups')
for identifier in (""" + repr(full["id"]) + "," + repr(online["id"]) + """):
    path=root/'jobs'/(identifier+'.json')
    job=json.loads(path.read_text())
    job.update(status='running',progress=90,phase='verify')
    path.write_text(json.dumps(job))
path=root/'jobs'/(""" + repr(unfinished_id) + """+'.json')
job=json.loads((root/'jobs'/(""" + repr(online["id"]) + """+'.json')).read_text())
job.update(id=""" + repr(unfinished_id) + """,status='running',phase='database')
path.write_text(json.dumps(job))
partial=root/'backups'/(""" + repr(unfinished_id) + """+'.partial')
partial.mkdir()
(partial/'database.dump').write_bytes(b'incomplete')
invalid=root/'backups'/""" + repr(bad_id) + """
invalid.mkdir()
(invalid/'manifest.json').write_text('{}')
""")
            compose("restart", "maintenance")
            for _ in range(60):
                try:
                    recovered = request("/api/state")
                    break
                except (OSError, urllib.error.URLError):
                    time.sleep(1)
            else:
                raise AssertionError("maintenance did not restart")
            records = {j["id"]: j for j in recovered["jobs"]}
            assert records[full["id"]]["status"] == "completed" and records[full["id"]]["database"] == full["database"]
            assert records[online["id"]]["status"] == "completed"
            assert records[unfinished_id]["status"] == "failed"
            compose("exec", "-T", "maintenance", "test", "!", "-d", "/backups/backups/" + unfinished_id + ".partial")
            assert any(b["id"] == bad_id and b["valid"] is False for b in recovered["backups"])
            assert any(b["id"] == online["id"] and b["valid"] is True for b in recovered["backups"])
            request("/api/jobs", {"kind":"restore","components":["database"],"backup_id":bad_id,"confirm":"RESTORE"}, expected=400)
            assert sql("SELECT count(*) FROM users", full["database"]) == "1"
            print("PASS maintenance authentication, backup history, local and S3 restore, source isolation, selective recovery, corruption detection, and interrupted task reconciliation")
        finally:
            subprocess.run(["docker", "rm", "-f", container], capture_output=True)
            subprocess.run([*compose_args, "logs", "--no-color", "maintenance"], env=env)
            subprocess.run([*compose_args, "down", "-v", "--remove-orphans"], env=env)
            # The console deliberately creates a private directory owned by UID 10001.
            if (root / "backup").exists():
                run("sudo", "chown", "-R", str(os.getuid()) + ":" + str(os.getgid()), str(root / "backup"))


if __name__ == "__main__":
    main()
