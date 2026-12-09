"""The onboarder's settings, from the environment: defaults, secrets from files, problems."""

from __future__ import annotations

from platform_sentry.onboarder.settings import Settings
from tests.onboarder.helpers import ENV, set_env

NAMES = list(ENV) + [
    "SENTRY_SERVICE_TOKEN_FILE",
    "SENTRY_DATABASE_URL_FILE",
    "SENTRY_OPA_URL",
    "SENTRY_AGENT_NAMESPACE",
    "SENTRY_STATE_NAMESPACE",
    "SENTRY_STATE_CONFIGMAP",
    "SENTRY_POLL_SECONDS",
    "SENTRY_RETRY_SECONDS",
    "SENTRY_HEALTH_HOST",
    "SENTRY_HEALTH_PORT",
    "SENTRY_UNREACHABLE_LOOPS",
    "SENTRY_ORG_POLICY",
    "SENTRY_ORG_POLICY_FILE",
    "KEYCLOAK_REALM",
    "KEYCLOAK_CLIENT_ID",
    "KEYCLOAK_CLIENT_SECRET_FILE",
    "SENTRY_DESTINATION_TYPES",
]


def clear(monkeypatch) -> None:
    for name in NAMES:
        monkeypatch.delenv(name, raising=False)


def test_the_defaults(monkeypatch, tmp_path):
    clear(monkeypatch)
    s = Settings.from_env(sa_namespace=tmp_path / "none")
    assert (s.agent_namespace, s.state_namespace, s.state_configmap) == ("platform-agents", "default", "sentry-state")
    assert s.destination_types == ""
    assert (s.poll_seconds, s.retry_seconds, s.health_host, s.health_port, s.unreachable_loops) == (
        5.0,
        60.0,
        "0.0.0.0",
        8080,
        3,
    )
    assert (s.org_policy, s.org_policy_file) == ("", "")
    assert (s.keycloak_realm, s.keycloak_client_id) == ("platform", "sentry-policy")
    # Sentry's OPA is the pod's own; the stores' database has no default.
    assert s.opa_url == "http://127.0.0.1:8181" and not s.database_url.is_set
    assert s.problems() == [
        "SENTRY_API_URL is not set",
        "SENTRY_SERVICE_TOKEN_FILE or SENTRY_SERVICE_TOKEN is not set",
        "SENTRY_DATABASE_URL_FILE or SENTRY_DATABASE_URL is not set",
        "KEYCLOAK_URL is not set",
        "KEYCLOAK_CLIENT_SECRET_FILE or KEYCLOAK_CLIENT_SECRET is not set",
        "LLM_BASE_URL is not set",
        "LLM_MODEL is not set",
        "LLM_API_KEY is not set",
    ]


def test_the_state_namespace_defaults_to_the_pods_own(monkeypatch, tmp_path):
    clear(monkeypatch)
    ns = tmp_path / "namespace"
    ns.write_text("sentry-prod\n")
    assert Settings.from_env(sa_namespace=ns).state_namespace == "sentry-prod"
    monkeypatch.setenv("SENTRY_STATE_NAMESPACE", "elsewhere")
    assert Settings.from_env(sa_namespace=ns).state_namespace == "elsewhere"


def test_values_secret_files_and_bad_numbers(monkeypatch, tmp_path):
    clear(monkeypatch)
    token = tmp_path / "dam-token"
    token.write_text("file-token-81bd\n")
    set_env(
        monkeypatch,
        SENTRY_SERVICE_TOKEN_FILE=str(token),
        SENTRY_POLL_SECONDS="abc",
        SENTRY_RETRY_SECONDS="5",
        SENTRY_HEALTH_PORT="9090",
        SENTRY_UNREACHABLE_LOOPS="0",
        SENTRY_API_URL="http://apiserver:4003/",
        SENTRY_OPA_URL="http://127.0.0.1:8282/",
    )
    database = tmp_path / "database-url"
    database.write_text("postgresql://sentry:file-db-password-2c7f@postgres/sentry\n")
    monkeypatch.setenv("SENTRY_DATABASE_URL_FILE", str(database))
    s = Settings.from_env(sa_namespace=tmp_path / "none")
    assert s.problems() == []
    assert s.api_url == "http://apiserver:4003" and s.opa_url == "http://127.0.0.1:8282"
    assert s.database_url.value() == "postgresql://sentry:file-db-password-2c7f@postgres/sentry"
    assert s.service_token.value() == "file-token-81bd", "the file wins over SENTRY_SERVICE_TOKEN"
    assert (s.poll_seconds, s.retry_seconds, s.health_port, s.unreachable_loops) == (5.0, 5.0, 9090, 3)


def test_no_secret_shows_in_the_summary_or_the_repr(monkeypatch, tmp_path):
    clear(monkeypatch)
    set_env(monkeypatch)
    s = Settings.from_env(sa_namespace=tmp_path / "none")
    shown = repr(s) + repr(s.summary()) + repr(s.realm_roles())
    for secret in (
        ENV["SENTRY_SERVICE_TOKEN"],
        ENV["KEYCLOAK_CLIENT_SECRET"],
        ENV["LLM_API_KEY"],
        "test-db-password-5d1e",
    ):
        assert secret not in shown
    assert s.summary()["service_token"] == "env SENTRY_SERVICE_TOKEN"
    assert s.summary()["database_url"] == "env SENTRY_DATABASE_URL"


def test_the_realm_roles_come_from_the_idp_layer(monkeypatch, tmp_path):
    from sentry.idp import RealmRoles
    from sentry.idp.keycloak import KeycloakRealmRoles

    clear(monkeypatch)
    set_env(monkeypatch, KEYCLOAK_REALM="dam", KEYCLOAK_CLIENT_ID="sentry")
    roles = Settings.from_env(sa_namespace=tmp_path / "none").realm_roles()
    assert isinstance(roles, KeycloakRealmRoles) and isinstance(roles, RealmRoles)
    assert (roles.url, roles.realm, roles.client_id) == ("http://keycloak.invalid", "dam", "sentry")


def test_the_destination_types_are_checked(monkeypatch, tmp_path):
    clear(monkeypatch)
    set_env(monkeypatch, SENTRY_DESTINATION_TYPES='{"templates": {"github-app": "github"}}')
    assert Settings.from_env(sa_namespace=tmp_path / "none").problems() == []
    set_env(monkeypatch, SENTRY_DESTINATION_TYPES='{"hosts": ["github.com"]}')
    (problem,) = Settings.from_env(sa_namespace=tmp_path / "none").problems()
    assert problem.startswith("SENTRY_DESTINATION_TYPES is not valid")
