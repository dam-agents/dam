"""The data check's settings, read from the environment, with defaults.

- ``SENTRY_DATA_CHECK_TOKEN_FILE`` / ``SENTRY_DATA_CHECK_TOKEN``: the bearer the gate presents.
  Required.
- ``SENTRY_DATA_CHECK_HOST`` / ``SENTRY_DATA_CHECK_PORT``: where it listens. Default ``0.0.0.0``
  and ``9191``.
- ``SENTRY_DATABASE_URL_FILE`` / ``SENTRY_DATABASE_URL``: Sentry's stores, the onboarder's
  Postgres, a libpq URL with its password. Required.
- ``SENTRY_OPA_URL``: Sentry's OPA, which serves the composed data rules. Default
  ``http://127.0.0.1:8181``, the pod's own.
- ``SENTRY_OPA_TIMEOUT_SECONDS``: how long one question to OPA may take; it is asked at most
  twice, and both tries together take at most the OPA client's 4 s deadline. Default ``2``, so a
  check ends within the gate's own wait (6 s).
- ``SENTRY_DESTINATIONS_TTL_SECONDS``: how often the destination catalogue is read again from the
  store, so a write of the onboarder reaches the check. Default ``5``.
- ``SENTRY_INTERNAL_HOSTS``: host patterns inside the cluster, comma-separated, which the
  catalogue holds internal. Default ``*.svc.cluster.local,*.svc``.
- ``SENTRY_CLASSIFIER``: ``model``, the NER model (``sentry.classification.model``, whose
  weights ``CLASSIFICATION_MODEL_DIR`` names), or ``none``, which finds nothing
  (``sentry.classification.NullDetector``). Default ``model``.
- ``SENTRY_AUDIT_URL``: an OTLP/HTTP traces endpoint, such as dg's receiver, that is sent a span
  of each decided call without waiting (``sentry.audit.AuditSender``). Empty, the default: none is
  sent.
- ``SENTRY_AUDIT_NAMESPACE``: the namespace those spans name the agents in. Default
  ``platform-agents``.
- ``SENTRY_DATA_CHECK_MAX_CHARS``: the most classifiable text of one call, in characters; a call
  with more is undecided at once, never read by the classifier. Default ``16000``: the model reads
  about 47,000 characters in the gate's 6 s on a laptop CPU, so the largest call takes about 2 s.
- ``SENTRY_DATA_CHECK_LOCK_WAIT_SECONDS``: how long a call waits for the classifier, which reads
  one call at a time; a call that waits longer is undecided. Default ``3``: more than the largest
  call takes, and that call ahead of it, then its own, still end within the gate's 6 s.

A ``*_FILE`` variable names a mounted Secret file and wins over the variable without the suffix.
No secret is ever logged.
"""

from __future__ import annotations

import os
from dataclasses import dataclass

from sentry.util.env import env_num
from sentry.util.secrets import Secret, secret_from_env

CLASSIFIERS = ("model", "none")
DEFAULT_MAX_CHARS = 16_000
DEFAULT_LOCK_WAIT_SECONDS = 3.0


def _env(name: str, default: str) -> str:
    return (os.environ.get(name) or "").strip() or default


@dataclass(frozen=True)
class Settings:
    """Everything the data check is configured by. ``from_env()`` reads it."""

    token: Secret
    host: str
    port: int
    database_url: Secret
    opa_url: str
    opa_timeout_seconds: float
    destinations_ttl_seconds: float
    internal_hosts: tuple[str, ...]
    classifier: str
    audit_url: str
    audit_namespace: str
    max_chars: int
    lock_wait_seconds: float

    @classmethod
    def from_env(cls) -> Settings:
        return cls(
            token=secret_from_env("SENTRY_DATA_CHECK_TOKEN"),
            host=_env("SENTRY_DATA_CHECK_HOST", "0.0.0.0"),
            port=env_num("SENTRY_DATA_CHECK_PORT", 9191, int, minimum=0),
            database_url=secret_from_env("SENTRY_DATABASE_URL"),
            opa_url=_env("SENTRY_OPA_URL", "http://127.0.0.1:8181").rstrip("/"),
            opa_timeout_seconds=env_num("SENTRY_OPA_TIMEOUT_SECONDS", 2.0, float, minimum=0.0, exclusive=True),
            destinations_ttl_seconds=env_num("SENTRY_DESTINATIONS_TTL_SECONDS", 5.0, float, minimum=0.0),
            internal_hosts=tuple(
                h.strip() for h in _env("SENTRY_INTERNAL_HOSTS", "*.svc.cluster.local,*.svc").split(",") if h.strip()
            ),
            classifier=_env("SENTRY_CLASSIFIER", "model"),
            audit_url=_env("SENTRY_AUDIT_URL", ""),
            audit_namespace=_env("SENTRY_AUDIT_NAMESPACE", "platform-agents"),
            max_chars=env_num("SENTRY_DATA_CHECK_MAX_CHARS", DEFAULT_MAX_CHARS, int, minimum=1),
            lock_wait_seconds=env_num(
                "SENTRY_DATA_CHECK_LOCK_WAIT_SECONDS", DEFAULT_LOCK_WAIT_SECONDS, float, minimum=0.0, exclusive=True
            ),
        )

    def problems(self) -> list[str]:
        """What keeps the data check from running, by the env names to set. Empty when none."""
        out = []
        if not self.token.is_set:
            out.append("SENTRY_DATA_CHECK_TOKEN_FILE or SENTRY_DATA_CHECK_TOKEN is not set")
        if not self.database_url.is_set:
            out.append("SENTRY_DATABASE_URL_FILE or SENTRY_DATABASE_URL is not set")
        if self.classifier not in CLASSIFIERS:
            out.append(f"SENTRY_CLASSIFIER is one of {', '.join(CLASSIFIERS)}")
        return out

    def summary(self) -> dict:
        """The settings as the start log shows them: no secret, only where each comes from."""
        return {
            "token": self.token.source,
            "listen": f"{self.host}:{self.port}",
            "database_url": self.database_url.source,
            "opa_url": self.opa_url,
            "opa_timeout_seconds": self.opa_timeout_seconds,
            "destinations_ttl_seconds": self.destinations_ttl_seconds,
            "internal_hosts": list(self.internal_hosts),
            "classifier": self.classifier,
            "audit_url": self.audit_url or None,
            "audit_namespace": self.audit_namespace,
            "max_chars": self.max_chars,
            "lock_wait_seconds": self.lock_wait_seconds,
        }
