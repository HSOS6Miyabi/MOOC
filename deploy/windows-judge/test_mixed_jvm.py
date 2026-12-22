"""Standard-library-only synthetic tests for the mixed Windows judge contract."""
from pathlib import Path
import unittest
import os
from unittest.mock import patch

import guest
import runner


class MixedJvmWorkerTests(unittest.TestCase):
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
