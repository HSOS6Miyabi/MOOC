"""Small OpenAI-compatible mock used by quality_review.integration.ps1."""

from __future__ import annotations

import argparse
import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any


STATE: dict[str, Any] = {"responses": [], "calls": []}
LOCK = threading.Lock()


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, _format: str, *_args: Any) -> None:
        return

    def _read_json(self) -> Any:
        size = int(self.headers.get("Content-Length", "0"))
        if size > 2 * 1024 * 1024:
            raise ValueError("request body too large")
        return json.loads(self.rfile.read(size).decode("utf-8"))

    def _write_json(self, status: int, body: Any) -> None:
        encoded = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def do_GET(self) -> None:
        if self.path != "/__state":
            self._write_json(404, {"error": "not found"})
            return
        with LOCK:
            state = {
                "calls": list(STATE["calls"]),
                "remaining": len(STATE["responses"]),
            }
        self._write_json(200, state)

    def do_POST(self) -> None:
        try:
            body = self._read_json()
        except Exception:
            self._write_json(400, {"error": "invalid json"})
            return

        if self.path == "/__reset":
            responses = body.get("responses", [])
            if not isinstance(responses, list):
                self._write_json(400, {"error": "responses must be a list"})
                return
            with LOCK:
                STATE["responses"] = list(responses)
                STATE["calls"] = []
            self._write_json(200, {"ok": True})
            return

        if self.path != "/v1/chat/completions":
            self._write_json(404, {"error": "not found"})
            return

        messages = body.get("messages", [])
        roles = [message.get("role") for message in messages if isinstance(message, dict)]
        last_content = ""
        if messages and isinstance(messages[-1], dict):
            last_content = str(messages[-1].get("content", ""))
        system_content = ""
        for message in messages:
            if isinstance(message, dict) and message.get("role") == "system":
                system_content = str(message.get("content", ""))
                break
        call = {
            "roles": roles,
            "repair_request": "请仅输出一行评分" in last_content,
            "model": body.get("model"),
            "system_content": system_content,
            "structured_request": body.get("response_format", {}).get("type") == "json_object",
        }
        with LOCK:
            STATE["calls"].append(call)
            response = STATE["responses"].pop(0) if STATE["responses"] else None

        if response is None:
            self._write_json(503, {"error": "no mock response queued"})
            return

        status = int(response.get("status", 200))
        if status != 200:
            self._write_json(status, {"error": response.get("error", "synthetic model failure")})
            return

        delay = max(0, min(int(response.get("delay_ms", 0)), 30000))
        if delay:
            time.sleep(delay / 1000)

        content = str(response.get("content", ""))
        self._write_json(
            200,
            {
                "id": "quality-mock-response",
                "object": "chat.completion",
                "choices": [
                    {
                        "index": 0,
                        "message": {"role": "assistant", "content": content},
                        "finish_reason": "stop",
                    }
                ],
            },
        )


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--port", type=int, default=18307)
    args = parser.parse_args()
    server = ThreadingHTTPServer(("127.0.0.1", args.port), Handler)
    server.daemon_threads = True
    server.serve_forever()


if __name__ == "__main__":
    main()
