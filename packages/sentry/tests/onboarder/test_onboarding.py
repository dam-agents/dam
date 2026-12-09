"""The platform integration onboards each agent with Sentry on: its description, through the Policy Rules
Builder (its LLM call stubbed), to the tool rules of each of its MCP Connections in the platform (a fake on
127.0.0.1). No cluster and no LLM."""

from __future__ import annotations

import json
import logging
import re
from pathlib import Path

import pytest
from sentry.rules_builder.graph import build_role_rules as REAL_BUILD_ROLE_RULES

from platform_sentry import onboarder as dam_package
from platform_sentry.onboarder import company, onboarding
from platform_sentry.onboarder.clients import SentryApi
from platform_sentry.onboarder.log import LOGGER_NAME
from platform_sentry.onboarder.org_policy import organisation_policy
from tests.onboarder.conftest import decide_as
from tests.onboarder.fakes import (
    OPERATIONS,
    POLICY,
    SERVER_TOOLS,
    TOKEN,
    WORKBENCH,
    FakeApi,
    FakeKube,
    cr,
    github,
    mcp_tool,
)

PACKAGE = Path(dam_package.__file__).resolve().parent
MECHANISM = re.compile(r"\b(sentry|stores|opa|rego|policy service|sidecar|prb)\b", re.IGNORECASE)


def run(
    dam: FakeApi, kube: FakeKube, state: dict, token: str = TOKEN, seen: dict | None = None, retry_seconds: float = 60.0
) -> dict:
    return onboarding.step(kube, kube, SentryApi(dam.url, token), state, POLICY, seen=seen, retry_seconds=retry_seconds)


def description_sentences() -> set[str]:
    return set(re.split(r"(?<=[.!?])\s+", WORKBENCH))


def test_onboarding_writes_the_rules_to_dam(dam):
    dam.connections["agent-w"] = [github(tools=["issue_read", "issue_write", "add_issue_comment", "search_issues"])]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)

    get, put, reread = dam.requests
    assert (reread["method"], reread["path"]) == ("GET", get["path"]), "what the platform holds after the write is read"
    assert (get["method"], get["path"], get["auth"]) == (
        "GET",
        "/internal/sentry/agents/agent-w/tool-rules",
        f"Bearer {TOKEN}",
    )
    assert put["path"] == "/internal/sentry/agents/agent-w/connections/conn-1/tool-rules"
    assert put["auth"] == f"Bearer {TOKEN}"
    rules = {(r["tool"], r["operation"]): r for r in put["body"]["rules"]}
    assert set(put["body"]) == {"rules"}
    # An allow for what the description grants; a block only where it states a limit. A tool or
    # operation it does not name (search_issues, issue_write assign) gets no rule: it follows
    # the owner's default.
    assert set(rules) == {
        ("issue_read", None),
        ("add_issue_comment", None),
        ("issue_write", "label"),
        ("issue_write", "close"),
    }
    assert ("issue_write", None) not in rules
    assert rules[("issue_read", None)]["mode"] == "allow"
    assert rules[("issue_write", "label")]["mode"] == "allow"
    assert rules[("issue_write", "close")]["mode"] == "block"
    assert all(set(r) == {"tool", "operation", "mode", "reason"} for r in rules.values())

    # The reasons are the description's own sentences, verbatim.
    assert rules[("issue_write", "close")]["reason"] == "It never closes issues."
    assert rules[("add_issue_comment", None)]["reason"].startswith("It reads and summarizes issues, posts comments")
    for rule in rules.values():
        assert set(re.split(r"(?<=[.!?])\s+", rule["reason"])) <= description_sentences()

    assert state["agent-w"]["status"] == "decided"
    assert set(state["agent-w"]["connections"]) == {"conn-1"}
    assert kube.saved and "rego" not in json.dumps(kube.saved[-1])

    # Nothing changed: no second onboarding.
    run(dam, kube, state)
    assert len(dam.puts()) == 1


def test_a_new_connection_onboards_again(dam):
    dam.connections["agent-w"] = [github()]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)
    dam.connections["agent-w"].append(github("conn-2"))
    run(dam, kube, state)
    assert [p["path"].split("/")[-2] for p in dam.puts()] == ["conn-1", "conn-1", "conn-2"]


def test_every_connection_on_every_host_gets_rules_from_the_description(dam, stub_prb):
    """#11: two Connections on different hosts are each decided, under their own names, and each
    gets the rules the description grants or limits."""
    dam.connections["agent-w"] = [
        github("conn-gh", tools=["issue_read", "issue_write"]),
        github(
            "conn-tr",
            host="mcp.tracker.example",
            name="Tracker",
            tools=["issue_read", "add_issue_comment"],
            operations={},
        ),
    ]
    state: dict = {}
    run(dam, FakeKube([cr("agent-w", sentry=True)]), state)
    puts = {
        p["path"].split("/")[-2]: {(r["tool"], r["operation"]): r["mode"] for r in p["body"]["rules"]}
        for p in dam.puts()
    }
    assert puts == {
        "conn-gh": {
            ("issue_read", None): "allow",
            ("issue_write", "label"): "allow",
            ("issue_write", "close"): "block",
        },
        "conn-tr": {("issue_read", None): "allow", ("add_issue_comment", None): "allow"},
    }
    scopes = [sorted(c) for c in stub_prb]
    assert ["GitHub.issue_read", "GitHub.issue_write.assign"] <= scopes[0][:2]
    assert scopes[1] == ["Tracker.add_issue_comment", "Tracker.issue_read"]
    decided = state["agent-w"]["connections"]
    assert {c: (d["name"], d["host"]) for c, d in decided.items()} == {
        "conn-gh": ("GitHub", "api.githubcopilot.com"),
        "conn-tr": ("Tracker", "mcp.tracker.example"),
    }
    assert set(state["agent-w"]["held"]) == {"conn-gh", "conn-tr"}


def test_no_host_connection_or_tool_catalogue_is_set_in_code():
    """#11, #12, #13: no host, Connection name, operation list or tool file in sentry's adapter."""
    for source in sorted(PACKAGE.glob("*.py")):
        code = source.read_text()
        for name in (
            "api.githubcopilot.com",
            "github-mcp",
            "MCP_HOST",
            "CONNECTION",
            "TOOLS_FILE",
            "github-mcp-tools.json",
        ):
            assert name not in code, f"{source.name} names {name}"
        for op in ("close", "reopen", "assign", "label", "edit"):
            assert f'"{op}"' not in code, f"{source.name} lists the operation {op}"
        assert '"issue_write"' not in code
    for attr in ("MCP_HOST", "CONNECTION", "TOOLS_FILE"):
        assert not hasattr(onboarding, attr)


def test_the_operations_decided_are_exactly_those_dam_names(dam, stub_prb):
    """#12: sentry decides each operation the platform names for a tool, and no other, as ``<tool>.<operation>``,
    with a short generic description unless the platform gives one."""
    dam.connections["agent-w"] = [
        github(tools=["issue_write", "issue_read"], operations={"issue_write": ["close", "lock"]})
    ]
    state: dict = {}
    run(dam, FakeKube([cr("agent-w", sentry=True)]), state)
    (scopes,) = stub_prb
    assert scopes == {
        "GitHub.issue_read": SERVER_TOOLS["issue_read"][1],
        "GitHub.issue_write.close": "close through issue_write",
        "GitHub.issue_write.lock": "lock through issue_write",
    }
    assert set(state["agent-w"]["connections"]["conn-1"]["tools"]) == {
        "issue_read",
        "issue_write.close",
        "issue_write.lock",
    }
    (put,) = dam.puts()
    assert {(r["tool"], r["operation"]) for r in put["body"]["rules"]} == {
        ("issue_read", None),
        ("issue_write", "close"),
    }

    # the platform names a new operation: the agent is decided again, with it.
    dam.connections["agent-w"][0]["operations"]["issue_write"].append("label")
    run(dam, FakeKube([cr("agent-w", sentry=True)]), state)
    assert "GitHub.issue_write.label" in stub_prb[-1]


def test_a_description_dam_gives_for_an_operation_is_used():
    conn = github(tools=["issue_write"], operations={"issue_write": {"close": "Close an issue.", "lock": ""}})
    assert {n: m["description"] for n, m in onboarding.scopes_of(conn).items()} == {
        "issue_write.close": "Close an issue.",
        "issue_write.lock": "lock through issue_write",
    }


def test_while_dam_has_not_read_the_tools_the_connection_is_skipped(dam, caplog, stub_prb):
    """#13: ``tools: null`` is skipped, and logged, until the platform has read the server's tools."""
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [
        github("conn-1", tools=None),
        github("conn-2", host="mcp.tracker.example", name="Tracker", tools=["issue_read"]),
    ]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)
    assert [p["path"].split("/")[-2] for p in dam.puts()] == ["conn-2"]
    assert set(state["agent-w"]["connections"]) == {"conn-2"}
    assert "tools-not-read" in caplog.text and "conn-1" in caplog.text
    assert all(not any(n.startswith("GitHub.") for n in c) for c in stub_prb)

    dam.connections["agent-w"][0]["tools"] = [mcp_tool("issue_read")]  # the platform read them
    run(dam, kube, state)
    assert [p["path"].split("/")[-2] for p in dam.puts()][-2:] == ["conn-1", "conn-2"]
    assert set(state["agent-w"]["connections"]) == {"conn-1", "conn-2"}


def test_a_tool_the_server_added_is_decided_at_the_next_onboarding(dam, stub_prb):
    """#13: a tool the server adds is decided from its own description; a tool without one gets an
    empty description."""
    dam.connections["agent-w"] = [github(tools=["issue_read", "list_tags"])]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)
    assert stub_prb[-1]["GitHub.list_tags"] == ""
    assert stub_prb[-1]["GitHub.issue_read"] == SERVER_TOOLS["issue_read"][1]

    dam.connections["agent-w"][0]["tools"].append(
        {"name": "ui_get", "readOnly": True, "description": "Get the state of a GitHub UI view."}
    )
    run(dam, kube, state)
    assert len(stub_prb) == 2
    assert stub_prb[-1]["GitHub.ui_get"] == "Get the state of a GitHub UI view."
    assert "ui_get" in state["agent-w"]["connections"]["conn-1"]["tools"]

    # A tool's description changing on the server decides it again too.
    dam.connections["agent-w"][0]["tools"][-1]["description"] = "Get a GitHub UI view."
    run(dam, kube, state)
    assert len(stub_prb) == 3


QA = (
    "Final QA review. It reads an issue and its history, posts the sign-off comment, and closes the issue as "
    "completed, or as not planned. It never relabels issues and never changes what an issue says."
)
QA_JOB = (
    "It reads an issue and its history, posts the sign-off comment, and closes the issue as completed, or as "
    "not planned."
)
QA_LIMIT = "It never relabels issues and never changes what an issue says."


def test_the_decision_alone_says_what_never_relabels_limits(dam, monkeypatch):
    """#14, qa-signoff: sentry's decision says "never relabels issues" limits issue_write.label, and
    get_label, which only reads labels, is not limited (here a deny the description does not state):
    the adapter blocks the one, with its sentence, and writes no rule for the other."""
    decide_as(
        monkeypatch,
        {
            "issue_read": ("allow", QA_JOB, False),
            "issue_write.close": ("allow", QA_JOB, False),
            "issue_write.label": ("deny", QA_LIMIT, True),
            "get_label": ("deny", None, False),
        },
    )
    dam.connections["agent-q"] = [github(tools=["issue_read", "issue_write", "get_label"])]
    run(dam, FakeKube([cr("agent-q", description=QA, sentry=True)]), {})
    (put,) = dam.puts()
    rules = {(r["tool"], r["operation"]): (r["mode"], r["reason"]) for r in put["body"]["rules"]}
    assert rules == {
        ("issue_read", None): ("allow", QA_JOB),
        ("issue_write", "close"): ("allow", QA_JOB),
        ("issue_write", "label"): ("block", QA_LIMIT),
    }


def test_a_limit_the_decision_states_blocks_even_a_tool_that_reads(dam, monkeypatch):
    """The adapter keeps no read-only exception of its own: a limit is what the decision says."""
    decide_as(monkeypatch, {"get_label": ("deny", "It never looks at labels.", True)})
    dam.connections["agent-q"] = [github(tools=["get_label"])]
    run(dam, FakeKube([cr("agent-q", description="Reads issues. It never looks at labels.", sentry=True)]), {})
    (put,) = dam.puts()
    assert put["body"]["rules"] == [
        {"tool": "get_label", "operation": None, "mode": "block", "reason": "It never looks at labels."}
    ]


def test_a_deny_without_a_limit_gets_no_rule(dam):
    """issue_write.reopen: the decision denies it but the description states no limit on it."""
    dam.connections["agent-w"] = [github(tools=["issue_write"])]
    state: dict = {}
    run(dam, FakeKube([cr("agent-w", sentry=True)]), state)
    (put,) = dam.puts()
    assert {(r["operation"], r["mode"]) for r in put["body"]["rules"]} == {("label", "allow"), ("close", "block")}
    reopen = state["agent-w"]["connections"]["conn-1"]["tools"]["issue_write.reopen"]
    assert (reopen["effect"], reopen["limited"]) == ("deny", False)


def test_a_tool_the_description_does_not_name_gets_no_rule(dam):
    dam.connections["agent-w"] = [github(tools=["issue_read", "list_tags", "search_code"])]
    run(dam, FakeKube([cr("agent-w", sentry=True)]), {})
    (put,) = dam.puts()
    assert {r["tool"] for r in put["body"]["rules"]} == {"issue_read"}


def test_an_agent_without_sentry_is_not_onboarded(dam, stub_prb):
    dam.connections["agent-a"] = [github()]
    state: dict = {}
    run(dam, FakeKube([cr("agent-a"), cr("agent-b", sentry=False), cr("agent-c", mcpPolicyEnforcement=True)]), state)
    assert dam.requests == [] and stub_prb == [] and state == {}


def test_an_agent_turned_off_or_deleted_is_dropped_without_calling_dam(dam):
    dam.connections["agent-w"] = [github()]
    dam.connections["agent-x"] = [github()]
    kube, state = FakeKube([cr("agent-w", sentry=True), cr("agent-x", sentry=True)]), {}
    run(dam, kube, state)
    assert set(state) == {"agent-w", "agent-x"}
    calls = len(dam.requests)
    kube.crs = [cr("agent-w", sentry=False)]
    run(dam, kube, state)
    assert state == {} and kube.saved[-1] == {}
    assert len(dam.requests) == calls


@pytest.mark.parametrize("where", ["get-401", "get-400", "put-400", "put-401"])
def test_dam_refusing_marks_the_onboarding_failed(dam, caplog, where):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github()]
    method, status = where.split("-")
    token = TOKEN
    if status == "401":
        token = "wrong-token-9c1d" if method == "get" else TOKEN
        if method == "put":
            dam.put_status = 401
    elif method == "get":
        dam.get_status = 400
    else:
        dam.put_status = 400
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state, token=token)

    assert state["agent-w"]["status"] == "failed"
    assert status in state["agent-w"]["error"]
    assert kube.saved == []
    logged = caplog.text
    assert "onboarding-failed" in logged and status in logged
    if status == "400":
        assert ("agent id is malformed" if method == "get" else "rule 3: bad mode") in logged
    assert TOKEN not in logged and "wrong-token-9c1d" not in logged

    # Not retried before the retry period, retried after.
    dam.get_status = dam.put_status = 200
    run(dam, kube, state)
    assert state["agent-w"]["status"] == "failed"
    run(dam, kube, state, retry_seconds=0)
    assert state["agent-w"]["status"] == "decided"


def test_an_agent_without_a_description_is_failed_and_dam_is_not_written(dam):
    dam.connections["agent-w"] = [github()]
    state: dict = {}
    run(dam, FakeKube([cr("agent-w", description="", sentry=True)]), state)
    assert state["agent-w"]["status"] == "failed" and dam.puts() == []


def test_an_allow_uses_its_basis_and_a_rule_without_one_the_description_capped(monkeypatch):
    long = "Reads issues. " + "x" * 2000
    decide_as(
        monkeypatch, {"issue_read": ("allow", "Reads issues.", False), "add_issue_comment": ("allow", None, False)}
    )
    agent = {"id": "a", "name": "a", "description": long}
    tools = onboarding.decide(agent, github(tools=["issue_read", "add_issue_comment", "search_code"]), POLICY)["tools"]
    assert tools["issue_read"]["reason"] == "Reads issues."
    assert tools["add_issue_comment"]["reason"] == long[:1000]
    assert tools["search_code"]["reason"] == long[:1000] and tools["search_code"]["basis"] == "no rule grants it"
    for t in tools.values():
        assert not MECHANISM.search(t["reason"]) and "for agent" not in t["reason"]


def test_no_regex_or_word_match_heuristic_remains_in_the_adapter():
    """#14: the reason and the limit come from sentry's decision, not from matching words."""
    for name in (
        "_NEGATION",
        "is_limit",
        "speaking_of",
        "sentences",
        "reason_for",
        "granting_sentence",
        "_GENERIC_TOOL_WORDS",
    ):
        assert not hasattr(onboarding, name), name
    code = Path(onboarding.__file__).read_text()
    assert "import re" not in code and "re.compile" not in code and "re.split" not in code
    assert 'get("readOnlyHint") and' not in code, "no read-only exception to a limit"


@pytest.mark.llm
def test_live_the_qa_signoff_limit_falls_on_label_not_get_label(monkeypatch):
    """Live LLM, deselected by default (``-m llm``): the real Policy Rules Builder, on qa-signoff's
    description and the built-in organisation policy, limits issue_write.label with its sentence and
    does not limit get_label."""
    import os

    missing = [k for k in ("LLM_BASE_URL", "LLM_MODEL", "LLM_API_KEY") if not os.environ.get(k)]
    if missing:
        pytest.skip(f"no LLM endpoint: {', '.join(missing)} not set")
    from sentry.rules_builder import graph

    monkeypatch.setattr(graph, "build_role_rules", REAL_BUILD_ROLE_RULES)

    agent = {"id": "qa-signoff", "name": "qa-signoff", "description": QA}
    tools = onboarding.decide(
        agent, github(tools=["issue_read", "issue_write", "get_label", "add_issue_comment"]), organisation_policy()
    )["tools"]
    label, get_label = tools["issue_write.label"], tools["get_label"]
    assert (label["effect"], label["limited"]) == ("deny", True)
    assert "never relabels" in label["reason"] and label["reason"] in QA
    assert not get_label["limited"]
    assert tools["issue_write.close"]["effect"] == "allow"


def test_description_rules_dam_cleared_are_written_again_without_the_llm(dam, stub_prb):
    """Setting a Connection's tool mode clears every grant's tool rules on purpose; the integration
    notices on its next loop and writes the rules it already decided again, with no LLM call."""
    dam.connections["agent-w"] = [github(tools=["issue_read", "issue_write", "add_issue_comment"])]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)
    (first,) = dam.puts()
    calls = len(stub_prb)
    run(dam, kube, state)
    assert len(dam.puts()) == 1, "nothing changed in the platform: nothing is written"

    dam.connections["agent-w"][0]["rules"] = []  # the owner set the Connection's tool mode
    run(dam, kube, state)
    assert len(dam.puts()) == 2
    assert dam.puts()[1]["body"] == first["body"]
    assert len(stub_prb) == calls, "the rules already decided are reused"
    run(dam, kube, state)
    assert len(dam.puts()) == 2


def test_a_description_rule_dam_holds_differently_is_written_again(dam):
    dam.connections["agent-w"] = [github(tools=["issue_read", "issue_write"])]
    kube, state = FakeKube([cr("agent-w", sentry=True)]), {}
    run(dam, kube, state)
    rules = dam.connections["agent-w"][0]["rules"]
    close = next(r for r in rules if r["operation"] == "close")
    close["mode"] = "allow"
    run(dam, kube, state)
    assert len(dam.puts()) == 2
    rewritten = {(r["tool"], r["operation"]): r["mode"] for r in dam.puts()[1]["body"]["rules"]}
    assert rewritten[("issue_write", "close")] == "block"


def test_the_connections_dam_listed_are_kept_for_the_company_policy(dam):
    dam.connections["agent-w"] = [github()]
    dam.connections["agent-x"] = [github("conn-2", host="mcp.tracker.example", name="Tracker")]
    seen: dict = {}
    kube = FakeKube([cr("agent-w", sentry=True), cr("agent-x", sentry=True)])
    run(dam, kube, {}, seen=seen)
    assert {a: [c["connection"] for c in cs] for a, cs in seen.items()} == {
        "agent-w": ["conn-1"],
        "agent-x": ["conn-2"],
    }
    kube.crs = [cr("agent-w", sentry=True)]
    run(dam, kube, {}, seen=seen)
    assert set(seen) == {"agent-w"}


def test_the_company_policy_decides_issue_write_per_operation():
    ops, _ = company.company_operations([github(tools=["issue_write", "add_issue_comment"])])
    assert sorted(n for n in ops if n.startswith("GitHub.issue_write")) == [
        f"GitHub.issue_write.{op}" for op in ("assign", "close", "create", "edit", "label", "reopen")
    ]
    assert "GitHub.issue_write" not in ops and "GitHub.add_issue_comment" in ops
    assert OPERATIONS["issue_write"]
