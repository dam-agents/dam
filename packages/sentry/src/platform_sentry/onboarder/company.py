"""The company step: the company security policy an Operator writes, kept current as rules.

The policy is read from the internal Sentry API and split once per version into role rules and
data rules (Sentry's policy split, ``sentry.policy_split``). The role rules, who may do what, go to
the platform as its company rules (``PUT /internal/sentry/company-rules``), which the platform's
own policy decides every call from; they are written again whenever the platform does not hold
them. The data rules, which data may go where, never go to the platform: they go to Sentry's rule
store, with the sentences the split could not write, and its OPA serves them (``data_rules``); the
data check decides each call the gate asks it about from them. They are written again whenever the
store does not hold them.

The split is matched against the realm's roles, read through sentry's identity-provider protocol
(``sentry.idp.RealmRoles``), and against Sentry's rule catalogue and rule vocabulary (its schema and
entity list), which sentry ships and reads in-process (``ShippedCatalogue``): no other service is
asked.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

# The split is sentry's. Read from sentry.policy_split itself, so a patch on sentry's module reaches
# this code.
import sentry.policy_split as company_policy
from sentry.idp import RealmRoles
from sentry.llm import LLMSettings

from . import data_rules
from .clients import ApiError, SentryApi
from .log import log
from .onboarding import scopes_of
from .state import StateStore

# The code that splits the company policy, sentry's ``sentry.policy_split``: a change to it splits the
# policy again.
RENDER_COMPANY = "".join(p.read_text() for p in sorted(Path(company_policy.__file__).parent.glob("*.py")))
# The most operations, and the most Agents, the api-server takes in one rule (COMPANY_RULE_MAX_ITEMS).
RULE_MAX_ITEMS = 100


def _parts(items: list) -> list[list]:
    """``items`` in parts of at most ``RULE_MAX_ITEMS``; an empty list, which covers every one, stays
    one empty part, and no other part is ever empty."""
    return [items[i : i + RULE_MAX_ITEMS] for i in range(0, len(items), RULE_MAX_ITEMS)] or [[]]


def cut(rule: dict) -> list[dict]:
    """A rule over the api-server's item limit as several rules with the same text, kind, roles and,
    for a company rule, Agents, that cover together what it covers: one per part of its operations
    and, for a company rule, per part of its Agents. Its roles are never cut, since two restricts
    with part of the roles each would ask for both: a rule over 100 roles stays one, and the
    api-server refuses it."""
    agent_parts = _parts(rule["agents"]) if "agents" in rule else [None]
    return [
        {**rule, "operations": ops, **({} if agents is None else {"agents": agents})}
        for ops in _parts(rule["operations"])
        for agents in agent_parts
    ]


def ids_by_name(enforcing: dict) -> dict[str, list[str]]:
    """The ids of the Agents with Sentry on, by their name, each name's ids in order. A name is not
    unique: a rule that names an Agent covers every Agent of that name."""
    out: dict[str, list[str]] = {}
    for agent_id, agent in sorted(enforcing.items()):
        out.setdefault(agent["name"], []).append(agent_id)
    return out


def company_operations(connections: list[dict]) -> tuple[dict[str, str], dict[str, list[dict]]]:
    """The operations the company policy is split against, from the Connections the agents with
    Sentry on hold, as the platform lists them: ``<connection name>.<tool>`` (``.<operation>`` for a tool the platform
    decides per operation) with its description; and, for each name, the {host, tool, operation} it
    is on each host a Connection of that name reaches. A Connection whose tools the platform has not read yet
    adds none. A name two different tools or operations give (a Connection ``A.B`` with a tool ``c``
    beside a Connection ``A`` with a tool ``B.c``) is kept by the first by Connection name; the
    other is left out, and logged."""
    ops: dict[str, str] = {}
    where: dict[str, list[dict]] = {}
    owner: dict[str, tuple] = {}
    for conn in sorted(connections, key=lambda c: (c.get("name") or "", c.get("host") or "", c["connection"])):
        if conn.get("tools") is None or not conn.get("name"):
            continue
        for scope, meta in sorted(scopes_of(conn).items()):
            name = f"{conn['name']}.{scope}"
            what = (conn["name"], meta["tool"], meta["operation"])
            if owner.setdefault(name, what) != what:
                log("scope-name-taken", connection=conn["connection"], name=name, tool=what[1], operation=what[2])
                continue
            ops.setdefault(name, meta["description"])
            target = {"host": conn.get("host"), "tool": meta["tool"], "operation": meta["operation"]}
            if target not in where.setdefault(name, []):
                where[name].append(target)
    return ops, where


def company_rules_of(
    found: company_policy.Split, ids: dict[str, list[str]], where: dict[str, list[dict]]
) -> list[dict]:
    """The split's access-control rules (its role rules) as the platform's company rules: each sentence, its
    kind (grant or restrict), the operations it covers ({host, tool, operation} on each Connection's
    own host, operation None for the whole tool), the agents it covers by id (every Agent of each
    name it names), and its roles; a rule over the api-server's item limit as several (``cut``).
    Data rules never go to the platform: they go to the data check."""
    out = []
    for rule in found.role_rules:
        out += cut(
            {
                "text": rule.text,
                "kind": rule.kind,
                "operations": rule_operations(rule, where),
                "agents": sorted({i for a in rule.agents for i in ids.get(a, [])}),
                "roles": sorted(rule.roles),
            }
        )
    return out


def rule_operations(rule: company_policy.RoleRule, where: dict[str, list[dict]]) -> list[dict]:
    """The {host, tool, operation} a role rule covers, on each Connection's own host; none listed:
    every operation."""
    return [target for name in sorted(rule.operations) for target in where.get(name, [])]


def comparable_operations(rule: dict) -> list:
    return sorted((o["host"], o["tool"], o["operation"] or "") for o in rule["operations"])


def _comparable(rules: list[dict]) -> list:
    """Company rules in an order-free form, to tell whether the platform holds what Sentry would write (a
    rule the platform holds with no kind, written before rules had one, is not)."""
    return [
        [
            r["text"],
            r.get("kind"),
            comparable_operations(r),
            sorted(a["id"] if isinstance(a, dict) else a for a in r["agents"]),
            sorted(r["roles"]),
        ]
        for r in rules
    ]


def write_company_rules(api: SentryApi, policy: dict, rules: list[dict]) -> bool:
    """Write the version's company rules to the platform unless it holds them already. Returns
    whether the platform holds them afterwards; a stale version (the operator saved again) is left to the next loop.
    Before any policy is saved (version 0) the platform has no version to hold rules for, and none to write."""
    if policy["version"] == 0 and not rules:
        return True
    if policy.get("rulesVersion") == policy["version"] and _comparable(policy.get("rules") or []) == _comparable(rules):
        return True
    try:
        answer = api.put_company_rules(policy["version"], rules)
    except ApiError as err:
        if err.status == 409:
            log("company-rules-stale", version=policy["version"])
            return False
        raise
    log(
        "company-rules-written",
        version=policy["version"],
        rules=answer.get("written"),
        reason="split" if policy.get("rulesVersion") != policy["version"] else "missing or changed in the platform",
    )
    return True


class ShippedCatalogue:
    """Sentry's rule catalogue and rule vocabulary, as the split reads them: the ones sentry ships
    (``company_policy.shipped_catalogue``, ``company_policy.shipped_vocabulary``), read in-process."""

    def __repr__(self) -> str:
        return "ShippedCatalogue()"

    def fetch(self) -> dict:
        return company_policy.shipped_catalogue()

    def vocabulary(self) -> company_policy.DgVocabulary:
        return company_policy.shipped_vocabulary()


def company_step(
    store: StateStore,
    roles: RealmRoles,
    catalogue: ShippedCatalogue,
    state: dict,
    connections: list[dict],
    enforcing: dict,
    api: SentryApi,
    data: data_rules.DataRules,
    retry_seconds: float = 60.0,
    llm: LLMSettings | None = None,
) -> dict:
    """Keep the company rules current. A new policy version is split once (one LLM pass). Its
    access-control rules are written to the platform, which decides every call from them, and its
    data rules to the rule store, which the data check decides each call's data from; each is
    written again, with no LLM, whenever its holder does not hold it. The data rules are written
    whatever the platform answered to the access rules; a refusal (a rule over 100 roles, more than
    200 rules) then raises, and the platform keeps the earlier version's access rules. While a version is being
    split, or when it could not be (the split failed), and when the store refuses a write, the
    platform and the store keep the earlier version's rules. The operations are those of the
    Connections the agents with Sentry on hold (``connections``, as the API lists them); a change
    to them splits the policy again. ``state`` is updated in place, so a write that raises after a
    split keeps the split for the next loop. ``llm`` is the LLM's settings; none given, the ``LLM_*``
    environment's. The realm roles are read on every call, so a role created later splits the
    policy again; a realm that cannot be read raises, and the earlier rules hold."""
    policy = api.company_policy()
    ids = ids_by_name(enforcing)
    ops, where = company_operations(connections)
    realm_roles = roles.role_names()
    material = hashlib.sha256(
        json.dumps([policy["text"], sorted(ids), sorted(ops.items()), sorted(realm_roles), RENDER_COMPANY]).encode()
    ).hexdigest()[:16]
    if state.get("material") != material or data_rules.old_split(state.get("split") or {}):
        log("company-policy-splitting", version=policy["version"], chars=len(policy["text"]))
        agents = {name: enforcing[agent_ids[0]]["description"] for name, agent_ids in ids.items()}
        try:
            catalogue_rules = catalogue.fetch()
            found = company_policy.split(
                policy["text"],
                ops,
                agents,
                realm_roles,
                catalogue_rules,
                catalogue.vocabulary(),
                policy_version=str(policy["version"]),
                settings=llm,
            )
        except Exception as err:  # noqa: BLE001 - a failed split: the earlier rules hold
            log("company-policy-failed", version=policy["version"], error=type(err).__name__, detail=str(err)[:300])
            return state
        found = company_policy.checked(found, ops, agents, realm_roles)
        state.clear()
        state.update({"material": material, "version": policy["version"], "split": found.model_dump()})
        store.save_company(state)
        log(
            "company-policy-split",
            version=policy["version"],
            role_rules=len(found.role_rules),
            data_rules=len(found.data_rules),
            unmatched=found.unmatched,
            unclear=[u.model_dump() for u in found.unclear],
        )
    if state.get("version") != policy["version"]:
        state["version"] = policy["version"]  # the same text saved again: the split holds
        store.save_company({k: v for k, v in state.items() if k != "data_failed"})
    found = company_policy.Split.model_validate(state["split"])
    try:
        write_company_rules(api, policy, company_rules_of(found, ids, where))
    finally:
        body = data_rules.write_body(found, state["version"], ids)
        data_rules.write_rules(data.store, data.opa, body, state, retry_seconds=retry_seconds)
    return state
