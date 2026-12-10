"""The data rules of a policy version, kept in Sentry's rule store and served by its OPA: the company
security policy's and each Agent's.

The split (``sentry.policy_split``) writes each data sentence as rules of Sentry's rule format,
each quoting its sentence, and reports the sentences it could not write (``unclear``). The
onboarder writes them to the rule store (``sentry.store.RuleStore``, Postgres in an install) as
one write per policy version and scope, through ``sentry.store.write_and_publish``:

- the company security policy's: scope ``organisation``;
- an Agent's own policy's: scope ``agent``, named by the Agent's id.

**The agent the rules name.** A rule's ``processing_agents`` and ``unless.processing_agents`` are
matched against the processing agent of each call, which the data check gives ``decide()`` as the
Agent's id (``agent-<16 hex>``). The split names agents by their names, as the policy text does;
each write gives them by id instead: an Agent's own scope is its id, and an exception naming an
agent names every Agent with Sentry on of that name. The id is unique and never changes when the
Agent is renamed; a name is neither.

**All or none.** The store checks the write, composes and compiles the whole policy with it, and
publishes it to OPA before it keeps it. A write it refuses (``WriteRefused``, with every reason) or
that OPA does not take (``PublishFailed``) is logged (``data-rules-refused``,
``data-rules-not-published``) and the rules in force stay as they were. The same write is not tried
again before the retry period. A write is made only when the store does not hold it already (a new
version, or the store reset).

**OPA serves what is stored.** OPA keeps its policies in memory, so after it restarts it serves
none, and every call the data check asks it about is undecided. ``keep_published`` compares the
policy OPA holds with what the store composes, once a loop, and publishes it again when they
differ, as ``sentry.store.publish_stored`` does at start.
"""

from __future__ import annotations

import hashlib
import json
import time
from dataclasses import dataclass
from typing import Any

import httpx

# The split is sentry's. Read from sentry.policy_split itself, so a patch on sentry's module reaches
# this code.
import sentry.policy_split as company_policy
from sentry.data_rules.opa import DEFAULT_DECISION_PATH, DEFAULT_POLICY_ID, OpaClient
from sentry.data_rules.written import AGENT, ORGANISATION, WriteRefused
from sentry.store import PublishFailed, RuleStore, publish, write_and_publish

from .log import log

WRITER = "sentry"
COMPANY_POLICY = "Company security policy"
AGENT_POLICY = "Agent policy"


class Opa:
    """Sentry's OPA, as the onboarder publishes to it: the policy it holds (``held``) and a client
    that publishes one (``client``). ``http`` is injectable, for a transport the tests fake."""

    def __init__(self, base_url: str, http: httpx.Client | None = None, timeout: float = 5.0) -> None:
        self.base_url = base_url.rstrip("/")
        self.http = http if http is not None else httpx.Client(base_url=self.base_url, timeout=timeout)
        self.client = OpaClient(http_client=self.http, decision_path=DEFAULT_DECISION_PATH, max_retries=0)

    def __repr__(self) -> str:
        return f"Opa({self.base_url!r})"

    def held(self, policy_id: str = DEFAULT_POLICY_ID) -> str | None:
        """The Rego OPA serves as ``policy_id``; None when it serves none. Raises when OPA cannot be
        reached or answers anything else."""
        response = self.http.get(f"/v1/policies/{policy_id}")
        if response.status_code == 404:
            return None
        response.raise_for_status()
        return (response.json().get("result") or {}).get("raw")


@dataclass
class DataRules:
    """Where the data rules go: the rule store that keeps them and the OPA that serves them."""

    store: RuleStore
    opa: Opa


def ids_by_name(enforcing: dict) -> dict[str, list[str]]:
    """The ids of the Agents with Sentry on, by their name."""
    out: dict[str, list[str]] = {}
    for agent_id, agent in sorted(enforcing.items()):
        out.setdefault(agent["name"], []).append(agent_id)
    return out


def _by_id(rule: dict, ids: dict[str, list[str]], agent_id: str | None) -> dict:
    """One rule of the split as the store takes it: its agents by id."""
    out = json.loads(json.dumps(rule))
    if agent_id is not None:
        out["processing_agents"] = [{"agent_name": agent_id}]
    else:
        out.pop("processing_agents", None)
    unless = out.get("unless") or {}
    if unless.get("processing_agents"):
        named = []
        for name in unless["processing_agents"]:
            for i in ids.get(name, [name]):
                if i not in named:
                    named.append(i)
        unless["processing_agents"] = named
    return out


def write_body(
    found: company_policy.Split, version: int, ids: dict[str, list[str]], agent_id: str | None = None
) -> dict:
    """The split's data rules and unclear sentences as the write of one policy version: the
    company's, or with ``agent_id`` that Agent's. A split saved before rules were written from
    text (``{text, dg_rules}``) has no rule the store takes, and writes none."""
    rules = [_by_id(r, ids, agent_id) for r in found.data_rules if "source_text" in r]
    unclear = [
        {"text": u.text.strip(), "reason": u.reason.strip()}
        for u in found.unclear
        if u.text.strip() and u.reason.strip()
    ]
    return {
        "policy": {"name": COMPANY_POLICY if agent_id is None else AGENT_POLICY, "version": str(version)},
        "scope": {"kind": ORGANISATION} if agent_id is None else {"kind": AGENT, "processing_agents": [agent_id]},
        "writer": WRITER,
        "rules": rules,
        "unclear": unclear,
    }


def _canonical(body: dict[str, Any]) -> str:
    return json.dumps({k: body.get(k) for k in ("policy", "scope", "writer", "rules", "unclear")}, sort_keys=True)


def write_rules(
    store: RuleStore, opa: Opa, body: dict, entry: dict, agent_id: str | None = None, retry_seconds: float = 60.0
) -> bool:
    """Write the version's data rules to the store, and publish the policy they compose to OPA,
    unless the store holds them already. Returns whether the store holds them afterwards. A write
    the store refuses or OPA does not take is logged, leaves the rules as they were, and is not
    tried again before ``retry_seconds`` (``entry["data_failed"]``, in memory only). A scope the
    store refuses to read (an Agent id that is not a name) is such a refused write: no rules are
    written for it. Raises when the store cannot be reached."""
    scope_kind, agent_name = (ORGANISATION, "") if agent_id is None else (AGENT, agent_id)
    scope = {} if agent_id is None else {"agent": agent_id}
    digest = hashlib.sha256(_canonical(body).encode()).hexdigest()[:16]
    failed = entry.get("data_failed") or {}
    waiting = failed.get("digest") == digest and time.time() - failed.get("at", 0) < retry_seconds
    try:
        held = store.stored(scope_kind, agent_name)
        if held is not None and _canonical(held.stored_form()) == _canonical(body):
            entry.pop("data_failed", None)
            return True
        if waiting:
            return False
        write_and_publish(store, body, scope_kind=scope_kind, agent_name=agent_name, opa=opa.client)
    except (WriteRefused, PublishFailed) as err:
        if waiting:
            return False
        entry["data_failed"] = {"digest": digest, "at": time.time()}
        refused = isinstance(err, WriteRefused)
        # A refusal of OPA's says why in its detail (a compile error, say): the policy's text,
        # never a call's data.
        log(
            "data-rules-refused" if refused else "data-rules-not-published",
            **scope,
            version=body["policy"]["version"],
            rules=len(body["rules"]),
            errors=list(err.errors) if refused else [str(err)[:300]],
            **({} if refused or not err.detail else {"detail": err.detail[:300]}),
        )
        return False
    entry.pop("data_failed", None)
    log(
        "data-rules-written",
        **scope,
        version=body["policy"]["version"],
        rules=len(body["rules"]),
        unclear=[u["text"] for u in body["unclear"]],
        reason="missing" if held is None else "split" if held.policy != body["policy"] else "changed",
    )
    return True


def keep_published(store: RuleStore, opa: Opa) -> bool:
    """Publish what the store composes to OPA when OPA does not serve it (OPA restarted, or a
    publish was lost). Returns whether it published. Raises when the store or OPA cannot be reached,
    or OPA does not take the policy."""
    composed = store.composed()
    held = opa.held()
    if held == composed.rego:
        return False
    publish(composed.rego, opa.client)
    log("data-rules-published", reason="missing" if held is None else "changed")
    return True


def old_split(split: dict[str, Any]) -> bool:
    """A split saved before rules were written from text: its data rules are ``{text, dg_rules}``,
    which the store does not take, so it is split again."""
    return any("dg_rules" in r for r in split.get("data_rules") or [])
