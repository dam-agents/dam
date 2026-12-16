"""``python -m platform_sentry.data_check``: run the data check.

At start it brings the stores' schema up to date (``sentry.store.postgres.migrate``, as the
onboarder does, so either may start first), loads the classifier once, and then serves. It reads
the destination catalogue from the stores; the data rules are the ones OPA serves.
"""

from __future__ import annotations

import logging
import sys

from sentry.util.logging import log_level

from .settings import Settings


def _configure_logging() -> None:
    # One JSON object per line: the message is the whole line.
    logging.basicConfig(stream=sys.stdout, level=log_level(), format="%(message)s", force=True)


def main() -> int:
    from sentry.audit import AuditSender
    from sentry.data_rules.opa import create_opa_client
    from sentry.store import CachedCatalogue
    from sentry.store.postgres import PostgresDestinationStore, create_pool, migrate

    from .check import Checker, LockedDetector
    from .server import log, serve

    _configure_logging()
    settings = Settings.from_env()
    problems = settings.problems()
    if problems:
        log("config-invalid", problems=problems)
        return 2
    dsn = settings.database_url.value()
    migrate(dsn)
    pool = create_pool(dsn)
    if settings.classifier == "model":
        from sentry.classification.model import ModelDetector

        detector = LockedDetector(ModelDetector(), wait_seconds=settings.lock_wait_seconds)
    else:
        # ``none``: classified with no classifier, which finds nothing. decide() is undecided for
        # no detector at all, so the no-op one is given.
        from sentry.classification import NullDetector

        detector = NullDetector()
    checker = Checker(
        catalogue=CachedCatalogue(
            PostgresDestinationStore(pool),
            ttl=settings.destinations_ttl_seconds,
            internal_patterns=settings.internal_hosts,
        ),
        detector=detector,
        opa=create_opa_client(base_url=settings.opa_url, timeout_seconds=settings.opa_timeout_seconds, max_retries=1),
        audit=AuditSender(settings.audit_url, namespace=settings.audit_namespace) if settings.audit_url else None,
        max_chars=settings.max_chars,
    )
    server = serve(checker, settings.token, settings.host, settings.port)
    log("listening", port=server.server_address[1], settings=settings.summary())
    server.serve_forever()
    return 0


if __name__ == "__main__":
    sys.exit(main())
