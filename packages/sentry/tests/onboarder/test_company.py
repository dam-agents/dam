"""The company step: the company security policy split (its LLM pass stubbed) into the platform's company
rules (a fake API on 127.0.0.1) and the data rules of Sentry's rule store (in memory) and its OPA
(faked at its HTTP boundary), with the realm roles from a fake provider of sentry's idp protocol and
the rule catalogue from a fake."""

from __future__ import annotations

import json
import logging

import pytest
import sentry.policy_split as company_policy
from sentry.policy_split.dg_rules import numbered

from platform_sentry.onboarder import company as company_module
from platform_sentry.onboarder.clients import ApiError, SentryApi
from platform_sentry.onboarder.log import LOGGER_NAME
from tests.onboarder.fakes import (
    OPERATIONS,
    SERVER_TOOLS,
    TOKEN,
    FakeApi,
    FakeCatalogue,
    FakeRealmRoles,
    FakeState,
    github,
    mcp_tool,
)

STORY = (
    "Only testers close an issue, and the QA sign-off agent is used by testers only. "
    "Personal data must not be sent to an untrusted external destination."
)
DATA_SENTENCE = "Personal data must not be sent to an untrusted external destination."
# The data sentence written as stores's catalogue rule DG-001 writes it.
PII_RULE = company_policy.DataRule(
    text=DATA_SENTENCE,
    regulatory_tags=["PII"],
    destination_categories=["external"],
    destination_trust_level="UNTRUSTED_EXTERNAL",
    event_type="external_sharing",
    outcome="block",
)


@pytest.fixture
def company(monkeypatch, dam, stores):
    """The company step with the split's LLM pass stubbed, against the fake API and the stores, with
    a catalogue of one rule and the realm roles of a fake provider."""
    splits: list[str] = []
    seen_ops: list[dict] = []
    seen_roles: list[list[str]] = []

    def split(
        text,
        operations,
        agents,
        roles,
        catalog,
        vocabulary,
        scope=company_policy.ORGANISATION,
        policy_version="",
        *,
        settings=None,
    ):
        splits.append(text)
        seen_ops.append(operations)
        seen_roles.append(roles)
        return company_policy.Split(
            role_rules=[
                company_policy.RoleRule(
                    text="Only testers close an issue.",
                    kind="restrict",
                    operations=["GitHub.issue_write.close"],
                    roles=["tester"],
                ),
                company_policy.RoleRule(
                    text="The QA sign-off agent is used by testers only.",
                    kind="restrict",
                    agents=["qa-signoff"],
                    roles=["tester"],
                ),
            ],
            data_rules=numbered(company_policy.template(PII_RULE, scope, policy_version)),
        )

    monkeypatch.setattr(company_policy, "split", split)
    store = FakeState()
    roles = FakeRealmRoles(["developer", "qa-lead", "tester"])
    catalogue = FakeCatalogue()
    enforcing = {"agent-q": {"name": "qa-signoff", "description": "Final QA review."}}
    connections = [github()]
    box = {"state": {}, "retry": 60.0}

    def step() -> None:
        box["state"] = company_module.company_step(
            store,
            roles,
            catalogue,
            box["state"],
            connections,
            enforcing,
            SentryApi(dam.url, TOKEN),
            stores.data,
            retry_seconds=box["retry"],
        )

    return {
        "splits": splits,
        "store": store,
        "step": step,
        "connections": connections,
        "operations": seen_ops,
        "roles": seen_roles,
        "roles_provider": roles,
        "catalogue": catalogue,
        "box": box,
        "enforcing": enforcing,
    }


def sentences(body: dict | None) -> list[str]:
    """The sentences of a write the store holds."""
    return [r["source_text"] for r in (body or {}).get("rules") or []]


def version(body: dict | None) -> str | None:
    return (body or {}).get("policy", {}).get("version")


def company_puts(dam: FakeApi) -> list[dict]:
    return [r for r in dam.puts() if r["path"] == "/internal/sentry/company-rules"]


def test_the_split_writes_only_access_control_rules_to_dam(dam, company, stores):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (put,) = company_puts(dam)
    assert put["auth"] == f"Bearer {TOKEN}"
    assert put["body"] == {
        "version": 1,
        "rules": [
            {
                "text": "Only testers close an issue.",
                "kind": "restrict",
                "operations": [{"host": "api.githubcopilot.com", "tool": "issue_write", "operation": "close"}],
                "agents": [],
                "roles": ["tester"],
            },
            {
                "text": "The QA sign-off agent is used by testers only.",
                "kind": "restrict",
                "operations": [],
                "agents": ["agent-q"],
                "roles": ["tester"],
            },
        ],
    }
    assert "DG-001" not in json.dumps(put["body"]) and "Personal data" not in json.dumps(put["body"])
    # The data rules go to the rule store instead, in its rule format, and OPA serves them.
    (body,) = stores.writes()
    assert body["policy"] == {"name": "Company security policy", "version": "1"}
    assert body["scope"] == {"kind": "organisation"} and body["writer"] == "sentry" and body["unclear"] == []
    (rule,) = body["rules"]
    assert rule["source_text"] == DATA_SENTENCE and rule["rule_id"] == "R1"
    assert rule["data_items"] == [{"regulatory_tags": ["PII"]}]
    assert rule["data_destinations"] == [
        {"data_destination_categories": ["external"], "data_destination_trust_level": "UNTRUSTED_EXTERNAL"}
    ]
    assert rule["rule_decision"]["enforcement_type"] == "block" and "processing_agents" not in rule

    company["step"]()
    assert len(company_puts(dam)) == 1 and company["splits"] == [STORY]
    assert len(stores.writes()) == 1, "the store holds it: not written again"
    assert stores.fake_opa.policies["data_governance"] == stores.rules.composed().rego


def test_the_split_takes_its_roles_from_the_realm_roles_provider(dam, company):
    """#18: the roles come only through sentry's idp layer: here a second provider, not Keycloak."""
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    assert company["roles"] == [["developer", "qa-lead", "tester"]]


def test_a_role_created_after_the_split_splits_the_policy_again(dam, company, monkeypatch):
    """A restrict on a role the realm does not hold yet is not enforced; once the role is created,
    the same text is split again and the restrict is written."""
    splits = []
    found = company_policy.Split(
        role_rules=[
            company_policy.RoleRule(
                text="Only auditors close an issue.",
                kind="restrict",
                operations=["GitHub.issue_write.close"],
                roles=["auditor"],
            )
        ]
    )
    monkeypatch.setattr(company_policy, "split", lambda text, *a, **k: splits.append(text) or found)
    dam.policy = {"text": "Only auditors close an issue.", "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    assert company_puts(dam)[-1]["body"]["rules"] == [], "no such role yet: the restrict is not enforced"

    company["roles_provider"].roles.append("auditor")
    company["step"]()
    assert len(splits) == 2, "a new realm role splits the same text again"
    assert [(r["text"], r["roles"]) for r in company_puts(dam)[-1]["body"]["rules"]] == [
        ("Only auditors close an issue.", ["auditor"])
    ]


def test_a_realm_that_cannot_be_read_splits_nothing_and_keeps_the_rules(dam, company, stores):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    held = (json.loads(json.dumps(dam.policy)), stores.organisation)

    def down():
        raise OSError("the realm cannot be read")

    company["roles_provider"].role_names = down
    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    with pytest.raises(OSError):
        company["step"]()
    assert company["splits"] == [STORY], "no split with no roles"
    assert dam.policy["rules"] == held[0]["rules"] and stores.organisation == held[1], "nothing removed"


def test_the_integration_has_no_keycloak_client_of_its_own():
    from pathlib import Path

    from platform_sentry import onboarder as dam

    for source in Path(dam.__file__).parent.glob("*.py"):
        code = source.read_text()
        assert "openid-connect" not in code and "client_credentials" not in code, source.name


def test_a_catalogue_that_cannot_be_read_keeps_the_earlier_rules(dam, company, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    company["catalogue"].error = RuntimeError("the catalogue is unreadable")
    company["step"]()
    assert "company-policy-failed" in caplog.text and "the catalogue is unreadable" in caplog.text
    assert company["splits"] == [STORY], "no split without the catalogue"
    assert company["box"]["state"]["version"] == 1
    assert version(stores.organisation) == "1" and dam.policy["rulesVersion"] == 1

    company["catalogue"].error = None
    company["step"]()
    assert version(stores.organisation) == "2" and dam.policy["rulesVersion"] == 2


def test_the_data_rules_are_written_again_when_the_store_lost_them(dam, company, stores):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    stores.rules.forget()  # the store's database was reset: written again, no new split
    company["step"]()
    assert [body["policy"]["version"] for body in stores.writes()] == ["1", "1"]
    assert sentences(stores.organisation) == [DATA_SENTENCE]
    assert company["splits"] == [STORY]

    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    company["step"]()
    assert version(stores.organisation) == "2" and len(company["splits"]) == 2


def test_a_policy_without_data_rules_writes_none_to_dg_and_reports_the_unclear(dam, company, stores, monkeypatch):
    unclear = company_policy.Unclear(
        text="What happens in HR stays in HR.", reason="names no data type or destination stores can match on"
    )
    monkeypatch.setattr(company_policy, "split", lambda *args, **kw: company_policy.Split(unclear=[unclear]))
    dam.policy = {"text": "What happens in HR stays in HR.", "version": 4, "rulesVersion": None, "rules": []}
    company["step"]()
    assert stores.organisation["rules"] == [] and version(stores.organisation) == "4"
    assert stores.organisation["unclear"] == [
        {"text": "What happens in HR stays in HR.", "reason": "names no data type or destination stores can match on"}
    ]


def test_before_any_policy_is_saved_dam_gets_nothing_and_dg_no_rules(dam, company, stores, monkeypatch):
    monkeypatch.setattr(company_policy, "split", lambda *args, **kw: company_policy.Split())
    dam.policy = {"text": "", "version": 0, "rulesVersion": None, "rules": []}
    company["step"]()
    company["step"]()
    assert company_puts(dam) == []
    assert stores.organisation["rules"] == [] and version(stores.organisation) == "0"
    assert len(stores.writes()) == 1


def test_a_new_version_replaces_the_rules_and_missing_ones_are_written_again(dam, company):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    company["step"]()
    assert [p["body"]["version"] for p in company_puts(dam)] == [1, 2]
    assert len(company["splits"]) == 2

    dam.policy = {**dam.policy, "rules": []}  # the platform lost its rules: written again, no new split
    company["step"]()
    assert len(company_puts(dam)) == 3 and len(company["splits"]) == 2

    dam.policy = {**dam.policy, "version": 3}  # the same text saved again: the split holds
    company["step"]()
    assert company_puts(dam)[-1]["body"]["version"] == 3 and len(company["splits"]) == 2


def test_a_stale_version_is_left_to_the_next_loop(dam, company, monkeypatch):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    real = SentryApi.company_policy
    monkeypatch.setattr(
        SentryApi,
        "company_policy",
        lambda self: {**real(self), "version": 1} if dam.policy["version"] == 2 else real(self),
    )
    dam.policy = {**dam.policy, "version": 2}
    company["step"]()
    assert dam.policy["rulesVersion"] is None
    monkeypatch.setattr(SentryApi, "company_policy", real)
    company["step"]()
    assert dam.policy["rulesVersion"] == 2


def test_the_company_policy_is_split_against_each_connections_tools_and_operations(dam, company):
    """The company step takes its operations from the Connections as the platform lists them, per Connection,
    and puts each operation on its own Connection's host."""
    company["connections"][:] = [
        github("conn-gh", tools=["issue_read", "issue_write"]),
        github("conn-tr", host="mcp.tracker.example", name="Tracker", tools=["issue_read"], operations={}),
        github("conn-new", host="mcp.new.example", name="New", tools=None),
    ]
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (ops,) = company["operations"]
    assert ops == {
        "GitHub.issue_read": SERVER_TOOLS["issue_read"][1],
        **{f"GitHub.issue_write.{op}": f"{op} through issue_write" for op in OPERATIONS["issue_write"]},
        "Tracker.issue_read": SERVER_TOOLS["issue_read"][1],
    }
    (put,) = company_puts(dam)
    assert put["body"]["rules"][0]["operations"] == [
        {"host": "api.githubcopilot.com", "tool": "issue_write", "operation": "close"}
    ]

    # A tool the server added is a new operation: the policy is split again.
    company["connections"][1]["tools"].append(mcp_tool("add_issue_comment"))
    company["step"]()
    assert len(company["splits"]) == 2 and "Tracker.add_issue_comment" in company["operations"][-1]


def test_an_operation_on_connections_of_one_name_on_two_hosts_covers_both(company, dam, monkeypatch):
    monkeypatch.setattr(
        company_policy,
        "split",
        lambda *args, **kw: company_policy.Split(
            role_rules=[
                company_policy.RoleRule(
                    text="Only testers read issues.",
                    kind="restrict",
                    operations=["GitHub.issue_read"],
                    roles=["tester"],
                )
            ]
        ),
    )
    company["connections"][:] = [
        github("conn-a", tools=["issue_read"]),
        github("conn-b", host="ghe.example.com", tools=["issue_read"]),
    ]
    dam.policy = {"text": "Only testers read issues.", "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (put,) = company_puts(dam)
    assert put["body"]["rules"][0]["operations"] == [
        {"host": "api.githubcopilot.com", "tool": "issue_read", "operation": None},
        {"host": "ghe.example.com", "tool": "issue_read", "operation": None},
    ]


def test_a_company_rule_on_a_tool_whose_name_holds_a_dot_names_that_tool(company, dam, monkeypatch):
    restrict = company_policy.RoleRule(
        text="Only testers archive tickets.", kind="restrict", operations=["GitHub.tickets.archive"], roles=["tester"]
    )
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: company_policy.Split(role_rules=[restrict]))
    company["connections"][:] = [github(tools=["tickets.archive"], operations={})]
    dam.policy = {"text": "Only testers archive tickets.", "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (put,) = company_puts(dam)
    assert put["body"]["rules"][0]["operations"] == [
        {"host": "api.githubcopilot.com", "tool": "tickets.archive", "operation": None}
    ]


def test_connections_whose_names_give_one_operation_name_never_share_its_rule():
    """A Connection ``A.B`` with a tool ``c`` and a Connection ``A`` with a tool ``B.c`` give one
    name: the Connection first by name keeps it, and a rule on it covers that tool alone."""
    ops, where = company_module.company_operations(
        [
            github("conn-1", name="A.B", tools=["c"], operations={}),
            github("conn-2", name="A", tools=["B.c"], operations={}),
        ]
    )
    assert list(ops) == ["A.B.c"]
    assert where["A.B.c"] == [{"host": "api.githubcopilot.com", "tool": "B.c", "operation": None}]


def test_a_change_to_the_split_component_splits_the_policy_again():
    from sentry.policy_split.prompts import INSTRUCTIONS

    assert INSTRUCTIONS in company_module.RENDER_COMPANY


def test_the_catalogue_and_the_vocabulary_are_sentrys_own_read_in_process():
    """No service is asked: the split reads the rule catalogue and vocabulary sentry ships."""
    shipped = company_module.ShippedCatalogue()
    assert shipped.fetch() == company_policy.shipped_catalogue()
    assert shipped.vocabulary() == company_policy.shipped_vocabulary()


def test_each_company_rule_is_written_with_its_kind(company, dam, monkeypatch):
    """A "may" sentence is a grant, an "only" sentence a restrict: the platform gets each rule's kind."""
    grant = "Developers and testers may label issues."
    monkeypatch.setattr(
        company_policy,
        "split",
        lambda *args, **kw: company_policy.Split(
            role_rules=[
                company_policy.RoleRule(
                    text=grant, kind="grant", operations=["GitHub.issue_write.label"], roles=["developer", "tester"]
                ),
                company_policy.RoleRule(
                    text="Only testers close an issue.",
                    kind="restrict",
                    operations=["GitHub.issue_write.close"],
                    roles=["tester"],
                ),
            ]
        ),
    )
    dam.policy = {"text": grant + " Only testers close an issue.", "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (put,) = company_puts(dam)
    assert [(r["text"], r["kind"]) for r in put["body"]["rules"]] == [
        (grant, "grant"),
        ("Only testers close an issue.", "restrict"),
    ]
    company["step"]()
    assert len(company_puts(dam)) == 1, "the platform holds them, kind and all"


def test_a_rule_naming_an_agent_covers_every_agent_of_that_name_with_no_new_split(company, dam, monkeypatch):
    """An Agent's name is not unique: a role rule that names one covers every Agent with Sentry on of
    that name, by id. An Agent of the name that appears or goes away changes the ids written, not the
    split."""
    splits = []
    found = company_policy.Split(
        role_rules=[
            company_policy.RoleRule(
                text="Testers may label issues through the QA sign-off agent.",
                kind="grant",
                operations=["GitHub.issue_write.label"],
                agents=["qa-signoff"],
                roles=["tester"],
            ),
            company_policy.RoleRule(
                text="The QA sign-off agent is used by testers only.",
                kind="restrict",
                agents=["qa-signoff"],
                roles=["tester"],
            ),
        ]
    )
    monkeypatch.setattr(company_policy, "split", lambda text, *a, **k: splits.append(text) or found)
    company["enforcing"]["agent-w"] = {"name": "workbench", "description": "Works on issues."}
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    assert [r["agents"] for r in company_puts(dam)[-1]["body"]["rules"]] == [["agent-q"], ["agent-q"]]

    company["enforcing"]["agent-a"] = {"name": "qa-signoff", "description": "Another QA review."}
    company["step"]()
    assert [r["agents"] for r in company_puts(dam)[-1]["body"]["rules"]] == [["agent-a", "agent-q"]] * 2
    assert splits == [STORY], "the same names: no new split"

    del company["enforcing"]["agent-q"]
    company["step"]()
    assert [r["agents"] for r in company_puts(dam)[-1]["body"]["rules"]] == [["agent-a"], ["agent-a"]]
    assert splits == [STORY] and len(company_puts(dam)) == 3


def test_the_split_reads_the_description_of_the_first_agent_of_a_name_by_id(company, dam, monkeypatch):
    """The split is given one description per name: the Agent's of that name with the first id, so the
    order in which the Agents are listed never changes what it reads."""
    seen = []
    monkeypatch.setattr(
        company_policy, "split", lambda text, ops, agents, *a, **k: seen.append(agents) or company_policy.Split()
    )
    company["enforcing"].clear()
    company["enforcing"].update(
        {
            "agent-b": {"name": "qa-signoff", "description": "First by id."},
            "agent-z": {"name": "qa-signoff", "description": "Listed last."},
        }
    )
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    assert seen == [{"qa-signoff": "First by id."}]

    company["enforcing"].update({"agent-b": company["enforcing"].pop("agent-b")})
    company["box"]["state"] = {}
    company["step"]()
    assert seen[-1] == {"qa-signoff": "First by id."}, "listed in the other order: the same description"


def test_a_rule_over_the_platforms_item_limit_is_written_as_several_that_cover_the_same(company, dam, monkeypatch):
    """The api-server takes at most 100 operations and 100 Agents in one rule: a rule over it is cut
    into rules with the same text, kind and roles, which cover together what it covers, and no part
    is ever an empty list, which would cover everything."""
    tools = [f"tool_{i:03}" for i in range(150)]
    company["connections"][:] = [github(tools=tools, operations={})]
    company["enforcing"].update({f"agent-{i:03}": {"name": "qa-signoff", "description": "QA."} for i in range(130)})
    wide = company_policy.RoleRule(
        text="Only testers use these tools.",
        kind="restrict",
        operations=[f"GitHub.{t}" for t in tools],
        roles=["tester"],
    )
    many = company_policy.RoleRule(
        text="The QA sign-off agent is used by testers only.", kind="restrict", agents=["qa-signoff"], roles=["tester"]
    )
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: company_policy.Split(role_rules=[wide, many]))
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (put,) = company_puts(dam)
    rules = put["body"]["rules"]
    assert [(r["text"], len(r["operations"]), len(r["agents"])) for r in rules] == [
        (wide.text, 100, 0),
        (wide.text, 50, 0),
        (many.text, 0, 100),
        (many.text, 0, 31),
    ]
    assert all(r["kind"] == "restrict" and r["roles"] == ["tester"] for r in rules)
    assert [o["tool"] for r in rules[:2] for o in r["operations"]] == tools
    assert sorted(a for r in rules[2:] for a in r["agents"]) == sorted(company["enforcing"])
    assert dam.policy["rulesVersion"] == 1, "the platform took them"
    company["step"]()
    assert len(company_puts(dam)) == 1, "the platform holds them"


def test_the_data_rules_are_written_when_the_platform_refuses_the_access_rules(company, dam, stores, monkeypatch):
    """A rule the platform refuses (here over 100 roles, which are never cut: two restricts with
    part of the roles each would ask for both) leaves its earlier access rules in force, and the
    version's data rules are written all the same."""
    roles = [f"role-{i:03}" for i in range(101)]
    company["roles_provider"].roles[:] = roles
    wide = company_policy.RoleRule(text="Only these roles close an issue.", kind="restrict", roles=roles)
    monkeypatch.setattr(
        company_policy,
        "split",
        lambda text, ops, agents, realm, cat, vocabulary, scope=company_policy.ORGANISATION, policy_version="", **k: (
            company["splits"].append(text)
            or company_policy.Split(
                role_rules=[wide], data_rules=numbered(company_policy.template(PII_RULE, scope, policy_version))
            )
        ),
    )
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    with pytest.raises(ApiError) as refused:
        company["step"]()
    assert refused.value.status == 400 and dam.policy["rulesVersion"] is None
    assert version(stores.organisation) == "1" and sentences(stores.organisation) == [DATA_SENTENCE]
    with pytest.raises(ApiError):
        company["step"]()
    assert len(company_puts(dam)) == 2, "written again every loop"
    assert company["splits"] == [STORY], "with the split already made: no new model call"


def test_rules_dam_holds_without_a_kind_are_written_again(company, dam):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    dam.policy = {**dam.policy, "rules": [{k: v for k, v in r.items() if k != "kind"} for r in dam.policy["rules"]]}
    company["step"]()
    assert len(company_puts(dam)) == 2 and company["splits"] == [STORY]


# --- data rules written to stores -------------------------------------------------------------------


def written(*drafts: company_policy.DataRule, scope=company_policy.ORGANISATION) -> company_policy.Split:
    return company_policy.Split(data_rules=numbered([r for d in drafts for r in company_policy.template(d, scope)]))


EMAIL = "Email addresses must never be posted to GitHub."
EMAIL_RULE = company_policy.DataRule(text=EMAIL, entity_types=["EMAIL"], destination_types=["github"], outcome="block")


def test_a_sentence_no_catalogue_rule_states_is_written_to_dg(dam, company, stores, monkeypatch):
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: written(EMAIL_RULE))
    dam.policy = {"text": EMAIL, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (rule,) = stores.organisation["rules"]
    assert rule["source_text"] == EMAIL and rule["data_items"] == [{"list_of_entities": ["EMAIL"]}]
    assert rule["data_destinations"] == [{"data_destination_types": ["github"]}]


@pytest.mark.parametrize("outcome", ["mask", "redact", "require_approval", "escalate"])
def test_each_outcome_the_policy_asks_for_is_written_as_it_is(dam, company, stores, monkeypatch, outcome):
    monkeypatch.setattr(
        company_policy, "split", lambda *a, **k: written(EMAIL_RULE.model_copy(update={"outcome": outcome}))
    )
    dam.policy = {"text": EMAIL, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    assert stores.organisation["rules"][0]["rule_decision"]["enforcement_type"] == outcome


def test_an_exception_naming_an_agent_names_every_agent_of_that_name_by_id(dam, company, stores, monkeypatch):
    company["enforcing"]["agent-q2"] = {"name": "qa-signoff", "description": "Another QA review."}
    company["enforcing"]["agent-w"] = {"name": "workbench", "description": "Works on issues."}
    rule = PII_RULE.model_copy(update={"unless_agents": ["qa-signoff"], "unless_roles": ["tester"]})
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: written(rule))
    dam.policy = {"text": DATA_SENTENCE, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    (written_rule,) = stores.organisation["rules"]
    assert written_rule["unless"] == {"accessing_user_roles": ["tester"], "processing_agents": ["agent-q", "agent-q2"]}


@pytest.mark.parametrize(("status", "event"), [(422, "data-rules-refused"), (502, "data-rules-not-published")])
def test_a_write_the_store_refuses_or_opa_does_not_take_keeps_the_earlier_rules(
    dam, company, stores, caplog, status, event
):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    if status == 422:
        stores.rules.refuse = ["rules[0]: rule_decision.enforcement_type is one of block, mask"]
    else:
        stores.fake_opa.refuse = True
    company["step"]()
    assert version(stores.organisation) == "1", "nothing changed in the store"
    assert stores.fake_opa.policies["data_governance"] == stores.rules.composed().rego, "OPA serves what is kept"
    assert dam.policy["rulesVersion"] == 2, "the platform's rules go on regardless"
    (line,) = [json.loads(r.getMessage()) for r in caplog.records if f'"{event}"' in r.getMessage()]
    assert line["version"] == "2" and line["errors"]
    if event == "data-rules-not-published":
        assert "error(s) occurred" in line["detail"], "what OPA answered is logged, apart from the error"
    # Not sent again before the retry period, then sent again.
    puts = len(stores.writes())
    company["step"]()
    assert len(stores.writes()) == puts
    stores.rules.refuse, stores.fake_opa.refuse = None, False
    company["box"]["retry"] = 0.0
    company["step"]()
    assert version(stores.organisation) == "2"


def test_a_store_that_cannot_be_reached_raises_for_the_loop(dam, company, stores):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    stores.rules.down = True
    with pytest.raises(ConnectionError):
        company["step"]()
    assert dam.policy["rulesVersion"] == 1, "the platform's rules were written first"


def test_a_split_saved_before_rules_were_written_from_text_is_split_again(dam, company, stores):
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    state = company["box"]["state"]
    state["split"]["data_rules"] = [{"text": DATA_SENTENCE, "dg_rules": ["DG-001"]}]
    company["step"]()
    assert company["splits"] == [STORY, STORY]
    assert sentences(stores.organisation) == [DATA_SENTENCE]


def test_the_split_is_given_the_vocabulary_its_version_and_the_llm_settings(dam, company, monkeypatch):
    seen = []
    monkeypatch.setattr(
        company_policy,
        "split",
        lambda text, ops, agents, roles, cat, vocabulary, scope=None, policy_version="", settings=None: (
            seen.append((vocabulary, scope, policy_version, settings)) or company_policy.Split()
        ),
    )
    dam.policy = {"text": STORY, "version": 3, "rulesVersion": None, "rules": []}
    company["step"]()
    assert seen == [(company["catalogue"].vocabulary(), None, "3", None)]


def test_a_vocabulary_that_cannot_be_read_keeps_the_earlier_rules(dam, company, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.policy = {"text": STORY, "version": 1, "rulesVersion": None, "rules": []}
    company["step"]()
    dam.policy = {**dam.policy, "text": STORY + " Developers may comment.", "version": 2}
    company["catalogue"].vocabulary_error = company_policy.DgVocabularyUnavailable("no schema")
    company["step"]()
    assert "company-policy-failed" in caplog.text and "no schema" in caplog.text
    assert company["splits"] == [STORY] and version(stores.organisation) == "1"
