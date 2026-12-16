"""The agent policy step: each Agent's own policy split (a fake LLM at the split's seam, the real
quote, kind and name checks) into the platform's agent policy rules (a fake API on 127.0.0.1) and
that Agent's data rules in Sentry's rule store (in memory) and its OPA (faked), with the realm roles
from a fake provider and the rule catalogue from a fake."""

from __future__ import annotations

import json
import logging
import sys

import pytest
from sentry.policy_split import DataRule, RoleRule, Unclear
from sentry.policy_split.models import DataRetry, Draft, Quote

from platform_sentry.onboarder import agent_policy as agent_module
from platform_sentry.onboarder import data_rules
from platform_sentry.onboarder.clients import SentryApi
from platform_sentry.onboarder.log import LOGGER_NAME
from tests.onboarder.fakes import (
    TOKEN,
    FakeCatalogue,
    FakeRealmRoles,
    FakeState,
    cr,
    github,
    mcp_tool,
)
from tests.onboarder.helpers import service

# The split's real module, whose LLM seam the fake replaces.
SEAM = sys.modules["sentry.policy_split.split"]

CLOSE = "Only testers close an issue from this agent."
LABEL = "Developers may label issues."
DATA = "Personal data must not be sent to an untrusted external destination."
POLICY = f"{CLOSE} {LABEL} {DATA}"
QA = "Final QA review."
CLOSE_OP = {"host": "api.githubcopilot.com", "tool": "issue_write", "operation": "close"}
LABEL_OP = {"host": "api.githubcopilot.com", "tool": "issue_write", "operation": "label"}


def answer_for(text: str) -> Draft:
    """What the fake LLM finds in POLICY (and in any text that holds its sentences)."""
    rules: list = []
    if CLOSE in text:
        rules.append(RoleRule(text=CLOSE, kind="restrict", operations=["GitHub.issue_write.close"], roles=["tester"]))
    if LABEL in text:
        rules.append(RoleRule(text=LABEL, kind="grant", operations=["GitHub.issue_write.label"], roles=["developer"]))
    data = (
        [
            DataRule(
                text=DATA,
                regulatory_tags=["PII"],
                destination_categories=["external"],
                destination_trust_level="UNTRUSTED_EXTERNAL",
                outcome="block",
            )
        ]
        if DATA in text
        else []
    )
    return Draft(
        role_rules=rules, data_rules=data, unclear=[] if rules or data else [Unclear(text=text, reason="no rule")]
    )


@pytest.fixture
def llm(monkeypatch):
    """The split's LLM seam, faked: ``answer`` maps the policy text to the Split it answers (a quote's
    retry answers ``quote``); every call's facts are recorded, and ``error`` makes it fail."""
    box = {"answer": answer_for, "calls": [], "error": None, "quote": ""}

    def call(messages, schema=Draft, *, settings=None):
        if box["error"] is not None:
            raise box["error"]
        if schema is Quote:
            return Quote(text=box["quote"])
        if schema is DataRetry:  # a data sentence's retry: the same rules again
            return DataRetry(data_rules=box["answer"](box["calls"][-1]["text"]).data_rules)
        facts, text = messages[1].content.removeprefix("Facts:\n").split("\n\nPolicy:\n")
        box["calls"].append({"text": text, **json.loads(facts)})
        return box["answer"](text)

    monkeypatch.setattr(SEAM, "_split_call", call)
    return box


@pytest.fixture
def world(dam, stores, llm):
    """Two Agents with Sentry on (workbench with GitHub, qa-signoff with a Tracker), and a step."""
    store = FakeState()
    roles = FakeRealmRoles(["developer", "tester"])
    catalogue = FakeCatalogue()
    enforcing = {
        "agent-w": {"id": "agent-w", "name": "workbench", "description": "Works on issues."},
        "agent-q": {"id": "agent-q", "name": "qa-signoff", "description": QA},
    }
    seen = {
        "agent-w": [github()],
        "agent-q": [github("conn-t", host="mcp.tracker.example", name="Tracker", tools=["issue_read"], operations={})],
    }
    box = {"policies": {}, "retry": 60.0}

    def step() -> None:
        agent_module.agent_policy_step(
            store,
            roles,
            catalogue,
            box["policies"],
            enforcing,
            seen,
            SentryApi(dam.url, TOKEN),
            stores.data,
            retry_seconds=box["retry"],
        )

    return {
        "store": store,
        "roles": roles,
        "catalogue": catalogue,
        "enforcing": enforcing,
        "seen": seen,
        "box": box,
        "step": step,
    }


def sentences(body: dict | None) -> list[str]:
    """The sentences of a write the store holds."""
    return [r["source_text"] for r in (body or {}).get("rules") or []]


def empty(agent_id: str, version: int = 0) -> dict:
    """An Agent's write with no data rule."""
    return {
        "policy": {"name": "Agent policy", "version": str(version)},
        "scope": {"kind": "agent", "processing_agents": [agent_id]},
        "writer": "sentry",
        "rules": [],
        "unclear": [],
    }


def saved(dam, agent_id: str, text: str, version: int) -> None:
    """The owner saves a version of the Agent's policy in the platform."""
    dam.agent_policies[agent_id] = {**dam.agent_policy(agent_id), "text": text, "version": version}


def test_an_agents_rules_reach_dam_and_its_data_rules_dg_scoped_to_it(world, dam, stores, llm):
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    (put,) = dam.agent_rule_puts()
    assert put["path"] == "/internal/sentry/agents/agent-w/policy-rules" and put["auth"] == f"Bearer {TOKEN}"
    assert put["body"] == {
        "version": 1,
        "rules": [
            {"text": CLOSE, "kind": "restrict", "operations": [CLOSE_OP], "roles": ["tester"]},
            {"text": LABEL, "kind": "grant", "operations": [LABEL_OP], "roles": ["developer"]},
        ],
    }
    assert "DG-001" not in json.dumps(put["body"])
    (data,) = stores.writes("agent-w")
    body = stores.agent("agent-w")
    assert body["policy"] == {"name": "Agent policy", "version": "1"} and body["writer"] == "sentry"
    # The store names the Agent by its id: its scope, and every rule's processing agent.
    assert body["scope"] == {"kind": "agent", "processing_agents": ["agent-w"]}
    (written,) = body["rules"]
    assert written["source_text"] == DATA and written["processing_agents"] == [{"agent_name": "agent-w"}]
    assert written["data_items"] == [{"regulatory_tags": ["PII"]}]
    assert written["rule_decision"]["enforcement_type"] == "block"
    assert stores.organisation is None, "the company's data rules are left alone"
    assert stores.fake_opa.policies["data_governance"] == stores.rules.composed().rego
    # Split once, against that Agent alone: its own operations, and it as the only agent.
    (call,) = llm["calls"]
    assert call["text"] == POLICY and call["agents"] == {"workbench": "Works on issues."}
    # In that Agent's scope: its data rules carry it.
    assert call["policy_scope"] == {"kind": "agent", "processing_agents": ["workbench"]}
    (rule,) = world["box"]["policies"]["agent-w"]["split"]["data_rules"]
    assert rule["processing_agents"] == [{"agent_name": "workbench"}] and rule["source_text"] == DATA
    assert all(op.startswith("GitHub.") for op in call["operations"]) and "Tracker.issue_read" not in call["operations"]
    assert call["roles"] == ["developer", "tester"]
    # qa-signoff has no policy yet: nothing for it in the platform, and empty data rules.
    assert dam.agent_rule_puts("agent-q") == []
    assert stores.agents["agent-q"] == empty("agent-q")


def test_a_rule_naming_another_agent_or_its_operations_is_refused(world, dam, stores, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    other = "The QA sign-off agent is used by testers only."
    theirs = "Only testers read the tracker."
    llm["answer"] = lambda text: Draft(
        role_rules=[
            RoleRule(text=other, kind="restrict", agents=["qa-signoff"], roles=["tester"]),
            RoleRule(text=theirs, kind="restrict", operations=["Tracker.issue_read"], roles=["tester"]),
            RoleRule(text=CLOSE, kind="restrict", operations=["GitHub.issue_write.close"], roles=["tester"]),
        ]
    )
    saved(dam, "agent-w", f"{other} {theirs} {CLOSE}", 1)
    world["step"]()
    (put,) = dam.agent_rule_puts("agent-w")
    assert [r["text"] for r in put["body"]["rules"]] == [CLOSE]
    split = next(
        json.loads(r.getMessage())
        for r in caplog.records
        if '"agent-policy-split", "agent": "agent-w"' in r.getMessage()
    )
    assert split["agent"] == "agent-w" and split["unmatched"] == [other, theirs]


def test_grant_and_restrict_are_classified_and_an_unclear_kind_is_reported(world, dam, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    vague = "Testers handle closing."
    llm["answer"] = lambda text: Draft(
        role_rules=[
            RoleRule(text=vague, kind="unclear", operations=["GitHub.issue_write.close"], roles=["tester"]),
            *answer_for(text).role_rules,
        ]
    )
    saved(dam, "agent-w", f"{vague} {CLOSE} {LABEL}", 1)
    world["step"]()
    (put,) = dam.agent_rule_puts("agent-w")
    assert [(r["text"], r["kind"]) for r in put["body"]["rules"]] == [(CLOSE, "restrict"), (LABEL, "grant")]
    split = next(
        json.loads(r.getMessage())
        for r in caplog.records
        if '"agent-policy-split", "agent": "agent-w"' in r.getMessage()
    )
    assert split["unmatched"] == [f"kind unclear: {vague}"]


def test_version_0_writes_nothing_to_dam_and_empty_data_rules_with_no_llm(world, dam, stores, llm):
    world["step"]()
    world["step"]()
    assert dam.agent_rule_puts() == []
    assert stores.agents == {"agent-w": empty("agent-w"), "agent-q": empty("agent-q")}
    assert len(stores.rules.writes) == 2, "written once each"
    assert llm["calls"] == []


def test_a_change_splits_again_and_nothing_else_does(world, dam, llm):
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    world["step"]()
    assert len(llm["calls"]) == 1 and len(dam.agent_rule_puts("agent-w")) == 1

    saved(dam, "agent-w", f"{CLOSE} {DATA}", 2)  # new text
    world["step"]()
    assert len(llm["calls"]) == 2 and dam.agent_policies["agent-w"]["rulesVersion"] == 2

    saved(dam, "agent-w", f"{CLOSE} {DATA}", 3)  # the same text, a new version
    world["step"]()
    assert len(llm["calls"]) == 3 and dam.agent_policies["agent-w"]["rulesVersion"] == 3

    world["seen"]["agent-w"][0]["tools"].append(mcp_tool("list_issues"))  # a new tool
    world["step"]()
    assert len(llm["calls"]) == 4 and "GitHub.list_issues" in llm["calls"][-1]["operations"]

    world["roles"].roles.append("qa-lead")  # a new realm role
    world["step"]()
    assert len(llm["calls"]) == 5 and llm["calls"][-1]["roles"] == ["developer", "tester", "qa-lead"]

    world["step"]()
    assert len(llm["calls"]) == 5, "no change, no split"
    assert world["store"].agent_policies[-1]["agent-w"]["version"] == 3, "the split is kept in the state"


def test_rules_the_holders_lost_are_written_again_without_the_llm(world, dam, stores, llm):
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    dam.agent_policies["agent-w"] = {**dam.agent_policies["agent-w"], "rules": []}  # the platform lost them
    stores.rules.forget("agent-w")  # the store's database was reset
    world["step"]()
    assert len(llm["calls"]) == 1
    assert [p["body"]["version"] for p in dam.agent_rule_puts("agent-w")] == [1, 1]
    assert len(dam.agent_policies["agent-w"]["rules"]) == 2
    assert sentences(stores.agent("agent-w")) == [DATA] and len(stores.writes("agent-w")) == 2

    # A restart: the split comes back from the state; nothing is split again.
    world["box"]["policies"] = world["store"].load_agent_policies()
    dam.agent_policies["agent-w"] = {**dam.agent_policies["agent-w"], "rulesVersion": None, "rules": []}
    world["step"]()
    assert len(llm["calls"]) == 1 and len(dam.agent_rule_puts("agent-w")) == 3


def test_a_stale_version_is_left_to_the_next_loop(world, dam, llm, monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    saved(dam, "agent-w", POLICY, 2)
    real = SentryApi.agent_policy
    monkeypatch.setattr(
        SentryApi, "agent_policy", lambda self, i: {**real(self, i), "version": 1} if i == "agent-w" else real(self, i)
    )
    world["step"]()  # the platform read version 1, then the owner saved version 2: 409
    assert "agent-policy-rules-stale" in caplog.text
    assert dam.agent_policies["agent-w"]["rulesVersion"] is None
    monkeypatch.setattr(SentryApi, "agent_policy", real)
    world["step"]()
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 2 and len(llm["calls"]) == 2


def test_one_agents_failure_stops_no_other_agent(world, dam, stores, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    saved(dam, "agent-w", POLICY, 1)
    saved(dam, "agent-q", CLOSE, 1)
    llm["answer"] = lambda text: (
        (_ for _ in ()).throw(RuntimeError("llm down"))
        if text == POLICY
        else Draft(role_rules=[RoleRule(text=CLOSE, kind="restrict", roles=["tester"])])
    )
    world["step"]()
    assert dam.agent_rule_puts("agent-w") == [] and "agent-w" not in stores.agents
    (put,) = dam.agent_rule_puts("agent-q")
    assert put["body"]["rules"] == [{"text": CLOSE, "kind": "restrict", "operations": [], "roles": ["tester"]}]
    failed = [json.loads(r.getMessage()) for r in caplog.records if '"agent-policy-failed"' in r.getMessage()]
    assert [(f["agent"], f["error"], f["detail"]) for f in failed] == [("agent-w", "RuntimeError", "llm down")]

    # The failed split waits for the retry period; then it is tried again.
    llm["answer"] = answer_for
    world["step"]()
    assert dam.agent_rule_puts("agent-w") == []
    world["box"]["retry"] = 0.0
    world["step"]()
    assert len(dam.agent_rule_puts("agent-w")) == 1


def test_a_failed_split_keeps_the_agents_earlier_rules(world, dam, stores, llm):
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    saved(dam, "agent-w", CLOSE, 2)
    llm["error"] = RuntimeError("llm down")
    world["step"]()
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 1 and len(dam.agent_policies["agent-w"]["rules"]) == 2
    assert stores.agent("agent-w")["policy"]["version"] == "1"


def test_dam_refusing_one_agent_stops_no_other(world, dam, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.agent_policy_status["agent-q"] = 409  # Sentry turned off between the listing and the read
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    assert len(dam.agent_rule_puts("agent-w")) == 1 and "agent-q" not in stores.agents
    assert '"agent-policy-failed", "agent": "agent-q"' in caplog.text


def test_an_agents_rule_over_the_platforms_item_limit_is_written_as_several(world, dam, llm):
    """The api-server takes at most 100 operations in one rule: a rule over it is cut into rules
    with the same text, kind and roles, which cover together what it covers."""
    tools = [f"tool_{i:03}" for i in range(150)]
    world["seen"]["agent-w"] = [github(tools=tools, operations={})]
    llm["answer"] = lambda text: Draft(
        role_rules=[RoleRule(text=CLOSE, kind="restrict", operations=[f"GitHub.{t}" for t in tools], roles=["tester"])]
    )
    saved(dam, "agent-w", CLOSE, 1)
    world["step"]()
    (put,) = dam.agent_rule_puts("agent-w")
    rules = put["body"]["rules"]
    assert [(r["text"], r["kind"], r["roles"], len(r["operations"])) for r in rules] == [
        (CLOSE, "restrict", ["tester"], 100),
        (CLOSE, "restrict", ["tester"], 50),
    ]
    assert [o["tool"] for r in rules for o in r["operations"]] == tools
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 1


def test_an_agents_data_rules_are_written_when_the_platform_refuses_its_access_rules(world, dam, stores, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    roles = [f"role-{i:03}" for i in range(101)]
    world["roles"].roles[:] = roles
    llm["answer"] = lambda text: Draft(
        role_rules=[RoleRule(text=CLOSE, kind="restrict", operations=["GitHub.issue_write.close"], roles=roles)],
        data_rules=answer_for(DATA).data_rules,
    )
    saved(dam, "agent-w", f"{CLOSE} {DATA}", 1)
    world["step"]()
    assert dam.agent_policies["agent-w"]["rulesVersion"] is None, "refused: over 100 roles are never cut"
    assert sentences(stores.agent("agent-w")) == [DATA] and stores.agent("agent-w")["policy"]["version"] == "1"
    assert '"agent-policy-failed"' in caplog.text and "400" in caplog.text


def test_a_catalogue_that_cannot_be_read_fails_the_split_closed(world, dam, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    world["catalogue"].error = RuntimeError("the catalogue is unreadable")
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    assert llm["calls"] == [] and dam.agent_rule_puts() == [] and "the catalogue is unreadable" in caplog.text


def test_an_agent_turned_off_is_dropped_from_the_state(world, dam):
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    assert set(world["box"]["policies"]) == {"agent-w", "agent-q"}
    world["enforcing"].pop("agent-q")
    world["step"]()
    assert set(world["store"].agent_policies[-1]) == {"agent-w"}


def test_the_logs(world, dam, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    events = [json.loads(r.getMessage()) for r in caplog.records]
    mine = [(e["event"], e.get("agent")) for e in events if e.get("agent") == "agent-w"]
    assert mine == [
        ("agent-policy-splitting", "agent-w"),
        ("agent-policy-split", "agent-w"),
        ("agent-policy-rules-written", "agent-w"),
        ("data-rules-written", "agent-w"),
    ]
    written = next(e for e in events if e["event"] == "agent-policy-rules-written")
    assert written == {
        "event": "agent-policy-rules-written",
        "agent": "agent-w",
        "version": 1,
        "rules": 2,
        "reason": "split",
    }
    assert TOKEN not in caplog.text


def test_a_loop_keeps_company_and_agent_rules_and_reads_the_roles_once(monkeypatch, dam, stores, stub_prb):
    dam.connections["agent-w"] = [github(tools=["issue_read", "issue_write"])]
    dam.policy = {"text": "Only testers close an issue.", "version": 1, "rulesVersion": None, "rules": []}
    saved(dam, "agent-w", CLOSE, 1)
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    assert svc.run_once()
    assert svc.splits == ["Only testers close an issue.", CLOSE]
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 1
    assert stores.agent("agent-w") == empty("agent-w", 1)
    assert svc.roles.calls == 1, "the company step and the agent policies share one read a loop"


def test_the_company_step_failing_does_not_stop_the_agent_policies(monkeypatch, dam, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    saved(dam, "agent-w", CLOSE, 1)
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    monkeypatch.setattr(SentryApi, "company_policy", lambda self: (_ for _ in ()).throw(OSError("dam half down")))
    assert svc.run_once()
    assert "company-policy-unavailable" in caplog.text
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 1


def test_an_agents_rule_that_exempts_the_agent_itself_is_reported_not_kept(world, dam, stores, llm, caplog):
    """An agent's own policy whose exception names that agent would never fire, so sentry refuses
    the rule (s-and-p-team/sentry#18, B5): nothing reaches the store and the sentence is reported."""
    only = "Only qa-signoff may send personal data to an untrusted external destination."
    llm["answer"] = lambda text: Draft(
        data_rules=[
            DataRule(
                text=only,
                regulatory_tags=["PII"],
                destination_categories=["external"],
                destination_trust_level="UNTRUSTED_EXTERNAL",
                unless_agents=["workbench"],
                outcome="block",
            )
        ]
    )
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    saved(dam, "agent-w", only, 1)
    world["step"]()
    assert not (stores.agent("agent-w") or {}).get("rules")
    split = [r for r in caplog.records if "agent-policy-split" in r.getMessage()]
    assert split and only in split[-1].getMessage(), "the sentence is reported as unclear"


def test_a_write_the_store_refuses_is_logged_and_the_earlier_rules_stay(world, dam, stores, llm, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    saved(dam, "agent-w", POLICY, 1)
    world["step"]()
    saved(dam, "agent-w", f"{CLOSE} {DATA}", 2)
    stores.rules.refuse = ["rules[0]: unknown destination type(s): githb"]
    world["step"]()
    assert stores.agent("agent-w")["policy"]["version"] == "1", "the earlier rules stay in force"
    refused = [json.loads(r.getMessage()) for r in caplog.records if '"data-rules-refused"' in r.getMessage()]
    assert refused == [
        {
            "event": "data-rules-refused",
            "agent": "agent-w",
            "version": "2",
            "rules": 1,
            "errors": ["rules[0]: unknown destination type(s): githb"],
        }
    ]
    # The same write waits for the retry period; the platform's rules went on regardless.
    puts = len(stores.writes("agent-w"))
    world["step"]()
    assert len(stores.writes("agent-w")) == puts
    assert dam.agent_policies["agent-w"]["rulesVersion"] == 2
    stores.rules.refuse = None
    world["box"]["retry"] = 0.0
    world["step"]()
    assert stores.agent("agent-w")["policy"]["version"] == "2"


def test_an_agent_id_the_store_cannot_read_by_is_a_refused_write(stores, caplog):
    """The store refuses to read a scope that is no agent name, as it refuses to write one: no rules
    are written for it, the refusal is logged once a retry period, and nothing raises for the loop."""
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    body = data_rules.write_body(data_rules.company_policy.Split(), 1, {}, agent_id="")
    entry: dict = {}
    for _ in range(2):
        assert not data_rules.write_rules(stores.rules, stores.data.opa, body, entry, agent_id="")
    (line,) = [json.loads(r.getMessage()) for r in caplog.records if '"data-rules-refused"' in r.getMessage()]
    assert line["agent"] == "" and line["errors"]
    assert stores.writes("") == [] and stores.fake_opa.puts == []
