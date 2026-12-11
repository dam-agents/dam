"""The HTTP API the onboarder calls: the api-server's internal Sentry API.

JSON with a bearer token. A non-2xx answer raises ``ApiError`` with its status; a call that gets no
answer at all (the api-server down, a refused connection, a timeout) raises the transport error.
The client counts both, so the loop can tell an API that answers from one that is unreachable
(``succeeded``, ``answered`` and ``unreachable``, reset by the loop). The token is read from its
``Secret`` on each call and never logged. A 2xx answer whose body is not what the call promises
raises ``MalformedAnswer``, so a caller never reads a broken answer as an empty one.
"""

from __future__ import annotations

import json
import urllib.error
import urllib.parse
import urllib.request
from typing import Any

from sentry.util.secrets import Secret


class ApiError(Exception):
    """The API answered a call with a non-2xx status."""

    def __init__(self, method: str, path: str, status: int, error: str = "", message: str = "") -> None:
        super().__init__(f"{method} {path}: {status} {error} {message}".strip())
        self.status, self.error, self.message = status, error, message


class MalformedAnswer(ValueError):
    """The API answered a call with a 2xx whose body is not what the call promises."""

    def __init__(self, method: str, path: str, why: str) -> None:
        super().__init__(f"{method} {path}: {why}")


class JsonApi:
    """A JSON API with a bearer token; a non-2xx answer raises ``ApiError``."""

    def reset_counts(self) -> None:
        self.succeeded = self.answered = self.unreachable = 0

    def __init__(self, base_url: str, token: Secret | str, timeout: float = 15.0) -> None:
        self.base_url = base_url.rstrip("/")
        self._token = token if isinstance(token, Secret) else Secret(env="token", _literal=token)
        self.timeout = timeout
        self.succeeded = 0  # calls answered with a 2xx
        self.answered = 0  # calls that got an HTTP answer, 2xx or not
        self.unreachable = 0  # calls that got none

    def __repr__(self) -> str:
        return f"{type(self).__name__}({self.base_url!r})"

    def _call(self, method: str, path: str, body: Any = None) -> Any:
        request = urllib.request.Request(
            self.base_url + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={
                "content-type": "application/json",
                "accept": "application/json",
                **({"authorization": f"Bearer {token}"} if (token := self._token.value()) else {}),
            },
        )
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                self.answered += 1
                self.succeeded += 1
                return json.load(response)
        except urllib.error.HTTPError as err:
            self.answered += 1
            try:
                answer = json.loads(err.read() or b"{}")
            except ValueError:
                answer = {}
            answer = answer if isinstance(answer, dict) else {}
            raise ApiError(
                method, path, err.code, str(answer.get("error") or ""), str(answer.get("message") or "")[:300]
            ) from None
        except OSError:  # URLError, a refused connection, a timeout
            self.unreachable += 1
            raise


class SentryApi(JsonApi):
    """The internal Sentry API: the Agents, an agent's MCP Connections and their tool
    rules, the company security policy and the company rules, and each Agent's policy and its rules."""

    def agents(self) -> list[dict]:
        """Every Agent, as the platform's Agent store holds it, whichever store
        ``agentStore.authority`` puts in charge: ``{id, name, description, sentry: true}`` for an
        Agent with Sentry on, and only ``{id, sentry: false}`` for one with Sentry off, whose
        details Sentry never sees. It asks with ``include=sentry-off``. An api-server from before
        that flag ignores it and lists only the Agents with Sentry on, with no ``sentry`` key: when
        no item has the key, every item is taken as Sentry on, as the onboarder did before.
        Raises ``MalformedAnswer`` for a body with no ``agents`` list, an item without a string
        id, a ``sentry`` that is not a boolean, an answer where some items have ``sentry`` and
        some do not, or an Agent with Sentry on whose name or description is not a string, and
        ``ApiError`` or the transport error when it is not answered with a 2xx: never an empty
        list for an answer it could not read."""
        path = "/internal/sentry/agents"
        answer = self._call("GET", f"{path}?include=sentry-off")
        items = answer.get("agents") if isinstance(answer, dict) else None
        if not isinstance(items, list):
            raise MalformedAnswer("GET", path, "the answer has no agents list")
        for i, item in enumerate(items):
            if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
                raise MalformedAnswer("GET", path, f"agent {i} has no string id")
        flagged = [("sentry" in item) for item in items]
        if any(flagged) and not all(flagged):
            raise MalformedAnswer("GET", path, "some agents have a sentry flag and some do not")
        listed = [item if "sentry" in item else {**item, "sentry": True} for item in items]
        for item in listed:
            if not isinstance(item["sentry"], bool):
                raise MalformedAnswer("GET", path, f"agent {item['id']}'s sentry is not a boolean")
            if item["sentry"]:
                for key in ("name", "description"):
                    if not isinstance(item.get(key), str):
                        raise MalformedAnswer("GET", path, f"agent {item['id']}'s {key} is not a string")
        return listed

    def connections(self, agent_id: str) -> list[dict]:
        """The agent's MCP Connections, each with its host, the tools the platform read from the
        server (None when it has not yet), their operations and the current rules."""
        quoted = urllib.parse.quote(agent_id, safe="")
        return self._call("GET", f"/internal/sentry/agents/{quoted}/tool-rules").get("connections") or []

    def put_rules(self, agent_id: str, connection_id: str, rules: list[dict]) -> dict:
        """Replace the description's rules of one Connection: {written, unchanged, removed, skipped}."""
        path = (
            f"/internal/sentry/agents/{urllib.parse.quote(agent_id, safe='')}"
            f"/connections/{urllib.parse.quote(connection_id, safe='')}/tool-rules"
        )
        return self._call("PUT", path, {"rules": rules})

    def company_policy(self) -> dict:
        """The company security policy an Operator wrote: {text, version, rulesVersion, rules}, where
        rules are the company rules the platform holds now, of version rulesVersion."""
        return self._call("GET", "/internal/sentry/company-policy")

    def put_company_rules(self, version: int, rules: list[dict]) -> dict:
        """Replace the company rules with the access-control rules of one policy version: {version,
        written}. 409 (stale-version) when the policy is no longer at that version."""
        return self._call("PUT", "/internal/sentry/company-rules", {"version": version, "rules": rules})

    def agent_policy(self, agent_id: str) -> dict:
        """One Agent's policy, written by its owner: {agentId, text, version, rulesVersion, rules},
        where rules are the agent policy rules the platform holds now, of version rulesVersion.
        Before the owner saves one, text is "" and version 0. 404 for an Agent the install does not
        hold, 409 (sentry-off) when Sentry is off for it."""
        return self._call("GET", f"/internal/sentry/agents/{urllib.parse.quote(agent_id, safe='')}/policy")

    def put_agent_policy_rules(self, agent_id: str, version: int, rules: list[dict]) -> dict:
        """Replace one Agent's policy rules with those of one version of its policy: {version,
        written}. 409 (stale-version) when the Agent's policy has a newer version."""
        path = f"/internal/sentry/agents/{urllib.parse.quote(agent_id, safe='')}/policy-rules"
        return self._call("PUT", path, {"version": version, "rules": rules})


class SentryAgents:
    """The Agents, through the internal Sentry API, in the shape ``onboarding.step`` reads: one
    Agent resource each, ``{metadata: {name: id}, spec: {name, description, sentry: true}}`` for an
    Agent with Sentry on and ``{metadata: {name: id}, spec: {sentry: false}}`` for one with Sentry
    off, so the step tells an Agent turned off from one deleted. ``onboarding.load_agent_cr`` then
    gives the same facts it gave for the Agent's own resource (the name falls back to the id, the
    description is trimmed), so the fingerprint is the same, and the text of ``onboarding.py``,
    which is part of every fingerprint, does not change. ``agents()`` raises whatever
    ``SentryApi.agents`` raises: a list it could not read is never empty."""

    def __init__(self, api: SentryApi) -> None:
        self.api = api

    def agents(self) -> list[dict]:
        return [
            {
                "metadata": {"name": item["id"]},
                "spec": {"name": item["name"], "description": item["description"], "sentry": True}
                if item["sentry"]
                else {"sentry": False},
            }
            for item in self.api.agents()
        ]
