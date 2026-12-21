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
from urllib.parse import parse_qs, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

HERE = pathlib.Path(__file__).resolve().parent
ROOT = pathlib.Path(os.environ.get("MAINTENANCE_ROOT", ".local/maintenance")).resolve()
SOURCE = pathlib.Path(os.environ.get("STORAGE_PATH", "storage")).resolve()
DATABASE = os.environ.get("PGDATABASE", "smartcourse")
IDENTIFIER = re.compile(r"^[a-f0-9]{32}$")
LOCK = threading.RLock()
COMPONENTS = {"database", "local", "objects"}
CHUNK = 1024 * 1024
PAGE_SIZE = 20
MANIFEST_SUMMARIES = {}
CHANGES = threading.Condition()
STATE_REVISION = 0
SCHEDULE_REVISION = 0
EVENT_SLOTS = threading.BoundedSemaphore(16)


def state_changed(*, schedule=False):
    """Called only once the corresponding state file has been replaced."""
    global STATE_REVISION, SCHEDULE_REVISION
    with CHANGES:
        STATE_REVISION += 1
        if schedule:
            SCHEDULE_REVISION += 1
        CHANGES.notify_all()


def stop_threads(stop):
    with CHANGES:
        stop.set()
        CHANGES.notify_all()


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


def copy_file(source, target, expected=None):
    if not source.is_file() or source.is_symlink():
        raise Problem("源文件不可用。")
    if expected is not None and source.stat().st_size != expected["bytes"]:
        raise Problem("备份完整性校验失败。")
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as inp, target.open("xb") as out:
        if expected is None:
            shutil.copyfileobj(inp, out, CHUNK)
        else:
            sha = hashlib.sha256()
            while block := inp.read(CHUNK):
                out.write(block)
                sha.update(block)
            if out.tell() != expected["bytes"] or sha.hexdigest() != expected["sha256"]:
                raise Problem("备份完整性校验失败。")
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
        terminal = updated["status"] in ("completed", "failed", "cancelled")
        released = job["status"] == "running" and terminal
        job.update(updated)
        state_changed(schedule=released)


def jobs():
    with LOCK:
        return sorted((read_json(p) for p in (ROOT / "jobs").glob("*.json")),
                      key=lambda j: (j["created_at"], j["id"]), reverse=True)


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
    # Only the history summary is cached; restore always rereads the manifest
    # and verifies the selected files. Large manifests need not be parsed every poll.
    with LOCK:
        output, seen = [], set()
        for path in (ROOT / "backups").iterdir():
            if not IDENTIFIER.fullmatch(path.name) or path.is_symlink() or not path.is_dir():
                continue
            seen.add(path)
            try:
                info = (path / "manifest.json").lstat()
                fingerprint = (info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns, info.st_mode)
            except OSError:
                fingerprint = None
            cached = MANIFEST_SUMMARIES.get(path)
            if cached is not None and cached[0] == fingerprint:
                output.append(cached[1])
                continue
            try:
                data = load_manifest(path)
                summary = {**{k: data[k] for k in ("id", "created_at", "components", "bytes", "file_count")}, "valid": True}
            except Problem as error:
                summary = {"id": path.name, "created_at": datetime.datetime.fromtimestamp(path.stat().st_mtime, datetime.timezone.utc).isoformat(),
                           "components": [], "bytes": 0, "file_count": 0, "valid": False, "error": str(error), "history_time_source": "directory_mtime"}
            MANIFEST_SUMMARIES[path] = (fingerprint, summary)
            output.append(summary)
        for path in set(MANIFEST_SUMMARIES) - seen:
            del MANIFEST_SUMMARIES[path]
        return sorted(output, key=lambda b: (b["created_at"], b["id"]), reverse=True)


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
    manifest = load_manifest(path)
    if not selected <= set(manifest["components"]):
        raise Problem("备份格式无效或不包含选定的数据。")
    target = "smartcourse_restore_" + job["id"]
    staging = ROOT / "restores" / (job["id"] + ".partial")
    staging.mkdir(mode=0o700)
    created = False
    try:
        dump = staging / "database.dump"
        if "database" in selected:
            copy_file(safe_path(path, "database.dump"), dump, manifest["files"]["database.dump"])
        if selected & {"local", "objects"}:
            save_job(job, phase="files", progress=25)
            storage = staging / "storage"
            storage.mkdir()
            for key, entry in manifest["files"].items():
                if key.startswith("storage/") and "local" in selected:
                    destination = key[len("storage/"):]
                elif key.startswith("objects/") and "objects" in selected:
                    destination = "restored-s3/" + key[len("objects/"):]
                else:
                    continue
                copy_file(safe_path(path, key), safe_path(storage, destination), entry)
        if "database" in selected:
            save_job(job, phase="database", progress=60)
            # Generated name, never a user-selected or existing database.
            run("createdb", "--maintenance-db=postgres", target)
            created = True
            save_job(job, database=target)
            run("psql", "-X", "-v", "ON_ERROR_STOP=1", "-c",
                "CREATE EXTENSION IF NOT EXISTS timescaledb", database=target)
            run("psql", "-X", "-v", "ON_ERROR_STOP=1", "-c",
                "SELECT public.timescaledb_pre_restore()", database=target)
            run("pg_restore", "--no-owner", "--no-privileges", "--exit-on-error",
                "--single-transaction", "--dbname=" + target, str(dump), database=target)
            run("psql", "-X", "-v", "ON_ERROR_STOP=1", "-c",
                "SELECT public.timescaledb_post_restore()", database=target)
            dump.unlink()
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


def schedule_config():
    path = ROOT / "schedule.json"
    default = {"enabled": False, "frequency": "daily", "time": "02:00",
               "timezone": "UTC", "weekday": 0, "revision": "0", "next_run_at": None,
               "last_job_id": None}
    if not path.exists():
        return default
    raw = None
    try:
        raw = path.read_bytes()
        config = json.loads(raw)
        if (not isinstance(config, dict) or type(config.get("enabled")) is not bool
                or config.get("frequency") not in ("daily", "weekly")
                or not isinstance(config.get("time"), str)
                or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", config["time"])
                or not isinstance(config.get("timezone"), str) or len(config["timezone"]) > 80
                or type(config.get("weekday")) is not int or not 0 <= config["weekday"] <= 6
                or not isinstance(config.get("revision"), str)):
            raise ValueError("invalid schedule")
        ZoneInfo(config["timezone"])
        due = config.get("next_run_at")
        if config["enabled"]:
            if not isinstance(due, str) or datetime.datetime.fromisoformat(due).utcoffset() is None:
                raise ValueError("invalid next run")
        elif due is not None:
            raise ValueError("disabled schedule has next run")
        return config
    except (OSError, ValueError, TypeError, ZoneInfoNotFoundError):
        # A damaged schedule must not block manual backup or disaster recovery.
        # Disable dispatch until an administrator explicitly saves a new plan.
        default.update(revision="invalid-" + hashlib.sha256(raw or b"").hexdigest(),
                       error="定时备份计划损坏，已暂停自动执行。请重新保存计划。")
        return default


def next_schedule(config, instant):
    zone = ZoneInfo(config["timezone"])
    hour, minute = map(int, config["time"].split(":"))
    local_date = instant.astimezone(zone).date()
    for offset in range(15):
        date = local_date + datetime.timedelta(days=offset)
        if config["frequency"] == "weekly" and date.weekday() != config["weekday"]:
            continue
        # Execute once on the first occurrence of an ambiguous local time.
        local = datetime.datetime.combine(date, datetime.time(hour, minute), zone)
        candidate = local.astimezone(datetime.timezone.utc)
        # Skip times that do not exist during a daylight-saving transition.
        if candidate.astimezone(zone).replace(tzinfo=None) != local.replace(tzinfo=None):
            continue
        if candidate > instant:
            return candidate.isoformat()
    raise Problem("无法计算下一次备份时间。")


def actor_id(value):
    if not isinstance(value, str):
        raise Problem("操作人编号无效。")
    try:
        return str(uuid.UUID(value))
    except ValueError:
        raise Problem("操作人编号无效。") from None


def update_schedule(body, actor=None):
    enabled, frequency = body.get("enabled"), body.get("frequency")
    clock, zone, weekday = body.get("time"), body.get("timezone"), body.get("weekday")
    if type(enabled) is not bool or frequency not in ("daily", "weekly"):
        raise Problem("备份周期无效。")
    if not isinstance(clock, str) or not re.fullmatch(r"(?:[01][0-9]|2[0-3]):[0-5][0-9]", clock):
        raise Problem("备份时间须为 HH:MM 格式。")
    if not isinstance(zone, str) or len(zone) > 80 or not re.fullmatch(r"[A-Za-z0-9_+/-]+", zone):
        raise Problem("时区无效，请使用 IANA 时区名称。")
    try:
        ZoneInfo(zone)
    except (ValueError, ZoneInfoNotFoundError):
        raise Problem("时区无效，请使用 IANA 时区名称。") from None
    if type(weekday) is not int or not 0 <= weekday <= 6:
        raise Problem("星期无效。")
    with LOCK:
        previous = schedule_config()
        if body.get("revision") != previous["revision"]:
            raise Problem("备份计划已被修改，请刷新后重试。")
        values = dict(enabled=enabled, frequency=frequency, time=clock, timezone=zone, weekday=weekday)
        if not previous.get("error") and all(previous.get(k) == v for k, v in values.items()):
            return previous
        config = dict(previous, **values)
        config.pop("error", None)
        config.update(revision=uuid.uuid4().hex, updated_at=now(), updated_by=actor)
        config["next_run_at"] = next_schedule(config, datetime.datetime.now(datetime.timezone.utc)) if enabled else None
        atomic_json(ROOT / "schedule.json", config)
        state_changed(schedule=True)
        return config


def launch(job):
    save_job(job, status="running", phase="prepare", progress=0, started_at=now())
    threading.Thread(target=execute, args=(job,), daemon=True).start()
    return dict(job)


def new_job(kind, selected, source, actor=None, backup_id=None, identifier=None):
    return {"id": identifier or uuid.uuid4().hex, "kind": kind, "backup_id": backup_id,
            "components": sorted(selected), "source": source, "requested_by": actor,
            "status": "planned", "phase": "awaiting_maintenance", "progress": 0,
            "created_at": now(), "updated_at": now()}


def ensure_idle():
    if any(j["status"] == "running" for j in jobs()):
        raise Problem("已有维护任务正在执行。")


def pending_plan():
    return next((j for j in jobs() if j["status"] == "planned"), None)


def request_full_backup(actor):
    with LOCK:
        if pending_plan():
            raise Problem("已有待执行的完整备份申请。")
        job = new_job("backup", COMPONENTS, "main", actor)
        save_job(job)
        return dict(job)


def change_plan(body, action, actor=None):
    with LOCK:
        job = pending_plan()
        if not job or body.get("id") != job["id"]:
            raise Problem("完整备份申请已变更，请刷新。")
        if action == "cancel":
            save_job(job, status="cancelled", phase="cancelled", cancelled_by=actor)
            return dict(job)
        if body.get("confirm") != "FULL_BACKUP":
            raise Problem("请确认已停止所有应用服务和外部对象存储写入。")
        ensure_idle()
        # Keep the request pending if the deployment has not been stopped yet.
        try:
            idle_source()
        except Problem:
            raise
        except Exception as error:
            print(f"Maintenance connection check failed: {type(error).__name__}", flush=True)
            raise Problem("无法检查数据库连接，请确认数据库服务正常运行。") from None
        return launch(job)


def scheduled_tick(instant=None):
    instant = instant or datetime.datetime.now(datetime.timezone.utc)
    with LOCK:
        config = schedule_config()
        if not config["enabled"] or not config["next_run_at"]:
            return
        due = datetime.datetime.fromisoformat(config["next_run_at"])
        if due > instant:
            return due
        # The ID identifies one occurrence even if the service restarts between
        # publishing a task record and advancing the next run.
        identifier = uuid.uuid5(uuid.NAMESPACE_URL, "smartcourse-backup:" + config["revision"] + ":" + config["next_run_at"]).hex
        path = ROOT / "jobs" / (identifier + ".json")
        if not path.exists():
            if any(j["status"] == "running" for j in jobs()):
                return
            job = new_job("backup", {"database"}, "scheduled", identifier=identifier)
            job["scheduled_at"] = config["next_run_at"]
            launch(job)
        config.update(next_run_at=next_schedule(config, instant), last_job_id=identifier)
        atomic_json(ROOT / "schedule.json", config)
        state_changed()
        return datetime.datetime.fromisoformat(config["next_run_at"])


def scheduler(stop):
    retry_used = False
    while not stop.is_set():
        # Capture a generation before inspecting disk, then recheck under the
        # condition before waiting. Never hold the condition across LOCK/I/O.
        with CHANGES:
            generation = SCHEDULE_REVISION
        timeout = None
        try:
            due = scheduled_tick()
            retry_used = False
            if due is not None:
                seconds = (due - datetime.datetime.now(datetime.timezone.utc)).total_seconds()
                timeout = min(threading.TIMEOUT_MAX, max(0, seconds))
        except Exception as error:
            print(f"Backup scheduler deferred: {type(error).__name__}", flush=True)
            # One delayed retry for a real write/start error, not an idle scan.
            if not retry_used:
                timeout = 30
                retry_used = True
        with CHANGES:
            if CHANGES.wait_for(lambda: stop.is_set() or SCHEDULE_REVISION != generation, timeout=timeout):
                retry_used = False


def history_date(value):
    if not value:
        return None
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}-[0-9]{2}", value):
        raise Problem("日期格式无效。")
    return datetime.date.fromisoformat(value)


def history_filters(query):
    def single(name):
        values = query.get(name, [""])
        if len(values) != 1:
            raise Problem("筛选参数重复。")
        return values[0]

    def dates(prefix):
        start, end = (history_date(single(prefix + suffix)) for suffix in ("_date_from", "_date_to"))
        if start and end and start > end:
            raise Problem("开始日期不能晚于结束日期。")
        return start, end

    backup_status, job_kind, job_status = (single(name) for name in ("backup_status", "job_kind", "job_status"))
    if (backup_status not in ("", "available", "invalid") or job_kind not in ("", "backup", "restore") or
            job_status not in ("", "planned", "running", "completed", "failed", "cancelled")):
        raise Problem("历史筛选参数无效。")
    return dates("backup"), dates("job"), backup_status, job_kind, job_status


def history_utc_time(record):
    if record.get("history_time_source") == "directory_mtime":
        return None  # A broken manifest's fallback directory mtime is not its creation time.
    try:
        value = datetime.datetime.fromisoformat(record["created_at"])
        return value.astimezone(datetime.timezone.utc) if value.utcoffset() is not None else None
    except (KeyError, TypeError, ValueError, OverflowError):
        return None


def history_matches(record, bounds):
    start, end = bounds
    if start is None and end is None:
        return True
    value = history_utc_time(record)
    if value is None:
        return False  # Keep unknown-zone records in the unfiltered history; never guess their UTC date.
    day = value.date()
    return (start is None or day >= start) and (end is None or day <= end)


def filtered_history(records, bounds, predicate, filtered=False):
    if not filtered and bounds == (None, None):
        return records
    rows = [record for record in records if history_matches(record, bounds) and predicate(record)]
    if bounds != (None, None):
        rows.sort(key=lambda record: (history_utc_time(record), record["id"]), reverse=True)
    return rows


def maintenance_state(backup_page=None, job_page=None, backup_page_size=PAGE_SIZE, job_page_size=PAGE_SIZE,
                      filters=((None, None), (None, None), "", "", "")):
    with LOCK:
        records, history = backups(), jobs()
        active = [j for j in history if j["status"] == "running"]
        plan = next((j for j in history if j["status"] == "planned"), None)
        result = {"history_filter_version": 1, "schedule": schedule_config(), "active": active, "plan": plan,
                  "metrics": {"backup_count": sum(b["valid"] for b in records),
                              "backup_bytes": sum(b["bytes"] for b in records if b["valid"]),
                              "invalid_count": sum(not b["valid"] for b in records),
                              "running": len(active)},
                  "backup_page_size": backup_page_size, "job_page_size": job_page_size}
        backup_dates, job_dates, backup_status, job_kind, job_status = filters
        applied = {}
        for prefix, bounds in (("backup", backup_dates), ("job", job_dates)):
            for suffix, value in zip(("date_from", "date_to"), bounds):
                if value is not None:
                    applied[prefix + "_" + suffix] = value.isoformat()
        for name, value in (("backup_status", backup_status), ("job_kind", job_kind), ("job_status", job_status)):
            if value:
                applied[name] = value
        result["history_filters"] = applied
        records = filtered_history(records, backup_dates, lambda record: not backup_status or record["valid"] == (backup_status == "available"), bool(backup_status))
        history = filtered_history(history, job_dates, lambda record: (not job_kind or record.get("kind") == job_kind) and (not job_status or record["status"] == job_status), bool(job_kind or job_status))
        result.update(backup_total=len(records), job_total=len(history))
        if backup_page is not None:
            records = records[(backup_page - 1) * backup_page_size:backup_page * backup_page_size]
        if job_page is not None:
            history = history[(job_page - 1) * job_page_size:job_page * job_page_size]
        result.update(backups=records, jobs=history)
        return result


def standalone_history_state():
    state = maintenance_state()
    # Only the standalone console receives a derived canonical UTC timestamp; its full
    # history stays local and the independently paginated main API keeps the old row shape.
    for key in ("backups", "jobs"):
        rows = []
        for record in state[key]:
            value = history_utc_time(record)
            rows.append({**record, "history_utc_timestamp": value.isoformat(timespec="microseconds") if value is not None else None})
        state[key] = rows
    return state


def start(body, source="independent", actor=None):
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
        ensure_idle()
        if kind == "backup" and selected == COMPONENTS and pending_plan():
            raise Problem("请执行或取消现有的完整备份申请。")
        return launch(new_job(kind, selected, source, actor, backup_id if kind == "restore" else None))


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

    def internal_authenticated(self):
        token = self.server.api_token
        supplied = self.headers.get("X-Maintenance-Token", "")
        if token and hmac.compare_digest(supplied.encode(), token.encode()):
            return True
        self.send(403, {"error": "维护服务接入凭据无效。"})
        return False

    def events(self):
        if not EVENT_SLOTS.acquire(blocking=False):
            self.send(503, {"error": "维护状态连接数已达上限。"})
            return
        try:
            self.close_connection = True
            self.connection.settimeout(6)
            stop = self.server.event_stop
            with CHANGES:
                revision = STATE_REVISION
            self.send_response(200)
            self.send_header("Content-Type", "text/event-stream")
            self.send_header("Cache-Control", "no-store")
            self.send_header("X-Content-Type-Options", "nosniff")
            self.send_header("X-Accel-Buffering", "no")
            self.send_header("Connection", "close")
            self.end_headers()
            self.wfile.write(b"event: ready\ndata: {}\n\n")
            self.wfile.flush()
            while not stop.is_set():
                with CHANGES:
                    CHANGES.wait_for(lambda: stop.is_set() or STATE_REVISION != revision, timeout=12)
                    if stop.is_set():
                        break
                    changed = STATE_REVISION != revision
                    revision = STATE_REVISION
                # Never transmit backup names, job IDs, details or credentials.
                payload = b"event: refresh\ndata: {}\n\n" if changed else b": keep-alive\n\n"
                self.wfile.write(payload)
                self.wfile.flush()
        except OSError:
            pass
        finally:
            EVENT_SLOTS.release()

    def do_GET(self):
        if self.path.startswith("/internal/"):
            if not self.internal_authenticated():
                return
            try:
                parsed = urlsplit(self.path)
                if parsed.path == "/internal/events" and not parsed.query and not parsed.fragment:
                    self.events()
                    return
                if parsed.path != "/internal/state":
                    self.send(404, {"error": "接口不存在。"})
                    return
                query = parse_qs(parsed.query)
                pages = [int(query.get(k, ["1"])[0]) for k in ("backup_page", "job_page")]
                if any(not 1 <= page <= 100000 for page in pages):
                    raise Problem("页码无效。")
                sizes = [int(query.get(k, [str(PAGE_SIZE)])[0]) for k in ("backup_page_size", "job_page_size")]
                if any(not 1 <= size <= 100 for size in sizes):
                    raise Problem("每页条数无效。")
                self.send(200, maintenance_state(*pages, *sizes, filters=history_filters(query)))
            except (Problem, ValueError):
                self.send(400, {"error": "查询参数无效。"})
            return
        if not self.authenticated():
            return
        static = {"/": ("index.html", "text/html; charset=utf-8"),
                  "/app.js": ("app.js", "text/javascript; charset=utf-8"),
                  "/style.css": ("style.css", "text/css; charset=utf-8")}
        if self.path in static:
            name, mime = static[self.path]
            self.send(200, (HERE / name).read_bytes(), mime)
        elif self.path == "/api/state":
            self.send(200, standalone_history_state())
        elif self.path == "/api/events":
            self.events()
        else:
            self.send(404, {"error": "页面不存在。"})

    def do_POST(self):
        internal = self.path.startswith("/internal/")
        if internal:
            if not self.internal_authenticated():
                return
        elif not self.authenticated():
            return
        permitted = ("/internal/backup", "/internal/schedule", "/internal/plan/cancel") if internal else (
            "/api/jobs", "/api/schedule", "/api/plan/execute", "/api/plan/cancel")
        if self.path not in permitted:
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
            actor = actor_id(body.get("actor")) if internal else None
            if self.path.endswith("/schedule"):
                self.send(200, update_schedule(body, actor))
            elif self.path.endswith("/plan/cancel"):
                self.send(200, change_plan(body, "cancel", actor))
            elif self.path == "/api/plan/execute":
                self.send(202, change_plan(body, "execute"))
            elif self.path == "/internal/backup":
                scope = body.get("scope")
                if scope == "database":
                    self.send(202, start({"kind": "backup", "components": ["database"]}, "main", actor))
                elif scope == "full":
                    self.send(202, request_full_backup(actor))
                else:
                    raise Problem("备份范围无效。")
            else:
                self.send(202, start(body))
        except (Problem, ValueError) as error:
            self.send(400, {"error": str(error) if isinstance(error, Problem) else "请求格式无效。"})
        except OSError:
            self.send(503, {"error": "维护目录写入失败，请检查磁盘空间和目录权限。"})


def main():
    os.umask(0o077)
    password = os.environ.get("MAINTENANCE_PASSWORD", "")
    if len(password) < 20:
        raise SystemExit("MAINTENANCE_PASSWORD must contain at least 20 characters")
    api_token = os.environ.get("MAINTENANCE_API_TOKEN", "")
    if api_token and (len(api_token) < 32 or not re.fullmatch(r"[A-Za-z0-9_-]+", api_token) or api_token == password):
        raise SystemExit("MAINTENANCE_API_TOKEN must be a separate token of at least 32 ASCII characters")
    if SOURCE == ROOT or SOURCE in ROOT.parents or ROOT in SOURCE.parents:
        raise SystemExit("Backup and source directories must not overlap")
    for name in ("jobs", "backups", "restores"):
        (ROOT / name).mkdir(parents=True, exist_ok=True, mode=0o700)
    with (ROOT / "service.lock").open("w") as lockfile:
        fcntl.flock(lockfile, fcntl.LOCK_EX | fcntl.LOCK_NB)
        recover_jobs()
        server = http.server.ThreadingHTTPServer(("0.0.0.0", int(os.environ.get("PORT", "18310"))), Handler)
        server.password = password
        server.api_token = api_token
        stop = threading.Event()
        server.event_stop = stop
        thread = threading.Thread(target=scheduler, args=(stop,), daemon=True)
        thread.start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass
        finally:
            stop_threads(stop)
            server.server_close()
            thread.join(timeout=3)


if __name__ == "__main__":
    main()
