import argparse
import json
import unittest
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch

import runner
import test_candidate_mixed_cases
import verify_isolated

from verify_isolated import guest_port, standalone_qcow


class IsolatedVerificationOptions(unittest.TestCase):
    @staticmethod
    def mixed_result(request):
        if request["args"][0] == "junit":
            output = "SMARTCOURSE_JUNIT_RESULT " + json.dumps({
                "protocol": 2,
                "found": 2,
                "started": 2,
                "passed": 1,
                "failed": 1,
                "skipped": 0,
                "aborted": 0,
            }, separators=(",", ":"))
        else:
            output = "42"
        return {
            "compile": {"code": 0, "signal": None},
            "run": {"code": 0, "signal": None, "stdout": output},
            "runtime": {
                "jvm_mixed": 1,
                "language": request["language"],
                "jdk_target": request["jdk_target"],
            },
        }

    def test_verify_mixed_cases_uses_six_independent_guests(self):
        guests = [object() for _ in range(6)]
        boot = Mock(side_effect=guests)
        run_job = Mock(side_effect=lambda request, _guest: self.mixed_result(request))
        retire = Mock()
        with tempfile.TemporaryDirectory() as directory, \
                patch.object(runner, "boot", boot), \
                patch.object(runner, "run_job", run_job), \
                patch.object(runner, "retire", retire), \
                patch("builtins.print"):
            verify_isolated.verify_mixed_cases(Path(directory))

        self.assertEqual(boot.call_count, 6)
        self.assertEqual(run_job.call_count, 6)
        self.assertEqual(retire.call_count, 6)
        self.assertEqual([call.args[1] for call in run_job.call_args_list], guests)
        self.assertEqual([call.args[0] for call in retire.call_args_list], guests)
        self.assertEqual(len({id(call.args[1]) for call in run_job.call_args_list}), 6)

    def test_verify_mixed_cases_retires_guest_after_invalid_result(self):
        request = {
            "language": "java",
            "jdk_target": 21,
            "jvm_mixed": True,
            "args": ["stdin", "128", "Main"],
        }
        defects = ("output", "junit_counts", "jdk_target", "mixed_receipt")
        for defect in defects:
            with self.subTest(defect=defect), tempfile.TemporaryDirectory() as directory:
                case_request = dict(request)
                expected = "42"
                if defect == "junit_counts":
                    case_request["args"] = ["junit", "128", "AnswerTest"]
                    expected = "junit"
                result = self.mixed_result(case_request)
                if defect == "output":
                    result["run"]["stdout"] = "41"
                elif defect == "junit_counts":
                    result["run"]["stdout"] = (
                        "SMARTCOURSE_JUNIT_RESULT "
                        '{"protocol":2,"found":2,"started":2,"passed":2,'
                        '"failed":0,"skipped":0,"aborted":0}'
                    )
                elif defect == "jdk_target":
                    result["runtime"]["jdk_target"] = 25
                else:
                    result["runtime"].pop("jvm_mixed")

                guest = object()
                boot = Mock(return_value=guest)
                run_job = Mock(return_value=result)
                retire = Mock()
                with patch.object(test_candidate_mixed_cases, "cases", return_value=[
                    ("synthetic-invalid-result", case_request, expected)
                ]), patch.object(runner, "boot", boot), \
                        patch.object(runner, "run_job", run_job), \
                        patch.object(runner, "retire", retire):
                    with self.assertRaises(RuntimeError):
                        verify_isolated.verify_mixed_cases(Path(directory))

                boot.assert_called_once_with(0)
                run_job.assert_called_once_with(case_request, guest)
                retire.assert_called_once_with(guest)

    def test_ports_are_auto_or_high(self):
        self.assertEqual(guest_port("0"), 0)
        self.assertEqual(guest_port("49152"), 49152)
        self.assertEqual(guest_port("65535"), 65535)
        for p in ("-1", "22", "21921", "24000", "49151", "65536", "x"):
            with self.subTest(port=p):
                with self.assertRaises((ValueError, argparse.ArgumentTypeError)):
                    guest_port(p)

    def test_frozen_candidate_must_be_standalone_qcow2(self):
        fixture = {"format": "qcow2", "virtual-size": 1024,
                   "format-specific": {"data": {"compat": "1.1"}}}
        self.assertTrue(standalone_qcow(fixture))
        self.assertFalse(standalone_qcow({**fixture, "format": "raw"}))
        self.assertFalse(standalone_qcow({**fixture, "backing-filename": "another.qcow2"}))
        self.assertFalse(standalone_qcow({**fixture, "format-specific": {"data": {"data-file": "live.img"}}}))


    def test_guest_pid_must_own_the_forward_before_dispatch(self):
        with tempfile.TemporaryDirectory() as directory:
            proc = Path(directory) / "101"
            (proc / "net").mkdir(parents=True)
            (proc / "fd").mkdir()
            (proc / "fd" / "4").touch()
            (proc / "net" / "tcp").write_text(
                " 0: 0100007F:C000 00000000:0000 0A x x x x x 321\n", encoding="ascii")
            vm = Mock(pid=101)
            vm.poll.return_value = None
            with patch.object(runner, "Path", return_value=Path(directory)):
                with patch.object(runner.os, "readlink", return_value="socket:[321]"):
                    self.assertTrue(runner.owns_ssh_listener(vm, 49152))
                    self.assertFalse(runner.owns_ssh_listener(vm, 49153))
                with patch.object(runner.os, "readlink", return_value="socket:[322]"):
                    self.assertFalse(runner.owns_ssh_listener(vm, 49152))
                vm.poll.return_value = 1
                self.assertFalse(runner.owns_ssh_listener(vm, 49152))


if __name__ == "__main__":
    unittest.main()
