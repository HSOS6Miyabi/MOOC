"""Low-priority one-shot K2 analysis sharing the existing single-tenant worker budget."""
import asyncio
import contextlib
import json
from pathlib import Path
import tempfile
import time

_TIMEOUT = 8.0
_START_GAP = 1.5
_REPLY_MAX = 256_000


class KotlinSemantic:
    def __init__(self, runtime, classpath, jdk, stdlib):
        self.command = (runtime, "-Xmx768m", "-cp", classpath, "KotlinSemanticTokensKt")
        self.jdk = jdk
        self.stdlib = stdlib
        self.active = None
        self.cached = None
        self.last_started = -_START_GAP
        self.closed = False
        self.process = None

    def submit(self, documents):
        """Called under Slot.lock: admit work now, or return a result/fallback without queuing."""
        if self.closed:
            return None
        key = tuple(documents)
        if self.cached is not None and self.cached[0] == key:
            return self.cached[1]
        if self.active is not None and not self.active.done():
            return None
        now = time.monotonic()
        if now - self.last_started < _START_GAP:
            return None
        self.last_started = now
        self.active = asyncio.create_task(self._run(key))
        return self.active

    async def _run(self, key):
        with tempfile.TemporaryDirectory(prefix="sc-kt-sem-") as temp:
            root = Path(temp).resolve()
            for name, text in key:
                path = (root / name).resolve()
                if not path.is_relative_to(root) or not name.endswith(".kt"):
                    return None
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text, encoding="utf8", newline="")
            spawn = asyncio.create_task(asyncio.create_subprocess_exec(
                *self.command, str(root), key[0][0], self.jdk, self.stdlib, cwd=root,
                stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL, limit=_REPLY_MAX,
            ))
            try:
                # If a foreground request arrives during spawn, acquire the resulting child
                # handle before preempt() resolves so its compiler cannot overlap the next one.
                try:
                    process = await asyncio.shield(spawn)
                except asyncio.CancelledError:
                    process = await spawn
                    self.process = process
                    raise
                self.process = process
                output, _ = await asyncio.wait_for(process.communicate(), timeout=_TIMEOUT)
                if process.returncode or not 0 < len(output) <= _REPLY_MAX:
                    return None
                result = json.loads(output)
                if result is not None and (
                    not isinstance(result, dict) or not isinstance(result.get("legend"), dict)
                    or not isinstance(result.get("data"), list) or len(result["data"]) % 5
                ):
                    return None
                if not self.closed:
                    self.cached = (key, result)
                return result
            except (OSError, ValueError, TimeoutError):
                return None
            finally:
                current, self.process = self.process, None
                if current is not None and current.returncode is None:
                    with contextlib.suppress(ProcessLookupError):
                        current.kill()
                    await current.wait()

    async def preempt(self):
        task = self.active
        if task is not None and not task.done():
            if not task.cancelling():
                task.cancel()
            with contextlib.suppress(asyncio.CancelledError):
                await task
        if self.active is task:
            self.active = None

    async def close(self):
        self.closed = True
        self.cached = None
        await self.preempt()
