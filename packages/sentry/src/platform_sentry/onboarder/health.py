"""The onboarder's health endpoint.

- ``GET /healthz``: 200 while the process serves (liveness). It does not depend on the platform: a restart
  does not bring an unreachable API back.
- ``GET /readyz``: 200 once a loop has succeeded (the platform listed the Agents with Sentry on and answered),
  and for as long as the platform has not been unreachable for ``unreachable_loops`` loops running; 503
  otherwise. Each answer is a small JSON object: ``ready``, ``loops``, ``unreachable_loops``,
  ``last_success`` (epoch seconds) and ``reason`` when not ready.

``Health`` is the state, updated by the loop; ``serve`` runs the endpoint in a daemon thread.
"""

from __future__ import annotations

import json
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class Health:
    """What the loop reports, and what ``/readyz`` answers from."""

    def __init__(self, unreachable_limit: int = 3) -> None:
        self.unreachable_limit = unreachable_limit
        self.loops = 0
        self.unreachable_running = 0
        self.last_success: float | None = None
        self._lock = threading.Lock()

    def record(self, *, succeeded: bool, dam_unreachable: bool) -> None:
        """One loop's outcome: whether it succeeded, and whether the platform gave no answer at all."""
        with self._lock:
            self.loops += 1
            self.unreachable_running = self.unreachable_running + 1 if dam_unreachable else 0
            if succeeded:
                self.last_success = time.time()

    def readiness(self) -> tuple[bool, dict]:
        with self._lock:
            body: dict = {
                "loops": self.loops,
                "unreachable_loops": self.unreachable_running,
                "last_success": self.last_success,
            }
            if self.last_success is None:
                ready, reason = False, "no loop has succeeded yet"
            elif self.unreachable_running >= self.unreachable_limit:
                ready, reason = False, f"the API unreachable for {self.unreachable_running} loops"
            else:
                ready, reason = True, None
        body["ready"] = ready
        if reason:
            body["reason"] = reason
        return ready, body


def _handler(health: Health) -> type[BaseHTTPRequestHandler]:
    class Handler(BaseHTTPRequestHandler):
        def _answer(self, status: int, body: dict) -> None:
            data = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):  # noqa: N802
            path = self.path.split("?", 1)[0]
            if path == "/healthz":
                return self._answer(200, {"ok": True})
            if path == "/readyz":
                ready, body = health.readiness()
                return self._answer(200 if ready else 503, body)
            self._answer(404, {"error": "not found"})

        def log_message(self, *args):  # probes every few seconds: not logged
            pass

    return Handler


def serve(health: Health, host: str, port: int) -> ThreadingHTTPServer:
    """Serve ``/healthz`` and ``/readyz`` on ``host``:``port`` in a daemon thread (``port`` 0 picks a
    free one; read it from ``server.server_address``). Stop it with ``shutdown()``."""
    server = ThreadingHTTPServer((host, port), _handler(health))
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, name="sentry-onboarder-health", daemon=True).start()
    return server
