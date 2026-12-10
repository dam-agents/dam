"""The Kubernetes side of the onboarder: its state, in one ConfigMap.

``Kube`` makes the few Kubernetes API calls the integration needs, with the pod's ServiceAccount
token (read again on each call, as the kubelet rotates it): get and merge-patch one ConfigMap. The
Agents come from the platform's internal Sentry API (``clients.SentryApi.agents``), never from the
Kubernetes API, so the state does not depend on which Agent store ``agentStore.authority`` puts in
charge. ``ConfigMapState`` keeps the state in that
ConfigMap, so a restart neither onboards again nor splits the same policies again:

- ``data.json``: ``{"api": {"agents": {...}}}``, each agent that was decided, with its fingerprint,
  its Connections' decided tools and what the platform held after the last write;
- ``company.json``: the last split of the company policy, with its version and the hash of what it
  was split from;
- ``agent-policies.json``: for each Agent with Sentry on, the last split of its policy, with its
  version and the hash of what it was split from (and, after a failed split, when it failed).

Standard library only.
"""

from __future__ import annotations

import json
import ssl
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any, Protocol

SA_DIR = Path("/var/run/secrets/kubernetes.io/serviceaccount")
API = "https://kubernetes.default.svc"


class Agents(Protocol):
    """The Agents the onboarding reads, in the shape of an Agent resource (``metadata.name``,
    ``spec.name``, ``spec.description``, ``spec.sentry``): ``clients.SentryAgents``."""

    def agents(self) -> list[dict]: ...


class StateStore(Protocol):
    def save_data(self, agents: dict) -> None: ...

    def save_company(self, company: dict) -> None: ...

    def save_agent_policies(self, policies: dict) -> None: ...


class Kube:
    """The Kubernetes API calls the integration makes, with the pod's ServiceAccount."""

    def __init__(self, api: str = API, sa_dir: Path = SA_DIR) -> None:
        self.api = api
        self.sa_dir = sa_dir
        self._ctx: ssl.SSLContext | None = None

    def _context(self) -> ssl.SSLContext:
        if self._ctx is None:
            self._ctx = ssl.create_default_context(cafile=str(self.sa_dir / "ca.crt"))
        return self._ctx

    def call(self, method: str, path: str, body: Any = None, content_type: str = "application/json") -> Any:
        token = (self.sa_dir / "token").read_text().strip()
        request = urllib.request.Request(
            self.api + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"authorization": f"Bearer {token}", "content-type": content_type, "accept": "application/json"},
        )
        with urllib.request.urlopen(request, context=self._context(), timeout=15) as response:
            return json.load(response)


class ConfigMapState:
    """The integration's state, in one ConfigMap (``namespace``/``name``)."""

    def __init__(self, kube: Kube, namespace: str, name: str) -> None:
        self.kube = kube
        self.path = (
            f"/api/v1/namespaces/{urllib.parse.quote(namespace, safe='')}"
            f"/configmaps/{urllib.parse.quote(name, safe='')}"
        )

    def _data(self) -> dict:
        try:
            cm = self.kube.call("GET", self.path)
        except urllib.error.HTTPError as err:
            if err.code == 404:
                return {}
            raise
        return cm.get("data") or {}

    def load_data(self) -> dict:
        """The decided agents, as the last save left them."""
        return json.loads(self._data().get("data.json") or "{}").get("api", {}).get("agents", {})

    def save_data(self, agents: dict) -> None:
        decided = {k: v for k, v in agents.items() if v.get("status") == "decided"}
        self._patch({"data.json": json.dumps({"api": {"agents": decided}}, indent=1, sort_keys=True)})

    def load_company(self) -> dict:
        """The last company policy split (its version, text hash and split)."""
        return json.loads(self._data().get("company.json") or "{}")

    def save_company(self, company: dict) -> None:
        self._patch({"company.json": json.dumps(company, indent=1, sort_keys=True)})

    def load_agent_policies(self) -> dict:
        """The last split of each Agent's policy, by Agent id."""
        return json.loads(self._data().get("agent-policies.json") or "{}")

    def save_agent_policies(self, policies: dict) -> None:
        self._patch({"agent-policies.json": json.dumps(policies, indent=1, sort_keys=True)})

    def _patch(self, data: dict) -> None:
        self.kube.call("PATCH", self.path, {"data": data}, content_type="application/merge-patch+json")
