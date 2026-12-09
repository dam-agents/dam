"""The data check's HTTP endpoint (the package docstring), on the standard library's server.

The bearer is compared in constant time and never logged. Each check is one JSON line on stdout:
the verdict, the Agent, the Connection, the host, the tool, its operations, the usernames, and what
``decide()`` found (its outcome, the rules that fired, the data's labels and its reason), never the
arguments.
"""

from __future__ import annotations

import hmac
import json
import logging
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any

from sentry.util.secrets import Secret

from .check import Checker, valid_question

LOGGER_NAME = "platform_sentry.data_check"
LOG = logging.getLogger(LOGGER_NAME)
MAX_QUESTION_BYTES = 4 * 1024 * 1024
ANSWER_KEYS = ("verdict", "policy", "carries", "reason")


def log(event: str, **fields: Any) -> None:
    LOG.info(json.dumps({"event": event, **fields}, default=str))


def _bearer_is(header: str | None, token: str) -> bool:
    return bool(token) and hmac.compare_digest((header or "").encode(), f"Bearer {token}".encode())


def handler(checker: Checker, token: Secret) -> type[BaseHTTPRequestHandler]:
    """The request handler for ``checker``, guarded by ``token`` (read on each request)."""

    class Handler(BaseHTTPRequestHandler):
        server_version = "sentry-data-check/1.0"

        def _answer(self, status: int, body: Any) -> None:
            payload = json.dumps(body).encode()
            self.send_response(status)
            self.send_header("content-type", "application/json")
            self.send_header("content-length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def _read_json(self) -> Any:
            length = int(self.headers.get("content-length") or 0)
            if length <= 0 or length > MAX_QUESTION_BYTES:
                raise ValueError("no body, or one too large")
            return json.loads(self.rfile.read(length).decode("utf-8"))

        def do_GET(self) -> None:  # noqa: N802 - stdlib signature
            if self.path == "/healthz":
                self._answer(200, {"ok": True})
            else:
                self._answer(404, {"error": "not found"})

        def do_PUT(self) -> None:  # noqa: N802 - stdlib signature
            self._answer(404, {"error": "not found"})

        def do_POST(self) -> None:  # noqa: N802 - stdlib signature
            if self.path != "/v1/data-check":
                self._answer(404, {"error": "not found"})
                return
            if not _bearer_is(self.headers.get("authorization"), token.value() or ""):
                self._answer(401, {"error": "unauthorized"})
                return
            try:
                question = valid_question(self._read_json())
            except (ValueError, UnicodeDecodeError):
                question = None
            if question is None:
                self._answer(400, {"error": "expected {agent, connection, host, tool, operations, people, arguments}"})
                return
            answer, decision = checker.check(question)
            answer = {k: v for k, v in answer.items() if k in ANSWER_KEYS}
            log(
                "data-check",
                verdict=answer["verdict"],
                agent=question["agent"]["id"],
                agent_name=question["agent"]["name"],
                connection=question["connection"].get("id"),
                host=question["host"],
                tool=question["tool"],
                operations=question.get("operations", []),
                people=[p.get("username") for p in question.get("people") or [] if isinstance(p, dict)],
                decided=None
                if decision is None
                else {
                    "outcome": decision.outcome,
                    "enforcement_type": decision.enforcement_type,
                    "rules": list(decision.triggered_rules),
                    "labels": list(decision.labels),
                    "interaction": decision.interaction_id,
                },
                reason=answer.get("reason"),
            )
            self._answer(200, answer)

        def log_message(self, format: str, *args: Any) -> None:  # noqa: A002 - stdlib signature
            return  # one JSON line per check is logged in do_POST

    return Handler


def serve(checker: Checker, token: Secret, host: str, port: int) -> ThreadingHTTPServer:
    """A server for the data check on ``host``:``port`` (``port`` 0 picks a free one); the caller
    runs ``serve_forever()``."""
    server = ThreadingHTTPServer((host, port), handler(checker, token))
    server.daemon_threads = True
    return server
