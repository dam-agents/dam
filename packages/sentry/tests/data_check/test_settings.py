"""The data check's settings, from the environment, and its entry point's config check."""

from __future__ import annotations

import json
import logging

from platform_sentry.data_check import __main__ as entry
from platform_sentry.data_check.server import LOGGER_NAME
from platform_sentry.data_check.settings import Settings

NAMES = [
    "SENTRY_DATA_CHECK_TOKEN",
    "SENTRY_DATA_CHECK_TOKEN_FILE",
    "SENTRY_DATA_CHECK_HOST",
    "SENTRY_DATA_CHECK_PORT",
    "SENTRY_DATABASE_URL",
    "SENTRY_DATABASE_URL_FILE",
    "SENTRY_OPA_URL",
    "SENTRY_OPA_TIMEOUT_SECONDS",
    "SENTRY_DESTINATIONS_TTL_SECONDS",
    "SENTRY_INTERNAL_HOSTS",
    "SENTRY_CLASSIFIER",
    "SENTRY_AUDIT_URL",
    "SENTRY_AUDIT_NAMESPACE",
    "SENTRY_DATA_CHECK_MAX_CHARS",
    "SENTRY_DATA_CHECK_LOCK_WAIT_SECONDS",
]


def clear(monkeypatch) -> None:
    for name in NAMES:
        monkeypatch.delenv(name, raising=False)


def test_the_defaults(monkeypatch):
    clear(monkeypatch)
    s = Settings.from_env()
    assert (s.host, s.port, s.opa_url, s.opa_timeout_seconds) == ("0.0.0.0", 9191, "http://127.0.0.1:8181", 2.0)
    assert s.destinations_ttl_seconds == 5.0
    assert s.internal_hosts == ("*.svc.cluster.local", "*.svc")
    assert (s.classifier, s.audit_url, s.audit_namespace) == ("model", "", "platform-agents")
    assert s.problems() == [
        "SENTRY_DATA_CHECK_TOKEN_FILE or SENTRY_DATA_CHECK_TOKEN is not set",
        "SENTRY_DATABASE_URL_FILE or SENTRY_DATABASE_URL is not set",
    ]


def test_the_size_limit_and_the_wait_for_the_classifier(monkeypatch):
    """By default a call's classifiable text is at most 16,000 characters, about 2 s of the model on
    a laptop CPU, and a call waits at most 3 s for the classifier: one call of the largest size ahead
    of it, then its own, end within the gate's 6 s wait."""
    clear(monkeypatch)
    s = Settings.from_env()
    assert (s.max_chars, s.lock_wait_seconds) == (16_000, 3.0)
    assert s.summary()["max_chars"] == 16_000 and s.summary()["lock_wait_seconds"] == 3.0
    monkeypatch.setenv("SENTRY_DATA_CHECK_MAX_CHARS", "40000")
    monkeypatch.setenv("SENTRY_DATA_CHECK_LOCK_WAIT_SECONDS", "1.5")
    assert (Settings.from_env().max_chars, Settings.from_env().lock_wait_seconds) == (40_000, 1.5)


def test_secrets_come_from_files_and_never_show(monkeypatch, tmp_path):
    clear(monkeypatch)
    token, database = tmp_path / "token", tmp_path / "database-url"
    token.write_text("file-check-token-6a2b\n")
    database.write_text("postgresql://sentry:file-db-password-9e3d@postgres/sentry\n")
    monkeypatch.setenv("SENTRY_DATA_CHECK_TOKEN_FILE", str(token))
    monkeypatch.setenv("SENTRY_DATABASE_URL_FILE", str(database))
    monkeypatch.setenv("SENTRY_CLASSIFIER", "none")
    s = Settings.from_env()
    assert s.problems() == [] and s.token.value() == "file-check-token-6a2b"
    shown = repr(s) + json.dumps(s.summary())
    assert "file-check-token-6a2b" not in shown and "file-db-password-9e3d" not in shown


def test_an_unknown_classifier_is_a_problem(monkeypatch):
    clear(monkeypatch)
    monkeypatch.setenv("SENTRY_CLASSIFIER", "regex")
    assert "SENTRY_CLASSIFIER is one of model, none" in Settings.from_env().problems()


def test_the_entry_point_refuses_to_start_without_its_settings(monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    monkeypatch.setattr(entry, "_configure_logging", lambda: None)
    clear(monkeypatch)
    assert entry.main() == 2
    line = json.loads(caplog.records[-1].getMessage())
    assert line["event"] == "config-invalid" and line["problems"]


def test_the_classifier_none_checks_with_the_null_detector(monkeypatch, caplog):
    """``none`` classifies with no classifier, which finds nothing: decide() is undecided for no
    detector at all, so the entry point gives it the null one."""
    import sentry.store.postgres as postgres
    from sentry.classification import NullDetector

    from platform_sentry.data_check import server

    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    monkeypatch.setattr(entry, "_configure_logging", lambda: None)
    clear(monkeypatch)
    monkeypatch.setenv("SENTRY_DATA_CHECK_TOKEN", "check-token")
    monkeypatch.setenv("SENTRY_DATABASE_URL", "postgresql://sentry@postgres/sentry")
    monkeypatch.setenv("SENTRY_CLASSIFIER", "none")
    monkeypatch.setattr(postgres, "migrate", lambda dsn: None)
    monkeypatch.setattr(postgres, "create_pool", lambda dsn: object())
    monkeypatch.setattr(postgres, "PostgresDestinationStore", lambda pool: object())
    built = {}

    class Server:
        server_address = ("127.0.0.1", 9191)

        def serve_forever(self) -> None:
            pass

    def serve(checker, token, host, port):
        built["checker"] = checker
        return Server()

    monkeypatch.setattr(server, "serve", serve)
    assert entry.main() == 0
    assert isinstance(built["checker"].detector, NullDetector)
