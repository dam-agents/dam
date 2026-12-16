"""Onboarding agents: each agent's description, through sentry's Policy Rules Builder, to the tool
rules of each of its MCP Connections.

The platform has no AuthBridge sidecars, so this adapter builds sentry's typed inputs from the
platform's facts and calls the Policy Rules Builder (``sentry.rules_builder``) unmodified:

- Role: the agent (Agent CR ``spec.name`` / ``spec.description``), kind AGENT.
- Scopes: one per tool of an MCP Connection the agent holds, as the platform read them from the
  server, named ``<connection name>.<tool>``, with the tool's own description; for a tool the
  platform decides per operation, one per operation it names, ``<connection name>.<tool>.<operation>``.
- Policy: the organisation policy (``org_policy.py``), given to the Rules Builder in-process.

The Rules Builder's rules become a decision document: one entry per tool (per operation for a tool
such as ``issue_write``), allow or deny, with the reason, which is the description's own words
quoted verbatim, and whether the description itself limits it: both as the decision states them,
per rule (``PolicyRule.basis`` / ``PolicyRule.limit``), never matched from words here. A tool no
rule mentions is denied. The decisions go to the platform as tool rules: an allow for each tool or
operation the description grants, a block only where the description itself limits it, and no rule
otherwise, so it follows the owner's default. The platform keeps the owner's rules and remembered
answers and rewrites only the rules that come from the description, so the full set is sent every
time. No Rego is generated, and the platform's own policy decides every call.

A Connection whose tools the platform has not read yet is skipped until it has. An agent is
onboarded again when its name, its description, its Connections, the tools and operations listed
for them, the organisation policy or the code that renders its reasons changes. A failed
onboarding (no description, a Rules Builder failure, or the API refusing a call) is retried after
the retry period. An agent deleted or turned off is dropped from the state; the platform removes
its rules with its grants. When the platform no longer holds what the last write left (a change of
a Connection's tool mode clears them on purpose), the rules already decided are written again, with
no LLM.
"""

from __future__ import annotations

import hashlib
import json
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

from sentry.llm import LLMSettings

from .clients import SentryApi
from .log import log
from .state import Agents, StateStore

# The longest reason the platform keeps for a rule.
REASON_LIMIT = 1000
# At most this many rules in one write to the platform.
MAX_RULES = 500


def _quote(text: str) -> str:
    """The description's words as the platform keeps a reason: trimmed, whitespace collapsed, capped."""
    return " ".join(text.split())[:REASON_LIMIT].strip()


def load_agent_cr(cr: dict) -> dict:
    """The facts sentry reasons from, out of an Agent CR."""
    spec = cr.get("spec", {})
    return {
        "id": cr["metadata"]["name"],
        "name": spec.get("name") or cr["metadata"]["name"],
        "description": (spec.get("description") or "").strip(),
    }


def operation_description(tool: str, operation: str, given: str = "") -> str:
    """An operation's description: the one the platform gives, else a short generic one."""
    return given.strip() or f"{operation} through {tool}"


def scopes_of(connection: dict) -> dict:
    """What sentry decides on one of the platform's MCP Connections: each tool the server lists, with its own
    description (empty when the server gives none) and its read-only flag, or, for a tool the platform decides
    per operation (``issue_write`` closes, assigns and edits), each operation the platform names, as
    ``<tool>.<operation>``. the platform's gate reads the same names from a call's arguments, so a description
    decides a close apart from an assignment. Nothing when the platform has not read the server's tools.
    Each carries its ``tool`` and ``operation`` (None for the whole tool), so a name is never cut back
    at a dot, which a tool's own name may hold. A name two of them give (a tool ``a.b`` beside the
    operation ``b`` of ``a``) is kept by the first listed; the other is left out, and logged, so a
    rule decided for one never lands on the other."""
    dam_ops = connection.get("operations") or {}
    out: dict = {}

    def add(name: str, meta: dict) -> None:
        if name in out:
            log(
                "scope-name-taken",
                connection=connection.get("connection"),
                name=name,
                tool=meta["tool"],
                operation=meta["operation"],
            )
            return
        out[name] = meta

    for tool in connection.get("tools") or []:
        name = tool["name"]
        meta = {
            "description": (tool.get("description") or "").strip(),
            "readOnlyHint": bool(tool.get("readOnly")),
            "tool": name,
            "operation": None,
        }
        ops = dam_ops.get(name) or []
        if not ops:
            add(name, meta)
            continue
        given = ops if isinstance(ops, dict) else {op: "" for op in ops}
        for op, what in given.items():
            add(f"{name}.{op}", {**meta, "operation": op, "description": operation_description(name, op, what or "")})
    return out


def policy_digest(policy: str) -> str:
    return hashlib.sha256(policy.encode()).hexdigest()[:16]


def decide(agent: dict, connection: dict, policy: str, *, llm: LLMSettings | None = None) -> dict:
    """Run sentry's Policy Rules Builder for one agent on one of its MCP Connections (its name,
    host, tools and operations, as the internal Sentry API lists them), against the organisation
    ``policy``, and return its decision document. Scopes are named ``<connection name>.<tool>``. A
    tool no rule mentions is denied. ``llm`` is the LLM's settings; none given, the ``LLM_*``
    environment's."""
    # Read from the rules builder's own module at call time, so a patch on
    # ``sentry.rules_builder.graph.build_role_rules`` reaches this call.
    from sentry.models import Role, RoleKind, RuleEffect, Scope
    from sentry.rules_builder import graph
    from sentry.rules_builder.policy_source import policy_text

    role = Role(
        id=agent["id"],
        name=agent["name"],
        description=agent["description"],
        composite=False,
        kind=RoleKind.AGENT,
        actorIds=[agent["id"]],
    )
    prefix = f"{connection['name']}."
    tools = scopes_of(connection)
    scopes = [
        Scope(id=prefix + name, name=prefix + name, description=meta["description"])
        for name, meta in sorted(tools.items())
    ]
    with policy_text(policy):
        rules = graph.build_role_rules(role, scopes, settings=llm) if scopes else []

    # The rule that decides each tool: deny-overrides, as in sentry's own policy model.
    decided: dict = {}
    for rule in rules:
        tool = rule.scope.name.removeprefix(prefix)
        if tool not in tools:
            continue
        if rule.effect == RuleEffect.DENY or tool not in decided or decided[tool].effect != RuleEffect.DENY:
            decided[tool] = rule

    def entry(name: str) -> dict:
        rule = decided.get(name)
        eff = "deny" if rule is None or rule.effect == RuleEffect.DENY else "allow"
        return {
            "effect": eff,
            "basis": "rule" if rule is not None else "no rule grants it",
            # A deny the description itself states, as sentry's decision says (``PolicyRule.limit``),
            # as opposed to a tool the description simply does not grant, which keeps no rule and
            # follows the owner's default.
            "limited": eff == "deny" and rule is not None and rule.limit,
            # The description sentence(s) the decision rests on, verbatim, as sentry checked them
            # (``PolicyRule.basis``); the description itself when the decision names none.
            "reason": _quote((rule.basis if rule is not None else None) or agent["description"]),
            "readOnlyHint": tools[name].get("readOnlyHint"),
            "tool": tools[name]["tool"],
            "operation": tools[name]["operation"],
        }

    return {
        "agent": agent,
        "connection": connection["name"],
        "host": connection.get("host"),
        "policy": policy_digest(policy),
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "default": "deny",
        "tools": {name: entry(name) for name in sorted(tools)},
    }


DecideFn = Callable[[dict, dict, str], dict]


def tool_rules(decided: dict) -> list[dict]:
    """The decisions as the platform's tool rules: an allow for each tool or operation the description
    grants, and a block only where the description itself limits it ("It never closes issues.").
    A tool or operation the description does not name gets no rule, so it follows the owner's
    default for its group (an operation, its tool's rule first)."""
    rules = []
    for _, t in sorted(decided["tools"].items()):
        if t["effect"] != "allow" and not t.get("limited", True):
            continue
        rules.append(
            {
                "tool": t["tool"],
                "operation": t["operation"],
                "mode": "allow" if t["effect"] == "allow" else "block",
                "reason": t["reason"],
            }
        )
    if len(rules) > MAX_RULES:
        raise ValueError(f"{len(rules)} rules, more than the platform takes in one write ({MAX_RULES})")
    for rule in rules:
        if not 1 <= len(rule["tool"]) <= 256 or not 1 <= len(rule["reason"]) <= 1000:
            raise ValueError(f"rule for {rule['tool']}.{rule['operation']} is out of the platform's bounds")
    return rules


# The code that renders each decision's reason: a change to it re-onboards every agent.
RENDER_CODE = Path(__file__).read_text()


def fingerprint(agent: dict, policy: str, connections: list[dict]) -> str:
    """What the decision depends on: the agent, its Connections (name and host) with the tools the platform
    lists for them (name, description, read-only flag) and their operations, the organisation policy
    and the code that renders the reasons."""
    held = sorted(
        [
            c["connection"],
            c.get("name"),
            c.get("host"),
            None
            if c.get("tools") is None
            else sorted([t["name"], t.get("description") or "", bool(t.get("readOnly"))] for t in c["tools"]),
            {k: sorted(v) for k, v in (c.get("operations") or {}).items()},
        ]
        for c in connections
    )
    material = json.dumps([agent["name"], agent["description"], policy, held, RENDER_CODE])
    return hashlib.sha256(material.encode()).hexdigest()[:16]


def state_entry(agent: dict, status: str, fp: str, connections: dict | None = None, error: str | None = None) -> dict:
    """An agent's onboarding state: its status and fingerprint, and, once decided, each
    Connection's id, name, host and decided tools."""
    entry: dict[str, Any] = {
        "name": agent["name"],
        "status": status,
        "fingerprint": fp,
        "connections": connections or {},
    }
    if error:
        entry["error"] = error
        entry["failed_at"] = time.time()
    return entry


def sentry_agents(live: dict) -> dict:
    """The agents with Sentry on (``spec.sentry: true``), as sentry's facts."""
    return {i: load_agent_cr(cr) for i, cr in live.items() if cr.get("spec", {}).get("sentry") is True}


def onboard(api: SentryApi, agent: dict, connections: list[dict], policy: str, decide_fn: DecideFn = decide) -> dict:
    """Decide each of the agent's MCP Connections, whatever its host, from the tools and operations
    the platform lists for it, and write its tool rules to the platform. A Connection whose tools
    the platform has not read yet is skipped until it has. Returns each decided Connection's state;
    raises when the Rules Builder or the platform fails."""
    out = {}
    for conn in sorted(connections, key=lambda c: c["connection"]):
        name = conn.get("name") or conn["connection"]
        if conn.get("tools") is None:
            log("tools-not-read", agent=agent["id"], connection=conn["connection"], name=name, host=conn.get("host"))
            continue
        decided = decide_fn(agent, {**conn, "name": name}, policy)
        rules = tool_rules(decided)
        answer = api.put_rules(agent["id"], conn["connection"], rules)
        log(
            "rules-written",
            agent=agent["id"],
            connection=conn["connection"],
            rules=len(rules),
            written=answer.get("written"),
            unchanged=answer.get("unchanged"),
            removed=answer.get("removed"),
            skipped=answer.get("skipped") or [],
        )
        out[conn["connection"]] = {
            "name": name,
            "host": conn.get("host"),
            "generated_at": decided["generated_at"],
            "tools": {
                n: {
                    "effect": t["effect"],
                    "basis": t["basis"],
                    "reason": t["reason"],
                    "limited": t.get("limited", True),
                    "tool": t["tool"],
                    "operation": t["operation"],
                }
                for n, t in decided["tools"].items()
            },
        }
    return out


def held_description_rules(connections: list[dict]) -> dict[str, list]:
    """The rules from the description the platform holds on each of the agent's Connections, order-free."""
    return {
        c["connection"]: sorted(
            [r["tool"], r.get("operation") or "", r["mode"], r.get("reason") or ""]
            for r in c.get("rules") or []
            if r.get("origin") == "description"
        )
        for c in connections
    }


def held_now(api: SentryApi, agent_id: str) -> dict[str, list] | None:
    """What the platform holds right after a write, so a later loop can tell when it is gone; None when the platform
    could not be read, which the next loop then repairs."""
    try:
        return held_description_rules(api.connections(agent_id))
    except Exception:  # noqa: BLE001 - only the comparison is lost
        return None


def rewrite_if_missing(api: SentryApi, store: StateStore, agents: dict, agent_id: str, connections: list[dict]) -> None:
    """the platform no longer holds the description rules the last write left, as when a Connection's tool
    mode was set, which clears every grant's rules on purpose: write the decided rules again, with no
    LLM. A rule a person set meanwhile still wins in the platform."""
    known = agents[agent_id]
    held = held_description_rules(connections)
    if known.get("held") == held:
        return
    for conn_id, conn in sorted(known.get("connections", {}).items()):
        if conn_id not in held:
            continue
        rules = tool_rules({"tools": conn["tools"]})
        try:
            answer = api.put_rules(agent_id, conn_id, rules)
        except Exception as err:  # noqa: BLE001 - tried again next loop
            log(
                "rules-rewrite-failed",
                agent=agent_id,
                connection=conn_id,
                error=type(err).__name__,
                detail=str(err)[:300],
            )
            return
        log(
            "rules-rewritten",
            agent=agent_id,
            connection=conn_id,
            rules=len(rules),
            written=answer.get("written"),
            skipped=answer.get("skipped") or [],
        )
    known["held"] = held_now(api, agent_id)
    store.save_data(agents)


def step(
    kube: Agents,
    store: StateStore,
    api: SentryApi,
    agents: dict,
    policy: str,
    *,
    decide_fn: DecideFn = decide,
    seen: dict | None = None,
    retry_seconds: float = 60.0,
) -> dict:
    """One loop of the onboarding: drop the agents deleted or turned off, and onboard each agent
    with Sentry on whose fingerprint changed (or whose failed onboarding is due for a retry).
    ``agents`` is the state, updated in place. ``seen``, when given, keeps each agent's Connections
    as the platform last listed them (for the company policy's operations). Returns the agents with Sentry on."""
    seen = {} if seen is None else seen
    live = {cr["metadata"]["name"]: cr for cr in kube.agents()}
    enforcing = sentry_agents(live)

    for gone in sorted(set(seen) - set(enforcing)):
        seen.pop(gone)
    for gone in sorted(set(agents) - set(enforcing)):
        agents.pop(gone)
        log("dropped", agent=gone, reason="deleted" if gone not in live else "sentry off")
        store.save_data(agents)

    for agent_id, agent in sorted(enforcing.items()):
        known = agents.get(agent_id)
        retry_due = (
            not known or known.get("status") != "failed" or time.time() - known.get("failed_at", 0) >= retry_seconds
        )
        if known and not known.get("fingerprint") and not retry_due:
            continue  # the platform's Connections could not be read: ask again after the retry period
        try:
            connections = api.connections(agent_id)
        except Exception as err:  # noqa: BLE001 - the platform unreachable or refusing: the onboarding failed
            if known and (known.get("status") == "decided" or not retry_due):
                continue  # keep what the platform holds; ask again next loop
            agents[agent_id] = state_entry(agent, "failed", "", error=str(err)[:300])
            log("onboarding-failed", agent=agent_id, error=type(err).__name__, detail=str(err)[:300])
            continue
        seen[agent_id] = connections
        fp = fingerprint(agent, policy, connections)
        if known and known.get("fingerprint") == fp and known.get("status") == "decided":
            rewrite_if_missing(api, store, agents, agent_id, connections)
            continue
        if known and known.get("fingerprint") == fp and not retry_due:
            continue
        if not agent["description"]:
            agents[agent_id] = state_entry(agent, "failed", fp, error="the agent has no description")
            log("no-description", agent=agent_id, name=agent["name"])
            continue

        agents[agent_id] = state_entry(agent, "pending", fp)
        log("onboarding", agent=agent_id, name=agent["name"], reason="new" if not known else "changed")
        started = time.time()
        try:
            decided = onboard(api, agent, connections, policy, decide_fn)
        except Exception as err:  # noqa: BLE001 - any Rules Builder or the platform failure: retried later
            agents[agent_id] = state_entry(agent, "failed", fp, error=str(err)[:300])
            log("onboarding-failed", agent=agent_id, error=type(err).__name__, detail=str(err)[:300])
            continue
        agents[agent_id] = state_entry(agent, "decided", fp, connections=decided)
        agents[agent_id]["held"] = held_now(api, agent_id)
        store.save_data(agents)
        decisions = [t for c in decided.values() for t in c["tools"].values()]
        allowed = sorted(n for c in decided.values() for n, t in c["tools"].items() if t["effect"] == "allow")
        log(
            "onboarded",
            agent=agent_id,
            name=agent["name"],
            seconds=round(time.time() - started, 1),
            connections=sorted(decided),
            allowed=allowed,
            denied=len(decisions) - len(allowed),
        )
    return enforcing
