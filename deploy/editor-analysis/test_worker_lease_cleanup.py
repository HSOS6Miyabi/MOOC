"""Single-deadline cleanup tests; fake process API, no submitted code execution."""
import asyncio
import contextlib
import time
import unittest
from unittest.mock import patch

import java_semantic
from java_semantic import JavaSemantic, _frame
from worker import lease_expiry


class FakeSlot:
    def __init__(self):
        self.lock = asyncio.Lock()
        self.lease_changed = asyncio.Event()
        self.released = asyncio.Event()
        self.id = None
        self.last = 0
        self.resets = 0

    def touch(self, identifier):
        self.id = identifier
        self.last = time.monotonic()
        self.lease_changed.set()

    async def reset(self):
        self.id = None
        self.resets += 1
        self.released.set()


class FakeProcess:
    def __init__(self):
        self.returncode = None
        self.stopped = asyncio.Event()

    def kill(self):
        self.returncode = -9
        self.stopped.set()

    async def wait(self):
        await self.stopped.wait()


class EditorLeaseCleanup(unittest.IsolatedAsyncioTestCase):
    async def test_expiry_follows_most_recent_activity_then_waits_idle(self):
        slot, stopping = FakeSlot(), asyncio.Event()
        expiry = asyncio.create_task(lease_expiry(slot, stopping, .15))
        try:
            await asyncio.sleep(.05)
            self.assertEqual(slot.resets, 0)
            slot.touch("first")
            await asyncio.sleep(.08)
            slot.touch("first")
            await asyncio.sleep(.09)
            self.assertEqual(slot.id, "first")
            await asyncio.wait_for(slot.released.wait(), 1)
            self.assertEqual(slot.resets, 1)
            await asyncio.sleep(.18)
            self.assertEqual(slot.resets, 1)
        finally:
            stopping.set()
            slot.lease_changed.set()
            await asyncio.wait_for(expiry, 1)

    async def test_java_idle_reaper_only_targets_own_process(self):
        helper = JavaSemantic("unused", "unused")
        process = FakeProcess()
        helper.process = process
        docs = [("Main.java", "class Main {}")]
        helper.cached = (_frame(docs), "cached")
        with patch.object(java_semantic, "_IDLE", .15):
            try:
                self.assertEqual(await helper.tokens(docs), "cached")
                await asyncio.sleep(.08)
                self.assertEqual(await helper.tokens(docs), "cached")
                await asyncio.sleep(.09)
                self.assertIs(helper.process, process)
                await asyncio.wait_for(process.stopped.wait(), 1)
                self.assertIsNone(helper.process)
                self.assertEqual(process.returncode, -9)
            finally:
                await helper.close()
        self.assertIsNone(helper.idle_handle)
        self.assertIsNone(helper.reaping)


if __name__ == "__main__":
    unittest.main()
