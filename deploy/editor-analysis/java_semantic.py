"""A bounded, per-lease, warm javac worker for Java semantic-token snapshots."""
import asyncio
import contextlib
import json
import struct
import time

_FRAME_MAX = 1_000_000
_REPLY_MAX = 256_000
_GAP = 0.45
_IDLE = 30.0
_TIMEOUT = 8.0


def _frame(documents):
    body = bytearray(struct.pack("!I", len(documents)))
    for name, text in documents:
        for part in (name, text):
            chunk = part.encode("utf8")
            body.extend(struct.pack("!I", len(chunk)))
            body.extend(chunk)
            if len(body) > _FRAME_MAX:
                raise ValueError("semantic snapshot too large")
    return struct.pack("!I", len(body)) + body


class JavaSemantic:
    """One warm JVM and one running snapshot; never shares documents across leases."""

    def __init__(self, java, classes):
        self.command = (java, "-Xmx256m", "-cp", classes, "JavaSemanticTokens")
        self.process = None
        self.active = None
        self.running_frame = None
        self.cached = None
        self.last_started = -_GAP
        self.last_used = time.monotonic()
        self.closed = False
        self.idle_handle = None
        self.reaping = None

    async def tokens(self, documents):
        if self.closed:
            return None
        self.last_used = time.monotonic()
        self._arm_idle()
        try:
            frame = _frame(documents)
        except (ValueError, UnicodeError):
            return None
        if self.cached is not None and self.cached[0] == frame:
            return self.cached[1]
        if self.active is not None and not self.active.done():
            if self.running_frame == frame:
                return await asyncio.shield(self.active)
            # Do not queue a compile for every obsolete revision.
            return None
        now = time.monotonic()
        if now - self.last_started < _GAP:
            return None
        self.last_started = now
        self.running_frame = frame
        self.active = asyncio.create_task(self._request(frame))
        # Client cancellation drops delivery, not the framed running exchange.
        # The task is still bounded; dropping it would desynchronize the pipe and restart a JVM.
        try:
            return await asyncio.shield(self.active)
        except asyncio.CancelledError:
            if self.closed:
                return None
            raise

    async def _request(self, frame):
        try:
            data = await asyncio.wait_for(self._exchange(frame), timeout=_TIMEOUT)
        except (TimeoutError, ValueError, EOFError, OSError):
            await self._stop()
            return None
        if data is not None and not self.closed:
            self.cached = (frame, data)
        return data

    async def _exchange(self, frame):
        if self.process is None or self.process.returncode is not None:
            self.process = await asyncio.create_subprocess_exec(
                *self.command,
                stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=asyncio.subprocess.DEVNULL,
                limit=_REPLY_MAX,
            )
        process = self.process
        process.stdin.write(frame)
        await process.stdin.drain()
        header = await process.stdout.readexactly(4)
        length, = struct.unpack("!I", header)
        if not 0 < length <= _REPLY_MAX:
            raise ValueError("invalid semantic response")
        result = json.loads(await process.stdout.readexactly(length))
        if result is not None and (
            not isinstance(result, dict) or not isinstance(result.get("legend"), dict)
            or not isinstance(result.get("data"), list) or len(result["data"]) % 5
        ):
            raise ValueError("invalid semantic token payload")
        return result

    async def _stop(self):
        process, self.process = self.process, None
        if process is not None:
            if process.returncode is None:
                with contextlib.suppress(ProcessLookupError):
                    process.kill()
            await process.wait()

    def _arm_idle(self):
        if self.idle_handle is not None:
            self.idle_handle.cancel()
            self.idle_handle = None
        if not self.closed:
            self.idle_handle = asyncio.get_running_loop().call_later(
                max(0, self.last_used + _IDLE - time.monotonic()), self._idle_due)

    def _idle_due(self):
        self.idle_handle = None
        if self.closed:
            return
        if self.active is not None and not self.active.done():
            self.active.add_done_callback(lambda _: self._arm_idle())
        elif self.reaping is None or self.reaping.done():
            self.reaping = asyncio.create_task(self.reap())

    async def reap(self):
        if (self.active is None or self.active.done()) and time.monotonic() - self.last_used >= _IDLE:
            await self._stop()

    async def close(self):
        self.closed = True
        self._arm_idle()
        self.cached = None
        self.running_frame = None
        if self.active is not None and not self.active.done():
            self.active.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await self.active
        self.active = None
        if self.reaping is not None:
            await self.reaping
            self.reaping = None
        await self._stop()