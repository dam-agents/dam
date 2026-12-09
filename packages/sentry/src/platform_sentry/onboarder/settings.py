"""The onboarder's settings: one object, read from the environment, with defaults.

The platform:

- ``SENTRY_API_URL``: the api-server's internal Sentry API (tool rules, company policy, company
  rules, agent policies and their rules). Required.
- ``SENTRY_SERVICE_TOKEN_FILE`` / ``SENTRY_SERVICE_TOKEN``: the bearer that API takes. Required.
- ``SENTRY_DESTINATION_TYPES``: what type of destination each Connection's host is, for the
  destination catalogue: ``{"templates": {<Template id>: <type>}, "hosts": {<domain>: <type>}}``
  (``destinations.DestinationTypes``). Empty: every host is of no known type.

Sentry's stores and its OPA, which the data check reads too:

- ``SENTRY_DATABASE_URL_FILE`` / ``SENTRY_DATABASE_URL``: the Postgres the written data rules and
  the destination entries are kept in (``sentry.store.postgres``), a libpq URL with its password.
  Required.
- ``SENTRY_OPA_URL``: the OPA the composed data rules are published to. Default
  ``http://127.0.0.1:8181``, the pod's own.

Kubernetes:

- ``SENTRY_AGENT_NAMESPACE``: the namespace of the Agent resources. Default ``platform-agents``.
- ``SENTRY_STATE_NAMESPACE``: the namespace of the state ConfigMap. Default the pod's own
  namespace (its ServiceAccount's), else ``default``.
- ``SENTRY_STATE_CONFIGMAP``: the ConfigMap that keeps the decisions and the last splits.
  Default ``sentry-state``.

The loop and its health:

- ``SENTRY_POLL_SECONDS``: the pause between two loops. Default ``5``.
- ``SENTRY_RETRY_SECONDS``: how long a failed onboarding, a failed agent policy split, or a write
  of data rules the store refused, waits before it is tried again. Default ``60``.
- ``SENTRY_HEALTH_HOST``: the address the health endpoint listens on. Default ``0.0.0.0``.
- ``SENTRY_HEALTH_PORT``: the port of ``/healthz`` and ``/readyz``; ``0`` turns the endpoint off.
  Default ``8080``.
- ``SENTRY_UNREACHABLE_LOOPS``: ``/readyz`` fails once the API was unreachable this many loops
  running. Default ``3``.

The organisation policy (``org_policy``):

- ``SENTRY_ORG_POLICY``: more organisation policy text for the Rules Builder, after the built-in
  description policy. Empty.
- ``SENTRY_ORG_POLICY_FILE``: a mounted file with more organisation policy text, after
  ``SENTRY_ORG_POLICY``, read on each loop. Unset.

The realm roles (``sentry.idp.keycloak``):

- ``KEYCLOAK_URL``: the Keycloak the realm roles are read from. Required.
- ``KEYCLOAK_REALM``: the realm. Default ``platform``.
- ``KEYCLOAK_CLIENT_ID``: the confidential client whose service account reads the roles.
  Default ``sentry-policy``.
- ``KEYCLOAK_CLIENT_SECRET_FILE`` / ``KEYCLOAK_CLIENT_SECRET``: that client's secret. Required.

The LLM, as sentry reads it (``sentry.llm.load_llm_settings``): ``LLM_BASE_URL``, ``LLM_MODEL``
and ``LLM_API_KEY`` are required; ``LLM_REQUEST_TIMEOUT``, ``LLM_MAX_RETRIES``,
``LLM_RETRY_BACKOFF_MIN`` and ``LLM_RETRY_BACKOFF_MAX`` keep sentry's defaults. They are read once
and passed to the split and the Rules Builder. ``LOG_LEVEL`` (default ``INFO``) sets the log level.

A ``*_FILE`` variable names a mounted Secret file and wins over the variable without the suffix;
the file is read again on every use. A bad number falls back to its default. No secret is ever
logged: ``problems()`` and ``summary()`` name only where each comes from.
"""

from __future__ import annotations

import os
from dataclasses import dataclass, field
from pathlib import Path

from sentry.idp.keycloak import KeycloakRealmRoles
from sentry.llm import LLMSettings, load_llm_settings
from sentry.util.env import env_num
from sentry.util.secrets import Secret, secret_from_env

from .destinations import DestinationTypes

_SA_NAMESPACE = Path("/var/run/secrets/kubernetes.io/serviceaccount/namespace")


def _own_namespace(path: Path = _SA_NAMESPACE) -> str:
    try:
        return path.read_text().strip() or "default"
    except OSError:
        return "default"


def _env(name: str, default: str) -> str:
    return (os.environ.get(name) or "").strip() or default


@dataclass(frozen=True)
class Settings:
    """Everything the onboarder is configured by. ``from_env()`` reads it."""

    api_url: str
    service_token: Secret
    database_url: Secret
    opa_url: str
    agent_namespace: str
    state_namespace: str
    state_configmap: str
    poll_seconds: float
    retry_seconds: float
    destination_types: str
    health_host: str
    health_port: int
    unreachable_loops: int
    org_policy: str
    org_policy_file: str
    keycloak_url: str
    keycloak_realm: str
    keycloak_client_id: str
    keycloak_client_secret: Secret
    llm: LLMSettings = field(repr=False)  # its repr carries the API key

    @classmethod
    def from_env(cls, sa_namespace: Path = _SA_NAMESPACE) -> Settings:
        return cls(
            api_url=_env("SENTRY_API_URL", "").rstrip("/"),
            service_token=secret_from_env("SENTRY_SERVICE_TOKEN"),
            database_url=secret_from_env("SENTRY_DATABASE_URL"),
            opa_url=_env("SENTRY_OPA_URL", "http://127.0.0.1:8181").rstrip("/"),
            agent_namespace=_env("SENTRY_AGENT_NAMESPACE", "platform-agents"),
            state_namespace=_env("SENTRY_STATE_NAMESPACE", "") or _own_namespace(sa_namespace),
            state_configmap=_env("SENTRY_STATE_CONFIGMAP", "sentry-state"),
            poll_seconds=env_num("SENTRY_POLL_SECONDS", 5.0, float, minimum=0.0, exclusive=True),
            retry_seconds=env_num("SENTRY_RETRY_SECONDS", 60.0, float, minimum=0.0),
            destination_types=os.environ.get("SENTRY_DESTINATION_TYPES", "").strip(),
            health_host=_env("SENTRY_HEALTH_HOST", "0.0.0.0"),
            health_port=env_num("SENTRY_HEALTH_PORT", 8080, int, minimum=0),
            unreachable_loops=env_num("SENTRY_UNREACHABLE_LOOPS", 3, int, minimum=1),
            org_policy=os.environ.get("SENTRY_ORG_POLICY", "").strip(),
            org_policy_file=_env("SENTRY_ORG_POLICY_FILE", ""),
            keycloak_url=_env("KEYCLOAK_URL", "").rstrip("/"),
            keycloak_realm=_env("KEYCLOAK_REALM", "platform"),
            keycloak_client_id=_env("KEYCLOAK_CLIENT_ID", "sentry-policy"),
            keycloak_client_secret=secret_from_env("KEYCLOAK_CLIENT_SECRET"),
            llm=load_llm_settings(),
        )

    def problems(self) -> list[str]:
        """What keeps the onboarder from running, by the env names to set. Empty when none."""
        out = []
        if not self.api_url:
            out.append("SENTRY_API_URL is not set")
        if not self.service_token.is_set:
            out.append("SENTRY_SERVICE_TOKEN_FILE or SENTRY_SERVICE_TOKEN is not set")
        if not self.database_url.is_set:
            out.append("SENTRY_DATABASE_URL_FILE or SENTRY_DATABASE_URL is not set")
        if not self.keycloak_url:
            out.append("KEYCLOAK_URL is not set")
        if not self.keycloak_client_secret.is_set:
            out.append("KEYCLOAK_CLIENT_SECRET_FILE or KEYCLOAK_CLIENT_SECRET is not set")
        try:
            DestinationTypes.parse(self.destination_types)
        except ValueError as err:
            out.append(f"SENTRY_DESTINATION_TYPES is not valid: {err}")
        if not self.llm.base_url:
            out.append("LLM_BASE_URL is not set")
        if not self.llm.model:
            out.append("LLM_MODEL is not set")
        if not self.llm.api_key:
            out.append("LLM_API_KEY is not set")
        return out

    def summary(self) -> dict:
        """The settings as the start log shows them: no secret, only where each comes from."""
        return {
            "api_url": self.api_url,
            "service_token": self.service_token.source,
            "database_url": self.database_url.source,
            "opa_url": self.opa_url,
            "agent_namespace": self.agent_namespace,
            "state": f"{self.state_namespace}/{self.state_configmap}",
            "poll_seconds": self.poll_seconds,
            "retry_seconds": self.retry_seconds,
            "destination_types": self.destination_types or None,
            "health": f"{self.health_host}:{self.health_port}",
            "unreachable_loops": self.unreachable_loops,
            "org_policy_chars": len(self.org_policy),
            "org_policy_file": self.org_policy_file or None,
            "keycloak_url": self.keycloak_url,
            "keycloak_realm": self.keycloak_realm,
            "keycloak_client_id": self.keycloak_client_id,
            "keycloak_client_secret": self.keycloak_client_secret.source,
            "llm_base_url": self.llm.base_url,
            "llm_model": self.llm.model,
        }

    def realm_roles(self) -> KeycloakRealmRoles:
        """The realm roles provider these settings name (``sentry.idp.keycloak``)."""
        return KeycloakRealmRoles(
            self.keycloak_url, self.keycloak_realm, self.keycloak_client_id, self.keycloak_client_secret
        )
