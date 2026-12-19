import argparse
import unittest
import tempfile
from pathlib import Path
from unittest.mock import Mock, patch

import runner

from verify_isolated import guest_port, standalone_qcow


class IsolatedVerificationOptions(unittest.TestCase):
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
