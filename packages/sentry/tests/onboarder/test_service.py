"""The loop end to end on the fakes: onboarding then the company step, the state restored after a
restart, and the entry point's config check."""

from __future__ import annotations

import json
import logging

import sentry.policy_split as company_policy

from platform_sentry.onboarder import __main__ as entry
from platform_sentry.onboarder.log import LOGGER_NAME
from tests.onboarder.fakes import FakeState, cr, github
from tests.onboarder.helpers import ENV, service

COMPANY = "Only testers close an issue."


def test_a_loop_onboards_then_keeps_the_company_rules(monkeypatch, dam, stores, stub_prb):
    dam.connections["agent-w"] = [github(tools=["issue_read", "issue_write"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    dam.holding(cr("agent-w", sentry=True))
    store = FakeState()
    svc = service(monkeypatch, dam, stores, store)
    assert svc.run_once()
    assert [p["path"] for p in dam.puts()] == [
        "/internal/sentry/agents/agent-w/connections/conn-1/tool-rules",
        "/internal/sentry/company-rules",
    ]
    assert stores.organisation["rules"] == [] and stores.organisation["policy"]["version"] == "1"
    assert [e["host_pattern"] for e in stores.of("platform")] == ["api.githubcopilot.com"]
    assert svc.roles.calls == 1

    # A restart: the state comes back from the store; nothing is decided or split again.
    again = service(monkeypatch, dam, stores, store)
    again.load()
    assert again.run_once()
    assert len(stub_prb) == 1 and again.splits == []
    assert len(dam.puts()) == 2


def test_a_restart_that_cannot_read_one_agents_connections_keeps_the_company_rules(monkeypatch, dam, stores, caplog):
    """After a restart, the company step waits until the Connections of every Agent with Sentry on
    were read: split on part of them, a restrict on an operation of the unread Agent would match
    nothing and be removed for every Agent. The log names the Agent it waits for."""
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.connections["agent-x"] = [github("conn-x", tools=["issue_write"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    dam.holding(cr("agent-w", sentry=True), cr("agent-x", sentry=True))
    restrict = company_policy.RoleRule(
        text=COMPANY, kind="restrict", operations=["GitHub.issue_write.close"], roles=["tester"]
    )
    store = FakeState()
    svc = service(monkeypatch, dam, stores, store)
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: company_policy.Split(role_rules=[restrict]))
    assert svc.run_once()
    written = json.loads(json.dumps(dam.policy["rules"]))
    assert [r["text"] for r in written] == [COMPANY]

    dam.connections_status["agent-x"] = 500
    again = service(monkeypatch, dam, stores, store)
    monkeypatch.setattr(company_policy, "split", lambda *a, **k: company_policy.Split(role_rules=[restrict]))
    again.load()
    caplog.clear()
    again.run_once()
    assert dam.policy["rules"] == written, "the restrict holds"
    (line,) = [json.loads(r.getMessage()) for r in caplog.records if '"company-policy-waiting"' in r.getMessage()]
    assert line["agents"] == ["agent-x"]

    dam.connections_status.clear()
    again.run_once()
    assert dam.policy["rules"] == written
    assert not [r for r in caplog.records if '"company-policy-split"' in r.getMessage()], "the same picture"


def test_the_company_step_failing_does_not_stop_the_onboarding(monkeypatch, dam, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())

    def down():
        raise OSError("keycloak down")

    svc.roles.role_names = down
    assert svc.run_once(), "the Agent resources were listed and the platform answered"
    assert svc.agents["agent-w"]["status"] == "decided"
    assert "company-policy-unavailable" in caplog.text and "keycloak down" in caplog.text


def test_the_list_of_agents_failing_is_a_loop_error_that_keeps_the_state(monkeypatch, dam, stores, caplog, stub_prb):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.agents_status = 500
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    assert svc.run_once() is False
    assert "loop-error" in caplog.text
    assert svc.health.readiness() == (False, svc.health.readiness()[1])
    assert svc.health.last_success is None, "readiness is not set"

    dam.agents_status = 200
    assert svc.run_once()
    assert svc.agents["agent-w"]["status"] == "decided"
    succeeded = svc.health.last_success

    dam.agents_body = {"agents": [{"name": "agent-w"}]}
    assert svc.run_once() is False
    assert svc.agents["agent-w"]["status"] == "decided", "a malformed list drops no agent"
    assert svc.health.last_success == succeeded
    assert "dropped" not in caplog.text


def test_the_entry_point_refuses_to_start_without_its_settings(monkeypatch, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    monkeypatch.setattr(entry, "_configure_logging", lambda: None)  # leave the session's logging alone
    for name in ENV:
        monkeypatch.delenv(name, raising=False)
    for name in ("SENTRY_SERVICE_TOKEN_FILE", "SENTRY_DATA_CHECK_TOKEN_FILE", "KEYCLOAK_CLIENT_SECRET_FILE"):
        monkeypatch.delenv(name, raising=False)
    assert entry.main(["run"]) == 2
    line = json.loads(caplog.records[-1].getMessage())
    assert line["event"] == "config-invalid" and "SENTRY_API_URL is not set" in line["problems"]
    assert entry.main(["nonsense"]) == 2


def test_the_decide_dev_tool(monkeypatch, tmp_path, capsys, stub_prb):
    (tmp_path / "agent.json").write_text(json.dumps(cr("agent-w")))
    (tmp_path / "conn.json").write_text(json.dumps(github(tools=["issue_read", "issue_write"])))
    out = tmp_path / "decisions.json"
    assert (
        entry.main(
            [
                "decide",
                "--agent-json",
                str(tmp_path / "agent.json"),
                "--connection-json",
                str(tmp_path / "conn.json"),
                "--out",
                str(out),
            ]
        )
        == 0
    )
    decisions = json.loads(out.read_text())
    assert decisions["tools"]["issue_write.close"]["limited"] is True
    assert "allowed:" in capsys.readouterr().out


def test_opa_serves_the_stored_rules_again_after_it_restarts(monkeypatch, dam, stores, caplog):
    """OPA keeps its policies in memory: once a loop, the onboarder publishes the store's policy
    again when OPA does not serve it, with no new split."""
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    assert svc.run_once()
    served = stores.fake_opa.policies["data_governance"]
    assert served == stores.rules.composed().rego
    puts = len(stores.fake_opa.puts)
    assert svc.run_once() and len(stores.fake_opa.puts) == puts, "OPA serves it: nothing is published"

    stores.fake_opa.policies.clear()  # OPA restarted
    assert svc.run_once()
    assert stores.fake_opa.policies["data_governance"] == served
    assert '"data-rules-published"' in caplog.text and svc.splits == [COMPANY]


def test_opa_down_stops_no_other_step(monkeypatch, dam, stores, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    stores.fake_opa.refuse = True
    assert svc.run_once()
    (line,) = [json.loads(r.getMessage()) for r in caplog.records if '"data-rules-unpublished"' in r.getMessage()]
    assert "error(s) occurred" in line["opa_detail"], "what OPA answered is logged, apart from the error"
    assert dam.policy["rulesVersion"] == 1 and svc.agents["agent-w"]["status"] == "decided"
