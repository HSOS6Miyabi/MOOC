"""Opt-in interactive javac host. A process never crosses an editor lease."""
import asyncio
import contextlib
import os
import struct

_MAGIC = 0x53434A31
_REQUEST_MAX = 330_000
_REPLY_MAX = 1_000_000
_MAX_CALLS = 64
_IDLE = 20
_TIMEOUT = 12
_MODES = {"completion": 0, "detail": 1, "signature": 2}


def request_frame(sequence, cursor, mode, file, siblings, text):
    body = bytearray(struct.pack("!IIII", _MAGIC, sequence, cursor, _MODES[mode]))

    def field(value, cap):
        value = value.encode("utf8")
        if len(value) > cap:
            raise ValueError("interactive request field too large")
        body.extend(struct.pack("!I", len(value)))
        body.extend(value)

    if len(siblings) > 19:
        raise ValueError("interactive sibling count")
    field(file, 880)
    body.extend(struct.pack("!I", len(siblings)))
    for sibling in siblings:
        field(sibling, 880)
    field(text, 320_000)
    if len(body) > _REQUEST_MAX:
        raise ValueError("interactive request too large")
    return struct.pack("!I", len(body)) + body


class JavaInteractive:
    def __init__(self, java, classes, archive, cwd):
        # The stdout pipe is a binary transport. HotSpot unified logs
        # (including rejected optional AppCDS archives) must never share it.
        self.command = (java, "--add-modules", "ALL-SYSTEM", "-Xmx256m",
                        "-Xlog:all=off:stdout", "-Xlog:all=warning:stderr",
                        "-XX:MaxMetaspaceSize=160m", "-XX:ReservedCodeCacheSize=48m",
                        *archive, "-cp", classes, "JdkHints", "--serve-interactive-v1")
        self.cwd = cwd
        self.lock = asyncio.Lock()
        self.process = None
        self.starting = None
        self.reaping = None
        self.idle = None
        self.sequence = 0
        self.closed = False

    async def _reap(self, process):
        if process.returncode is None:
            with contextlib.suppress(ProcessLookupError):
                process.kill()
        await process.wait()

    def _retire(self, process):
        if process is not self.process:
            return
        self.process = None
        self.sequence = 0
        self.reaping = asyncio.create_task(self._reap(process))

    def _cancel_idle(self):
        if self.idle:
            self.idle.cancel()
            self.idle = None

    async def _drain(self):
        if self.reaping is not None:
            await asyncio.shield(self.reaping)
            self.reaping = None

    def _discard_start(self, task):
        self.starting = None
        if not task.cancelled() and task.exception() is None:
            self.reaping = asyncio.create_task(self._reap(task.result()))

    async def _exchange(self, cursor, mode, file, siblings, text):
        # Any cancelled spawn from this lease must be reaped before another can
        # start. The callback below is run even if the caller was cancelled.
        if self.starting is not None:
            with contextlib.suppress(OSError):
                await asyncio.shield(self.starting)
            await asyncio.sleep(0)
        await self._drain()
        if self.process is not None and self.process.returncode is not None:
            self._retire(self.process)
            await self._drain()
        if self.process is None:
            spawn = asyncio.create_task(asyncio.create_subprocess_exec(
                *self.command, cwd=self.cwd, stdin=asyncio.subprocess.PIPE,
                stdout=asyncio.subprocess.PIPE,
                stderr=None if os.getenv("LSP_JAVA_INTERACTIVE_TEST_TRACE")=="1" else asyncio.subprocess.DEVNULL,
                limit=_REPLY_MAX,
            ))
            self.starting = spawn
            try:
                self.process = await asyncio.shield(spawn)
            except asyncio.CancelledError:
                spawn.add_done_callback(self._discard_start)
                raise
            except BaseException:
                self.starting = None
                raise
            else:
                self.starting = None

        self.sequence += 1
        process = self.process
        process.stdin.write(request_frame(self.sequence, cursor, mode, file, siblings, text))
        await process.stdin.drain()
        header = await process.stdout.readexactly(4)
        (length,) = struct.unpack("!I", header)
        if not 8 <= length <= _REPLY_MAX:
            if os.getenv("LSP_JAVA_INTERACTIVE_TEST_TRACE") == "1":
                print("non-protocol Java stdout prefix:", header.hex(), flush=True)
            raise ValueError("interactive response size")
        data = await process.stdout.readexactly(length)
        if struct.unpack("!II", data[:8]) != (_MAGIC, self.sequence):
            raise ValueError("interactive response sequence")
        return data[8:]

    async def _exchange_interactive(self, cursor, mode, file, siblings, text):
        cached = self.process
        try:
            return await self._exchange(cursor, mode, file, siblings, text)
        except (BrokenPipeError, ConnectionResetError, asyncio.IncompleteReadError):
            if cached is None or cached is not self.process:
                raise
            # Child death can reach the pipes before asyncio sets returncode.
            # These operations are pure analysis, so retry exactly once after
            # retiring the old process, within the original outer deadline.
            self._retire(cached)
            return await self._exchange(cursor, mode, file, siblings, text)

    async def hints(self, cursor, mode, file, siblings, text):
        async with self.lock:
            if self.closed:
                raise RuntimeError("interactive Java host closed")
            self._cancel_idle()
            try:
                result = await asyncio.wait_for(
                    self._exchange_interactive(cursor, mode, file, siblings, text), _TIMEOUT,
                )
            except BaseException:
                if self.process is not None:
                    self._retire(self.process)
                raise
            if self.sequence == _MAX_CALLS:
                self._retire(self.process)
            elif self.process is not None:
                self.idle = asyncio.get_running_loop().call_later(_IDLE, self._retire, self.process)
            return result

    async def close(self):
        async with self.lock:
            self.closed = True
            self._cancel_idle()
            if self.starting is not None:
                with contextlib.suppress(OSError):
                    await asyncio.shield(self.starting)
                await asyncio.sleep(0)
            if self.process is not None:
                self._retire(self.process)
            await self._drain()
