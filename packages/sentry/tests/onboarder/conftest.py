"""Fixtures of the onboarder's unit tests: the fake API, Sentry's stores and OPA, and the Policy
Rules Builder's LLM call stubbed."""

from __future__ import annotations

import pytest

from tests.onboarder import fakes


class _Calls(list):
    """The scopes of each stubbed PRB call; ``.policies`` the policy text each read."""

    policies: list[str]


@pytest.fixture(autouse=True)
def stub_prb(monkeypatch):
    """The PRB's LLM call: each scope of ``fakes.DECIDED`` with its effect, basis and limit, no rule
    for the rest. Each call records its scopes and the policy text the PRB would read."""
    from sentry.models import PolicyRule, RuleEffect
    from sentry.rules_builder import graph
    from sentry.rules_builder.policy_source import get_policy_source

    calls = _Calls()
    calls.policies = []

    def build_role_rules(role, scopes, *, settings=None):
        calls.append({s.name: s.description for s in scopes})
        calls.policies.append(get_policy_source().fetch())
        out = []
        for scope in scopes:
            tool = scope.name.split(".", 1)[1]
            if tool in fakes.DECIDED:
                effect, basis, limit = fakes.DECIDED[tool]
                out.append(
                    PolicyRule(
                        role=role,
                        scope=scope,
                        basis=basis,
                        limit=limit,
                        basis_source="quoted" if basis else None,
                        effect=RuleEffect.ALLOW if effect == "allow" else RuleEffect.DENY,
                    )
                )
        return out

    monkeypatch.setattr(graph, "build_role_rules", build_role_rules)
    return calls


def decide_as(monkeypatch, table: dict) -> None:
    """The stubbed PRB decides ``table`` instead of ``fakes.DECIDED``."""
    monkeypatch.setattr(fakes, "DECIDED", table)


@pytest.fixture
def dam():
    fake = fakes.FakeApi()
    yield fake
    fake.stop()


@pytest.fixture
def stores():
    """Sentry's stores and OPA (the data rules' and the destinations' holders)."""
    return fakes.Stores()
