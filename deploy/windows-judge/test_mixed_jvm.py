"""Standard-library-only synthetic tests for the mixed Windows judge contract."""
import io
import json
from pathlib import Path
import unittest
import os
from unittest.mock import Mock, patch

import guest
import runner


class MixedJvmWorkerTests(unittest.TestCase):
    def post_request(self, request):
        body = json.dumps(request).encode("utf-8")
        handler = object.__new__(runner.Handler)
        handler.path = "/api/v2/execute"
        handler.headers = {"Content-Length": str(len(body))}
        handler.rfile = io.BytesIO(body)
        responses = []
        handler.respond = lambda status, result, *, timing=(): responses.append(
            (status, result, timing)
        )
        handler.do_POST()
        self.assertEqual(len(responses), 1)
        return responses[0]

    def get_runtimes(self):
        handler = object.__new__(runner.Handler)
        handler.path = "/api/v2/runtimes"
        responses = []
        handler.respond = lambda status, result, *, timing=(): responses.append(
            (status, result, timing)
        )
        handler.do_GET()
        self.assertEqual(len(responses), 1)
        return responses[0]

    def valid_mixed_request(self, *, language="java", args=None):
        return {
            "language": language,
            "version": "21.0.0" if language == "java" else "2.5.0",
            "jdk_target": 21,
            "jvm_mixed": True,
            "args": args or ["stdin", "128", "Main"],
            "run_memory_limit": 256 * 1024**2,
            "files": [],
        }

    def test_mixed_runtime_capability_is_advertised_only_when_qualified(self):
        pool = Mock()
        pool.snapshot.return_value = {"ready": 1, "busy": 0, "resetting": 0}
        results = {}
        for enabled in ("", "1"):
            with self.subTest(enabled=enabled), \
                    patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": enabled}), \
                    patch.object(runner, "POOL", pool):
                status, runtimes, _ = self.get_runtimes()
            self.assertEqual(status, 200)
            results[enabled] = runtimes

        self.assertNotIn({"language": "jvm-mixed", "version": "1"}, results[""])
        self.assertIn({"language": "jvm-mixed", "version": "1"}, results["1"])

    def test_mixed_post_request_dispatches_and_returns_validated_result(self):
        pool = Mock()
        pool.checkout.return_value = ("slot", object())

        def dispatch(request, _guest):
            return runner.validate_result(request, {
                "compile": {"code": 0, "signal": None, "stdout": "", "stderr": ""},
                "run": {"code": 0, "signal": None, "stdout": "42", "stderr": ""},
                "jvm_mixed_receipt": 1,
            })

        with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": "1"}), \
                patch.object(runner, "POOL", pool), \
                patch.object(runner, "run_job", side_effect=dispatch) as run_job:
            status, result, timing = self.post_request(self.valid_mixed_request())

        self.assertEqual(status, 200)
        self.assertEqual(result["run"]["stdout"], "42")
        self.assertEqual(result["runtime"]["jvm_mixed"], 1)
        self.assertNotIn("jvm_mixed_receipt", result)
        self.assertEqual(run_job.call_count, 1)
        pool.checkout.assert_called_once_with(45)
        pool.release.assert_called_once_with("slot")
        self.assertEqual([phase for phase, _ in timing], ["queue", "execute", "retire"])

    def test_mixed_junit_post_request_returns_normalized_one_pass_one_failure(self):
        pool = Mock()
        pool.checkout.return_value = ("slot", object())

        def dispatch(request, _guest):
            return runner.validate_result(request, {
                "compile": {"code": 0, "signal": None, "stdout": "", "stderr": ""},
                "run": {
                    "code": 0,
                    "signal": None,
                    "stdout": "BEGIN\nTEST 1\nSTART 1\nSUCCESSFUL 1\nTEST 2\nSTART 2\nFAILED 2\nEND\n",
                    "stderr": "",
                },
                "jvm_mixed_receipt": 1,
            })

        request = self.valid_mixed_request(language="kotlin", args=["junit", "128", "AnswerTest"])
        with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": "1"}), \
                patch.object(runner, "POOL", pool), \
                patch.object(runner, "run_job", side_effect=dispatch):
            status, result, _ = self.post_request(request)

        self.assertEqual(status, 200)
        self.assertEqual(
            result["run"]["stdout"],
            "SMARTCOURSE_JUNIT_RESULT "
            '{"found":2,"started":2,"passed":1,"failed":1,"skipped":0,"aborted":0,"protocol":2}\n',
        )
        self.assertEqual(result["runtime"]["jvm_mixed"], 1)
        pool.checkout.assert_called_once_with(45)
        pool.release.assert_called_once_with("slot")

    def test_mixed_post_request_rejects_bad_guest_receipts_and_releases_pool(self):
        for guest_result in ({}, {"jvm_mixed_receipt": True}, {"jvm_mixed_receipt": 0}):
            with self.subTest(guest_result=guest_result):
                pool = Mock()
                pool.checkout.return_value = ("slot", object())

                def dispatch(request, _guest):
                    return runner.validate_result(request, dict(guest_result))

                with patch("builtins.print"), \
                        patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": "1"}), \
                        patch.object(runner, "POOL", pool), \
                        patch.object(runner, "run_job", side_effect=dispatch):
                    status, result, _ = self.post_request(self.valid_mixed_request())

                self.assertEqual(status, 502)
                self.assertEqual(result, {})
                pool.checkout.assert_called_once_with(45)
                pool.release.assert_called_once_with("slot")

    def test_mixed_post_request_rejects_invalid_or_unqualified_workspaces_before_checkout(self):
        invalid = [
            (self.valid_mixed_request() | {"jvm_mixed": 1}, "1", 400),
            (self.valid_mixed_request(language="python"), "1", 400),
            (self.valid_mixed_request(args=["junit", "128", "AnswerTest"]) | {"jdk_target": 25}, "1", 400),
            (self.valid_mixed_request(), "", 503),
        ]
        for request, enabled, expected_status in invalid:
            with self.subTest(request=request, enabled=enabled):
                pool = Mock()
                with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": enabled}), \
                        patch.object(runner, "POOL", pool), \
                        patch.object(runner, "run_job") as run_job:
                    status, result, _ = self.post_request(request)

                self.assertEqual(status, expected_status)
                self.assertEqual(run_job.call_count, 0)
                pool.checkout.assert_not_called()

    def test_two_compilers_share_original_budget_and_use_isolated_stages(self):
        calls = []

        def execute(arguments, stdin, time_limit, *, compiler, compile_cpu):
            calls.append((arguments, stdin, time_limit, compiler, compile_cpu))
            return {"code": 0, "signal": None, "stdout": "", "stderr": ""}

        with patch.multiple(guest, execute=execute, work=Path("fixture"),
                            request={"jdk_target": 21}, create=True):
            result = guest.compile_mixed_group(
                ["student/Api.java", "student/App.kt"], Path("classes/student"), "junit.jar"
            )
        self.assertEqual(result["code"], 0)
        self.assertEqual([call[0][0] for call in calls], ["java", "javac"])
        self.assertEqual(calls[0][0][-2:], ["student/App.kt", "student/Api.java"])
        self.assertEqual(calls[1][0][-1], "student/Api.java")
        self.assertIn("-proc:none", calls[1][0])
        self.assertNotIn("student/App.kt", calls[1][0])
        self.assertEqual([call[3] for call in calls], [True, False])
        self.assertEqual(sum(call[4] for call in calls), 30000)
        self.assertTrue(all(0 < call[2] <= 28 for call in calls))

    def test_k2_failure_stops_before_java(self):
        fail = {"code": 1, "signal": None, "stdout": "", "stderr": "synthetic"}
        with patch.multiple(guest, work=Path("fixture"), request={"jdk_target": 21},
                            create=True), patch.object(guest, "execute", return_value=fail) as invoke:
            result = guest.compile_mixed_group(
                ["student/Api.java", "student/App.kt"], Path("classes/student"), "junit.jar"
            )
        self.assertEqual(result, fail)
        self.assertEqual(invoke.call_count, 1)

    def test_mixed_worker_needs_an_explicit_local_qualification(self):
        with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": ""}):
            self.assertFalse(runner.mixed_jvm_enabled())
        with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": "0"}):
            self.assertFalse(runner.mixed_jvm_enabled())
        with patch.dict(os.environ, {"SMARTCOURSE_JVM_MIXED_VALIDATED": "1"}):
            self.assertTrue(runner.mixed_jvm_enabled())

    def test_mixed_receipt_must_come_from_matching_guest(self):
        request = {"language": "java", "jdk_target": 21, "jvm_mixed": True, "args": ["stdin"]}
        with self.assertRaises(RuntimeError):
            runner.validate_result(request, {})
        with self.assertRaises(RuntimeError):
            runner.validate_result(request, {"jvm_mixed_receipt": True})
        result = runner.validate_result(request, {"jvm_mixed_receipt": 1})
        self.assertEqual(result["runtime"]["jvm_mixed"], 1)
        self.assertNotIn("jvm_mixed_receipt", result)
        self.assertIsNone(runner.validate_result(
            {"language": "java", "jdk_target": 21, "args": ["stdin"]}, {}
        )["runtime"].get("jvm_mixed"))


if __name__ == "__main__":
    unittest.main()
