"""#19: the organisation policy the Rules Builder sees is the built-in description policy plus the
install's own text, given in-process (no file is read); the company security policy in the platform goes to
the split, not to the Rules Builder, so a change to it splits again and onboards nobody again."""

from __future__ import annotations

from platform_sentry.onboarder.org_policy import DESCRIPTION_POLICY, organisation_policy
from tests.onboarder.fakes import FakeState, cr, github
from tests.onboarder.helpers import service

COMPANY = "Only testers close an issue. Personal data must not be sent to an untrusted external destination."


def test_the_built_in_policy_and_the_install_text_compose(tmp_path):
    extra = tmp_path / "org.md"
    extra.write_text("Agents of the finance team never touch payroll.\n")
    assert organisation_policy() == DESCRIPTION_POLICY.strip() + "\n"
    composed = organisation_policy("Agents are reviewed every quarter.", str(extra))
    assert composed.startswith(DESCRIPTION_POLICY.strip())
    assert composed.index("reviewed every quarter") < composed.index("never touch payroll")


def test_the_rules_builder_is_given_the_policy_in_process_and_reads_no_file(
    monkeypatch, tmp_path, dam, stores, stub_prb
):
    monkeypatch.setenv("AIAC_POLICY_FILE", str(tmp_path / "no-such-policy.md"))
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    svc = service(
        monkeypatch,
        dam.holding(cr("agent-w", sentry=True)),
        stores,
        FakeState(),
        SENTRY_ORG_POLICY="Agents are reviewed every quarter.",
    )
    assert svc.run_once()
    (policy,) = stub_prb.policies
    assert policy == organisation_policy("Agents are reviewed every quarter.")
    assert "Only testers close an issue" not in policy, "the company policy goes to the split only"
    assert svc.splits == [COMPANY]
    assert svc.agents["agent-w"]["status"] == "decided"


def test_a_company_policy_change_splits_again_and_onboards_nobody_again(monkeypatch, dam, stores, stub_prb):
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.policy = {"text": COMPANY, "version": 1, "rulesVersion": None, "rules": []}
    svc = service(monkeypatch, dam.holding(cr("agent-w", sentry=True)), stores, FakeState())
    svc.run_once()
    dam.policy = {**dam.policy, "text": COMPANY + " Developers may comment.", "version": 2}
    svc.run_once()
    assert len(svc.splits) == 2
    assert len(stub_prb) == 1, "the description's rules do not rest on the company policy"


def test_a_change_to_the_install_text_onboards_again(monkeypatch, tmp_path, dam, stores, stub_prb):
    extra = tmp_path / "org.md"
    extra.write_text("Agents are reviewed every quarter.")
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    dam.holding(cr("agent-w", sentry=True))
    svc = service(monkeypatch, dam, stores, FakeState(), SENTRY_ORG_POLICY_FILE=str(extra))
    svc.run_once()
    svc.run_once()
    assert len(stub_prb) == 1
    extra.write_text("Agents are reviewed every month.")  # the mounted ConfigMap changed
    svc.run_once()
    assert len(stub_prb) == 2 and "every month" in stub_prb.policies[-1]
