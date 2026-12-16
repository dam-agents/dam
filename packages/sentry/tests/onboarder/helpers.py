"""A Service wired to the fakes, for the loop, health and organisation-policy tests."""

from __future__ import annotations

import sentry.policy_split as company_policy

from platform_sentry.onboarder.clients import SentryAgents, SentryApi
from platform_sentry.onboarder.health import Health
from platform_sentry.onboarder.service import Service
from platform_sentry.onboarder.settings import Settings
from tests.onboarder.fakes import (
    TOKEN,
    FakeApi,
    FakeCatalogue,
    FakeRealmRoles,
    FakeState,
    Stores,
)

ENV = {
    "SENTRY_API_URL": "http://sentry-api.invalid",
    "SENTRY_SERVICE_TOKEN": TOKEN,
    "SENTRY_DATABASE_URL": "postgresql://sentry:test-db-password-5d1e@postgres.invalid/sentry",
    "KEYCLOAK_URL": "http://keycloak.invalid",
    "KEYCLOAK_CLIENT_SECRET": "test-kc-secret-0c4e",
    "LLM_BASE_URL": "http://llm.invalid/v1",
    "LLM_MODEL": "test-model",
    "LLM_API_KEY": "test-llm-key-77aa",
}


def set_env(monkeypatch, **more: str) -> None:
    for name in list(ENV) + [k for k in more]:
        monkeypatch.delenv(name, raising=False)
    for name, value in {**ENV, **more}.items():
        monkeypatch.setenv(name, value)


def service(
    monkeypatch,
    dam: FakeApi,
    stores: Stores,
    state: FakeState,
    unreachable_loops: int = 3,
    dam_url: str | None = None,
    **env: str,
) -> Service:
    """A Service on the fakes, with the settings read from the environment and the split stubbed
    (it records each text it is given in ``service.splits``)."""
    set_env(monkeypatch, SENTRY_UNREACHABLE_LOOPS=str(unreachable_loops), **env)
    splits: list[str] = []
    monkeypatch.setattr(company_policy, "split", lambda text, *a, **k: splits.append(text) or company_policy.Split())
    settings = Settings.from_env()
    api = SentryApi(dam_url or dam.url, TOKEN)
    svc = Service(
        settings=settings,
        listing=SentryAgents(api),
        store=state,
        api=api,
        data=stores.data,
        destinations=stores.destinations,
        roles=FakeRealmRoles(),
        catalogue=FakeCatalogue(),
        health=Health(settings.unreachable_loops),
    )
    svc.splits = splits  # type: ignore[attr-defined]
    return svc
