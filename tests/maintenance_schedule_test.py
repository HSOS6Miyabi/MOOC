"""Deterministic scheduling and task concurrency tests for the maintenance service."""
import datetime as dt
import importlib.util
import pathlib
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    "maintenance", pathlib.Path(__file__).resolve().parents[1] / "deploy/maintenance/server.py")
m = importlib.util.module_from_spec(spec)
spec.loader.exec_module(m)


class ScheduleTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        patcher = patch.object(m, "ROOT", pathlib.Path(self.temp.name))
        patcher.start()
        self.addCleanup(patcher.stop)
        (m.ROOT / "jobs").mkdir()
        (m.ROOT / "backups").mkdir()
        (m.ROOT / "restores").mkdir()

    def test_calendar_and_dst(self):
        config = dict(frequency="daily", time="02:30", timezone="Asia/Shanghai", weekday=0)
        self.assertEqual(m.next_schedule(config, dt.datetime.fromisoformat("2026-12-06T12:00:00+00:00")),
                         "2026-12-06T18:30:00+00:00")
        config.update(frequency="weekly", weekday=1)
        self.assertEqual(m.next_schedule(config, dt.datetime.fromisoformat("2026-12-06T12:00:00+00:00")),
                         "2026-12-07T18:30:00+00:00")
        config.update(frequency="daily", timezone="America/New_York")
        self.assertEqual(m.next_schedule(config, dt.datetime.fromisoformat("2026-03-08T05:00:00+00:00")),
                         "2026-03-09T06:30:00+00:00")
        config.update(time="01:30")
        self.assertEqual(m.next_schedule(config, dt.datetime.fromisoformat("2026-11-01T04:00:00+00:00")),
                         "2026-11-01T05:30:00+00:00")
        self.assertEqual(m.next_schedule(config, dt.datetime.fromisoformat("2026-11-01T05:31:00+00:00")),
                         "2026-11-02T06:30:00+00:00")

    def test_revision_and_validation(self):
        values = dict(enabled=True, frequency="daily", time="03:20", timezone="UTC", weekday=0, revision="0")
        with self.assertRaises(m.Problem):
            m.update_schedule(dict(values, timezone="../UTC"))
        with self.assertRaises(m.Problem):
            m.update_schedule(dict(values, weekday=True))
        with self.assertRaises(m.Problem):
            m.update_schedule(dict(values, time="24:00"))
        saved = m.update_schedule(values, "test")
        self.assertNotEqual(saved["revision"], "0")
        self.assertEqual(saved["updated_by"], "test")
        self.assertIsNotNone(saved["next_run_at"])
        with self.assertRaises(m.Problem):
            m.update_schedule(values)
        disabled = m.update_schedule(dict(values, revision=saved["revision"], enabled=False))
        self.assertIsNone(disabled["next_run_at"])

    def test_schedule_does_not_overlap_or_duplicate(self):
        instant = dt.datetime.fromisoformat("2026-12-06T10:00:00+00:00")
        config = dict(m.schedule_config(), enabled=True, revision="saved", next_run_at="2026-12-05T02:00:00+00:00")
        m.atomic_json(m.ROOT / "schedule.json", config)
        busy = m.new_job("backup", {"database"}, "independent")
        m.save_job(busy, status="running")
        with patch.object(m, "launch") as launch:
            m.scheduled_tick(instant)
            launch.assert_not_called()
            self.assertEqual(m.schedule_config()["next_run_at"], config["next_run_at"])
        m.save_job(busy, status="completed")

        def complete(job):
            m.save_job(job, status="completed", progress=100)
            return job

        with patch.object(m, "launch", side_effect=complete) as launch:
            m.scheduled_tick(instant)
            launch.assert_called_once()
            scheduled = next(j for j in m.jobs() if j["source"] == "scheduled")
            self.assertEqual(scheduled["components"], ["database"])
            self.assertEqual(m.schedule_config()["last_job_id"], scheduled["id"])
            self.assertGreater(dt.datetime.fromisoformat(m.schedule_config()["next_run_at"]), instant)
            # Simulate restart after task publication but before the plan was advanced.
            m.atomic_json(m.ROOT / "schedule.json", config)
            m.scheduled_tick(instant)
            launch.assert_called_once()
            self.assertEqual(m.schedule_config()["last_job_id"], scheduled["id"])

    def test_damaged_schedule_does_not_block_maintenance(self):
        path = m.ROOT / "schedule.json"
        path.write_text("{")
        state = m.maintenance_state()
        self.assertFalse(state["schedule"]["enabled"])
        self.assertIn("error", state["schedule"])
        with patch.object(m, "launch") as launch:
            m.scheduled_tick()
            launch.assert_not_called()
        config = state["schedule"]
        fixed = m.update_schedule(config)
        self.assertNotIn("error", fixed)
        self.assertNotEqual(fixed["revision"], config["revision"])
        self.assertFalse(m.schedule_config()["enabled"])

    def test_backup_summary_cache_invalidates_changed_manifest(self):
        path = m.ROOT / "backups" / ("a" * 32)
        path.mkdir()
        manifest = {"format_version": 2, "id": path.name, "created_at": m.now(),
                    "components": ["database"], "files": {"database.dump": {"bytes": 12, "sha256": "a" * 64}},
                    "file_count": 1, "bytes": 12}
        m.atomic_json(path / "manifest.json", manifest)
        self.assertTrue(m.backups()[0]["valid"])
        with patch.object(m, "load_manifest", wraps=m.load_manifest) as load:
            self.assertTrue(m.backups()[0]["valid"])
            load.assert_not_called()
            m.atomic_json(path / "manifest.json", {})
            self.assertFalse(m.backups()[0]["valid"])
            load.assert_called_once()

    def test_selective_restore_verifies_the_bytes_it_copies(self):
        path = m.ROOT / "backups" / ("b" * 32)
        source = path / "storage" / "lesson.txt"
        source.parent.mkdir(parents=True)
        source.write_bytes(b"original")
        entries = {"database.dump": {"bytes": 0, "sha256": "0" * 64},
                   "storage/lesson.txt": {"bytes": 8, "sha256": m.digest(source)}}
        m.atomic_json(path / "manifest.json", {"format_version": 2, "id": path.name, "created_at": m.now(),
                      "components": sorted(m.COMPONENTS), "files": entries, "file_count": 2, "bytes": 8})
        copy = m.copy_file

        def replace_then_copy(source, target, *args, **kwargs):
            source.write_bytes(b"modified")
            return copy(source, target, *args, **kwargs)

        job = m.new_job("restore", {"local"}, "independent", backup_id=path.name)
        with patch.object(m, "copy_file", side_effect=replace_then_copy):
            m.execute(job)
        self.assertEqual(job["status"], "failed")
        self.assertEqual(list((m.ROOT / "restores").iterdir()), [])

        source.write_bytes(b"original")
        retry = m.new_job("restore", {"local"}, "independent", backup_id=path.name)
        opened = []
        open_path = pathlib.Path.open

        def track_open(file, *args, **kwargs):
            if file == source:
                opened.append(file)
            return open_path(file, *args, **kwargs)

        with patch.object(pathlib.Path, "open", track_open):
            m.execute(retry)
        self.assertEqual(retry["status"], "completed")
        self.assertEqual(opened, [source])
        self.assertEqual((m.ROOT / retry["storage"] / "lesson.txt").read_bytes(), b"original")

    def test_database_restore_imports_verified_copy(self):
        path = m.ROOT / "backups" / ("c" * 32)
        path.mkdir()
        source = path / "database.dump"
        source.write_bytes(b"original")
        manifest = {"format_version": 2, "id": path.name, "created_at": m.now(),
                    "components": ["database"], "files": {"database.dump": {"bytes": 8, "sha256": m.digest(source)}},
                    "file_count": 1, "bytes": 8}
        m.atomic_json(path / "manifest.json", manifest)
        job = m.new_job("restore", {"database"}, "independent", backup_id=path.name)
        imported = []
        restore_steps = []

        def restore_command(command, *args, **kwargs):
            if command == "psql":
                self.assertEqual(kwargs["database"], "smartcourse_restore_" + job["id"])
                restore_steps.append(args[-1])
            if command == "createdb":
                replacement = path / "next.dump"
                replacement.write_bytes(b"modified")
                replacement.replace(source)
            elif command == "pg_restore":
                restore_steps.append("pg_restore")
                self.assertIn("--single-transaction", args)
                imported.append(pathlib.Path(args[-1]).read_bytes())

        with patch.object(m, "run", side_effect=restore_command), patch.object(m, "isolate_restored_database"):
            m.execute(job)
        self.assertEqual(imported, [b"original"])
        self.assertEqual(restore_steps, [
            "CREATE EXTENSION IF NOT EXISTS timescaledb",
            "SELECT public.timescaledb_pre_restore()",
            "pg_restore",
            "SELECT public.timescaledb_post_restore()",
        ])
        self.assertEqual(job["status"], "completed")
        result = m.ROOT / "restores" / job["id"]
        self.assertEqual([file.name for file in result.iterdir()], ["restore.json"])

        retry = m.new_job("restore", {"database"}, "independent", backup_id=path.name)
        with patch.object(m, "run") as commands:
            m.execute(retry)
            commands.assert_not_called()
        self.assertEqual(retry["status"], "failed")
        self.assertEqual(list((m.ROOT / "restores").iterdir()), [result])

    def test_full_backup_plan_requires_independent_confirmation(self):
        job = m.request_full_backup("test")
        self.assertEqual(job["status"], "planned")
        with self.assertRaises(m.Problem):
            m.request_full_backup("test")
        with self.assertRaises(m.Problem):
            m.change_plan({"id": job["id"]}, "execute")
        with patch.object(m, "idle_source", side_effect=m.Problem("busy")):
            with self.assertRaises(m.Problem):
                m.change_plan({"id": job["id"], "confirm": "FULL_BACKUP"}, "execute")
        self.assertEqual(m.pending_plan()["id"], job["id"])
        with self.assertRaises(m.Problem):
            m.change_plan({"id": "wrong"}, "cancel")
        self.assertEqual(m.change_plan({"id": job["id"]}, "cancel")["status"], "cancelled")
        self.assertIsNone(m.pending_plan())


if __name__ == "__main__":
    unittest.main(verbosity=2)
