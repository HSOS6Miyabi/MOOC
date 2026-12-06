"""Independent, authenticated backup and recovery console."""
import base64
import contextlib
import datetime
import fcntl
import hashlib
import hmac
import http.server
import json
import os
import pathlib
import re
import shutil
import subprocess
import threading
import uuid

HERE = pathlib.Path(__file__).resolve().parent
ROOT = pathlib.Path(os.environ.get("MAINTENANCE_ROOT", ".local/maintenance")).resolve()
SOURCE = pathlib.Path(os.environ.get("STORAGE_PATH", "storage")).resolve()
DATABASE = os.environ.get("PGDATABASE", "smartcourse")
IDENTIFIER = re.compile(r"^[a-f0-9]{32}$")
LOCK = threading.RLock()
COMPONENTS = {"database", "local", "objects"}
CHUNK = 1024 * 1024


class Problem(Exception):
    pass


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


def atomic_json(path, value):
    temp = path.with_suffix(".tmp")
    with temp.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    temp.replace(path)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def safe_path(root, key):
    parts = key.split("/")
    if not all(p and p not in (".", "..") and "\\" not in p and not any(ord(c) < 32 or ord(c) == 127 for c in p) for p in parts):
        raise Problem("备份包含不安全的文件路径。")
    result = root.joinpath(*parts)
    if root.resolve() not in result.resolve().parents:
        raise Problem("文件路径超出指定目录。")
    if any(p.is_symlink() for p in [result, *result.parents] if p != root.parent):
        raise Problem("文件路径包含符号链接。")
    return result


def digest(path):
    sha = hashlib.sha256()
    with path.open("rb") as stream:
        while block := stream.read(CHUNK):
            sha.update(block)
    return sha.hexdigest()


def copy_file(source, target):
    if not source.is_file() or source.is_symlink():
        raise Problem("源文件不可用。")
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as inp, target.open("xb") as out:
        shutil.copyfileobj(inp, out, CHUNK)
        out.flush()
        os.fsync(out.fileno())


def run(*args, database=DATABASE):
    env = os.environ.copy()
    env["PGDATABASE"] = database
    env["PGCONNECT_TIMEOUT"] = "10"
    result = subprocess.run(args, env=env, capture_output=True, timeout=12 * 3600)
    if result.returncode:
        # PostgreSQL diagnostics can include data or credentials. Keep them out of HTTP.
        print(f"{args[0]} failed with exit status {result.returncode}", flush=True)
        raise Problem(f"{args[0]} 执行失败，请检查数据库连接和维护服务日志。")
    return result.stdout


@contextlib.contextmanager
def db(database=DATABASE):
    import psycopg2
    conn = psycopg2.connect(dbname=database, connect_timeout=10, application_name="smartcourse-maintenance")
    try:
        yield conn
    finally:
        conn.close()


def idle_source():
    with db() as conn, conn.cursor() as cur:
        cur.execute("""SELECT count(*) FROM pg_stat_activity
                       WHERE datname=current_database() AND backend_type='client backend'
                       AND pid<>pg_backend_pid()""")
        if cur.fetchone()[0]:
            raise Problem("完整备份需要先停止 API 和所有 Worker；检测到数据库仍有其他连接。")


def save_job(job, **changes):
    with LOCK:
        updated = dict(job, **changes, updated_at=now())
        atomic_json(ROOT / "jobs" / (job["id"] + ".json"), updated)
        job.update(updated)


def jobs():
    with LOCK:
        return sorted((read_json(p) for p in (ROOT / "jobs").glob("*.json")),
                      key=lambda j: j["created_at"], reverse=True)


def backup_path(identifier):
    if not isinstance(identifier, str) or not IDENTIFIER.fullmatch(identifier):
        raise Problem("备份编号无效。")
    path = ROOT / "backups" / identifier
    if not path.is_dir() or path.is_symlink() or not (path / "manifest.json").is_file():
        raise Problem("没有找到已完成的备份。")
    return path


def load_manifest(path):
    try:
        data = read_json(safe_path(path, "manifest.json"))
        if not isinstance(data, dict) or data.get("format_version") != 2 or data.get("id") != path.name:
            raise ValueError("invalid backup identity")
        datetime.datetime.fromisoformat(data["created_at"])
        values = data["components"]
        if not isinstance(values, list) or set(values) not in ({"database"}, COMPONENTS):
            raise ValueError("invalid backup components")
        entries = data["files"]
        if not isinstance(entries, dict) or "database.dump" not in entries:
            raise ValueError("invalid file list")
        for key, entry in entries.items():
            component = "database" if key == "database.dump" else "local" if key.startswith("storage/") else "objects" if key.startswith("objects/") else None
            if component not in values or not isinstance(entry, dict):
                raise ValueError("invalid file entry")
            if type(entry.get("bytes")) is not int or entry["bytes"] < 0 or not re.fullmatch(r"[0-9a-f]{64}", entry["sha256"]):
                raise ValueError("invalid file checksum")
        if data["file_count"] != len(entries) or data["bytes"] != sum(v["bytes"] for v in entries.values()):
            raise ValueError("invalid file totals")
        return data
    except (OSError, ValueError, KeyError, TypeError, Problem):
        raise Problem("备份清单损坏或格式不受支持。") from None


def backups():
    output = []
    for path in (ROOT / "backups").iterdir():
        if IDENTIFIER.fullmatch(path.name) and path.is_dir() and not path.is_symlink():
            try:
                data = load_manifest(path)
                output.append({**{k: data[k] for k in ("id", "created_at", "components", "bytes", "file_count")}, "valid": True})
            except Problem as error:
                output.append({"id": path.name, "created_at": datetime.datetime.fromtimestamp(path.stat().st_mtime, datetime.timezone.utc).isoformat(),
                               "components": [], "bytes": 0, "file_count": 0, "valid": False, "error": str(error)})
    return sorted(output, key=lambda b: b["created_at"], reverse=True)


def object_client(provider):
    import boto3
    from botocore.config import Config
    return boto3.client("s3", endpoint_url=provider["endpoint"], region_name=provider["region"],
                        aws_access_key_id=provider["access_key"], aws_secret_access_key=provider["secret_key"],
                        aws_session_token=provider["session_token"] or None,
                        config=Config(signature_version="s3v4", connect_timeout=10, read_timeout=60,
                                      s3={"addressing_style": "path" if provider["path_style"] else "virtual"}))


def object_rows(conn):
    import psycopg2.extras
    with conn.cursor(cursor_factory=psycopg2.extras.RealDictCursor) as cur:
        cur.execute("SELECT * FROM storage_providers")
        providers = {str(p["id"]): p for p in cur.fetchall()}
        cur.execute("""SELECT DISTINCT path FROM (
                          SELECT path FROM assets WHERE (state='ready' OR size>0)
                          UNION SELECT preview_path AS path FROM assets WHERE preview_path IS NOT NULL
                       ) a WHERE path LIKE 's3/%'""")
        return providers, [r["path"] for r in cur.fetchall()]


def local_rows(conn):
    with conn.cursor() as cur:
        cur.execute("""SELECT path FROM assets WHERE (state='ready' OR size>0) AND path NOT LIKE 's3/%'
                       UNION SELECT preview_path FROM assets WHERE preview_path IS NOT NULL
                             AND preview_path NOT LIKE 's3/%'""")
        return [row[0] for row in cur.fetchall()]


def backup(job):
    selected = set(job["components"])
    full = selected == COMPONENTS
    partial = ROOT / "backups" / (job["id"] + ".partial")
    partial.mkdir(mode=0o700)
    try:
        if full:
            idle_source()
        save_job(job, phase="database", progress=5)
        with db() as conn:
            # pg_dump and the list of referenced files share one PostgreSQL snapshot.
            conn.set_session(isolation_level="REPEATABLE READ", readonly=True)
            with conn.cursor() as cur:
                cur.execute("SELECT pg_export_snapshot()")
                snapshot = cur.fetchone()[0]
            run("pg_dump", "--format=custom", "--no-owner", "--no-privileges",
                "--snapshot=" + snapshot, "--file=" + str(partial / "database.dump"))
            if full:
                save_job(job, phase="local", progress=20)
                local = local_rows(conn)
                providers, remote = object_rows(conn)
                # Copy only registered persistent files, never temporary workspaces.
                count = len(local) + len(remote)
                for i, key in enumerate(local):
                    copy_file(safe_path(SOURCE, key), safe_path(partial / "storage", key))
                    if i % 25 == 0:
                        save_job(job, progress=20 + int(65 * (i + 1) / max(1, count)))
                clients = {}
                for i, path in enumerate(remote):
                    _, provider_id, key = path.split("/", 2)
                    provider = providers.get(provider_id)
                    if provider is None:
                        raise Problem("文件引用了不存在的对象存储提供商。")
                    if provider_id not in clients:
                        clients[provider_id] = object_client(provider)
                    destination = safe_path(partial / "objects", provider_id + "/" + key)
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    object_key = "/".join(filter(None, (provider["key_prefix"], key)))
                    try:
                        clients[provider_id].download_file(provider["bucket"], object_key, str(destination))
                    except Exception as error:
                        print(f"Object download failed: {type(error).__name__}", flush=True)
                        raise Problem("对象存储文件备份失败，请检查提供商连接及文件状态。") from None
                    if i % 25 == 0:
                        save_job(job, phase="objects", progress=20 + int(65 * (len(local) + i + 1) / max(1, count)))
                # The maintenance console requires all application services to remain stopped.
                with conn.cursor() as cur:
                    cur.execute("SELECT pg_stat_clear_snapshot()")
                    cur.execute("""SELECT count(*) FROM pg_stat_activity WHERE datname=current_database()
                                 AND backend_type='client backend' AND pid<>pg_backend_pid()""")
                    if cur.fetchone()[0]:
                        raise Problem("备份期间检测到其他数据库连接，请停止所有应用服务后重新备份。")
        save_job(job, phase="verify", progress=90)
        run("pg_restore", "--list", str(partial / "database.dump"))
        entries = {}
        for path in sorted(partial.rglob("*")):
            if path.is_file():
                entries[path.relative_to(partial).as_posix()] = {"bytes": path.stat().st_size, "sha256": digest(path)}
        manifest = {"format_version": 2, "id": job["id"], "created_at": now(),
                    "components": sorted(selected), "files": entries,
                    "file_count": len(entries), "bytes": sum(v["bytes"] for v in entries.values())}
        atomic_json(partial / "manifest.json", manifest)
        partial.rename(ROOT / "backups" / job["id"])
    finally:
        if partial.exists():
            shutil.rmtree(partial)
    save_job(job, status="completed", phase="complete", progress=100)


def verify_backup(path, selected):
    manifest = load_manifest(path)
    if not selected <= set(manifest["components"]):
        raise Problem("备份格式无效或不包含选定的数据。")
    for key, entry in manifest["files"].items():
        component = "database" if key == "database.dump" else "local" if key.startswith("storage/") else "objects" if key.startswith("objects/") else None
        if component is None:
            raise Problem("备份清单包含未知文件类型。")
        if component in selected:
            f = safe_path(path, key)
            if not f.is_file() or f.stat().st_size != entry["bytes"] or digest(f) != entry["sha256"]:
                raise Problem("备份完整性校验失败。")
    if "database" in selected and "database.dump" not in manifest["files"]:
        raise Problem("备份中缺少数据库文件。")
    return manifest


def isolate_restored_database(target):
    # A restored database must never write or delete objects in the source bucket.
    with db(target) as conn, conn.cursor() as cur:
        cur.execute("SELECT to_regclass('public.storage_providers')")
        if cur.fetchone()[0]:
            cur.execute("""UPDATE assets SET path='restored-s3/'||substring(path FROM 4)
                           WHERE path LIKE 's3/%'""")
            cur.execute("""UPDATE assets SET preview_path='restored-s3/'||substring(preview_path FROM 4)
                           WHERE preview_path LIKE 's3/%'""")
            cur.execute("UPDATE storage_default SET provider_id=NULL")
            cur.execute("DELETE FROM storage_deletions")
            cur.execute("DELETE FROM storage_uploads")
            cur.execute("DELETE FROM upload_chunks")
            cur.execute("DELETE FROM uploads")
            cur.execute("SELECT to_regclass('public.asset_dedup_checks')")
            if cur.fetchone()[0]:
                cur.execute("DELETE FROM asset_dedup_checks")
            cur.execute("DELETE FROM storage_providers")
        # Historical login credentials and token records are retained, but active
        # sessions, integration tokens and outstanding mail must not be replayed.
        for table in ("sessions", "worker_capabilities"):
            cur.execute("SELECT to_regclass(%s)", ("public." + table,))
            if cur.fetchone()[0]:
                cur.execute("DELETE FROM " + table)
        cur.execute("SELECT to_regclass('public.integration_tokens')")
        if cur.fetchone()[0]:
            cur.execute("UPDATE integration_tokens SET revoked_at=now() WHERE revoked_at IS NULL")
        cur.execute("SELECT to_regclass('public.system_settings')")
        if cur.fetchone()[0]:
            cur.execute("""UPDATE system_settings SET value=jsonb_set(value,'{enabled}','false'::jsonb)
                           WHERE key='smtp'""")
        cur.execute("SELECT to_regclass('public.user_notifications')")
        if cur.fetchone()[0]:
            cur.execute("UPDATE user_notifications SET email_status='skipped',email_lease=NULL WHERE email_status IN ('pending','sending')")
        cur.execute("SELECT to_regclass('public.teaching_report_schedules')")
        if cur.fetchone()[0]:
            cur.execute("UPDATE teaching_report_schedules SET enabled=false")
        cur.execute("SELECT to_regclass('public.scheduled_tasks')")
        if cur.fetchone()[0]:
            cur.execute("UPDATE scheduled_tasks SET enabled=false, run_requested=false WHERE manageable")
        cur.execute("SELECT to_regclass('public.jobs')")
        if cur.fetchone()[0]:
            cur.execute("""UPDATE jobs SET status='cancelled',lease_id=NULL,updated_at=now()
                           WHERE status IN ('queued','running')""")
            cur.execute("""UPDATE assets SET state='failed' WHERE state='processing'""")
        cur.execute("SELECT to_regclass('public.job_scheduling')")
        if cur.fetchone()[0]:
            cur.execute("""INSERT INTO job_scheduling(kind,paused) VALUES('*',true)
                           ON CONFLICT(kind) DO UPDATE SET paused=true""")
        conn.commit()


def restore(job):
    path = backup_path(job["backup_id"])
    selected = set(job["components"])
    save_job(job, phase="verify", progress=5)
    manifest = verify_backup(path, selected)
    target = "smartcourse_restore_" + job["id"]
    staging = ROOT / "restores" / (job["id"] + ".partial")
    staging.mkdir(mode=0o700)
    created = False
    try:
        if selected & {"local", "objects"}:
            save_job(job, phase="files", progress=25)
            storage = staging / "storage"
            storage.mkdir()
            for key in manifest["files"]:
                if key.startswith("storage/") and "local" in selected:
                    copy_file(safe_path(path, key), safe_path(storage, key[len("storage/"):]))
                elif key.startswith("objects/") and "objects" in selected:
                    copy_file(safe_path(path, key), safe_path(storage, "restored-s3/" + key[len("objects/"):]))
        if "database" in selected:
            save_job(job, phase="database", progress=60)
            # Generated name, never a user-selected or existing database.
            run("createdb", "--maintenance-db=postgres", target)
            created = True
            save_job(job, database=target)
            run("pg_restore", "--no-owner", "--no-privileges", "--exit-on-error",
                "--single-transaction", "--dbname=" + target, str(path / "database.dump"), database=target)
            isolate_restored_database(target)
        atomic_json(staging / "restore.json", {"backup_id": job["backup_id"], "components": sorted(selected),
                                               "database": target if created else None, "created_at": now()})
        staging.rename(ROOT / "restores" / job["id"])
    except Exception:
        if created:
            try:
                run("dropdb", "--maintenance-db=postgres", target)
                save_job(job, database=None)
            except Exception:
                # Preserve the generated name for manual inspection and cleanup.
                save_job(job, database=target)
        raise
    finally:
        if staging.exists():
            shutil.rmtree(staging)
    save_job(job, status="completed", phase="complete", progress=100,
             database=target if created else None, storage="restores/" + job["id"] + "/storage" if selected & {"local", "objects"} else None)


def published_result(job):
    # Publication is the commit point. Reconcile history after an interruption
    # between the atomic directory rename and the job record update.
    identifier = job["id"]
    if not IDENTIFIER.fullmatch(identifier):
        return None
    selected = set(job["components"])
    try:
        if job["kind"] == "backup":
            path = backup_path(identifier)
            if set(load_manifest(path)["components"]) == selected:
                return {}
        elif job["kind"] == "restore":
            path = ROOT / "restores" / identifier
            data = read_json(safe_path(path, "restore.json"))
            database = "smartcourse_restore_" + identifier if "database" in selected else None
            storage = "restores/" + identifier + "/storage" if selected & {"local", "objects"} else None
            if (data["backup_id"] == job["backup_id"] and set(data["components"]) == selected
                    and data["database"] == database and (storage is None or safe_path(path, "storage").is_dir())):
                return {"database": database, "storage": storage}
    except (OSError, ValueError, KeyError, TypeError, Problem):
        pass
    return None


def recover_jobs():
    for job in jobs():
        if job["status"] != "running":
            continue
        result = published_result(job)
        if result is not None:
            save_job(job, status="completed", phase="complete", progress=100, error=None, **result)
            continue
        if IDENTIFIER.fullmatch(job["id"]):
            folder = "backups" if job["kind"] == "backup" else "restores"
            partial = ROOT / folder / (job["id"] + ".partial")
            if partial.is_dir() and not partial.is_symlink():
                shutil.rmtree(partial)
        message = "维护服务中断，请重新执行。"
        if job["kind"] == "restore" and job["phase"] == "database":
            message = "维护服务中断，请检查目标数据库 smartcourse_restore_" + job["id"] + " 后重新执行。"
        save_job(job, status="failed", phase="failed", error=message)


def execute(job):
    try:
        (backup if job["kind"] == "backup" else restore)(job)
    except Exception as error:
        if not isinstance(error, Problem):
            print(f"Maintenance job failed: {type(error).__name__}", flush=True)
        result = published_result(job)
        if result is not None:
            save_job(job, status="completed", phase="complete", progress=100, error=None, **result)
        else:
            save_job(job, status="failed", phase="failed", error=str(error) if isinstance(error, Problem) else "维护操作失败，请检查服务日志。")


def start(body):
    kind = body.get("kind")
    if kind not in ("backup", "restore"):
        raise Problem("操作类型无效。")
    values = body.get("components")
    if not isinstance(values, list) or not values or not all(isinstance(v, str) for v in values):
        raise Problem("请选择数据范围。")
    selected = set(values)
    if not selected <= COMPONENTS:
        raise Problem("数据范围无效。")
    backup_id = body.get("backup_id")
    if kind == "backup":
        if selected not in ({"database"}, COMPONENTS):
            raise Problem("请选择数据库备份或完整备份。")
    else:
        if body.get("confirm") != "RESTORE":
            raise Problem("请输入 RESTORE 确认恢复。")
        path = backup_path(backup_id)
        if not selected <= set(load_manifest(path)["components"]):
            raise Problem("备份中没有选定的数据。")
    with LOCK:
        if any(j["status"] == "running" for j in jobs()):
            raise Problem("已有维护任务正在执行。")
        job = {"id": uuid.uuid4().hex, "kind": kind, "backup_id": backup_id if kind == "restore" else None,
               "components": sorted(selected), "status": "running", "phase": "prepare",
               "progress": 0, "created_at": now(), "updated_at": now()}
        save_job(job)
        threading.Thread(target=execute, args=(job,), daemon=True).start()
        return dict(job)


class Handler(http.server.BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, fmt, *args):
        pass

    def send(self, status, body, mime="application/json", challenge=False):
        payload = body if isinstance(body, bytes) else json.dumps(body, ensure_ascii=False).encode()
        self.send_response(status)
        if challenge:
            self.send_header("WWW-Authenticate", 'Basic realm="SmartCourse maintenance", charset="UTF-8"')
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.send_header("Content-Security-Policy", "default-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        self.end_headers()
        self.wfile.write(payload)

    def authenticated(self):
        value = self.headers.get("Authorization", "")
        expected = "Basic " + base64.b64encode(("maintenance:" + self.server.password).encode()).decode()
        if hmac.compare_digest(value.encode(), expected.encode()):
            return True
        self.send(401, {"error": "需要维护管理员身份验证。"}, challenge=True)
        return False

    def do_GET(self):
        if not self.authenticated():
            return
        static = {"/": ("index.html", "text/html; charset=utf-8"),
                  "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                  "/style.css": ("style.css", "text/css; charset=utf-8")}
        if self.path in static:
            name, mime = static[self.path]
            self.send(200, (HERE / name).read_bytes(), mime)
        elif self.path == "/api/state":
            self.send(200, {"jobs": jobs(), "backups": backups()})
        else:
            self.send(404, {"error": "页面不存在。"})

    def do_POST(self):
        if not self.authenticated():
            return
        if self.path != "/api/jobs":
            self.send(404, {"error": "接口不存在。"})
            return
        if self.headers.get("X-Maintenance-Request") != "1" or self.headers.get_content_type() != "application/json":
            self.send(403, {"error": "请求来源无效。"})
            return
        try:
            size = int(self.headers.get("Content-Length", "0"))
            if not 0 < size <= 8192:
                raise Problem("请求长度无效。")
            body = json.loads(self.rfile.read(size))
            if not isinstance(body, dict):
                raise Problem("请求格式无效。")
            self.send(202, start(body))
        except (Problem, ValueError) as error:
            self.send(400, {"error": str(error) if isinstance(error, Problem) else "请求格式无效。"})


def main():
    os.umask(0o077)
    password = os.environ.get("MAINTENANCE_PASSWORD", "")
    if len(password) < 20:
        raise SystemExit("MAINTENANCE_PASSWORD must contain at least 20 characters")
    if SOURCE == ROOT or SOURCE in ROOT.parents or ROOT in SOURCE.parents:
        raise SystemExit("Backup and source directories must not overlap")
    for name in ("jobs", "backups", "restores"):
        (ROOT / name).mkdir(parents=True, exist_ok=True, mode=0o700)
    with (ROOT / "service.lock").open("w") as lockfile:
        fcntl.flock(lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
        recover_jobs()
        server = http.server.ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "18310"))), Handler)
        server.password = password
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            server.server_close()


if __name__ == "__main__":
    main()
