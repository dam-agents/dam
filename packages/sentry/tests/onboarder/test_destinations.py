"""stores's destination catalogue filled from the platform's Connections (s-and-p-team/dam#31): the entries the
sync writes from the Connections of the agents with Sentry on, through stores's catalogue API faked at
its HTTP boundary (127.0.0.1), and the loop that keeps them current."""

from __future__ import annotations

import json
import logging

import pytest
from sentry.data_rules.destinations import EntryRefused
from sentry.store import live_catalogue

from platform_sentry.onboarder import destinations
from platform_sentry.onboarder.destinations import DestinationTypes
from platform_sentry.onboarder.log import LOGGER_NAME
from tests.onboarder.fakes import FakeState, Stores, cr, github
from tests.onboarder.helpers import service

# As Sentry's chart configures them for the demo.
TYPES = DestinationTypes.parse(
    json.dumps({"templates": {"github-app": "github", "slack-bot": "slack"}, "hosts": {"githubcopilot.com": "github"}})
)
ENFORCING = {"agent-w": {"name": "workbench"}, "agent-q": {"name": "qa-signoff"}}


def entry(host: str, *types: str) -> dict:
    return {
        "host_pattern": host,
        "data_destination_types": [*types, "unknown"],
        "data_destination_category": "external",
        "data_destination_trust_level": "UNTRUSTED_EXTERNAL",
        "source": "platform",
    }


@pytest.fixture
def sync(stores: Stores):
    seen = {"agent-w": [github()], "agent-q": [github("conn-t", host="mcp.tracker.example", name="Tracker")]}
    box = {"enforcing": dict(ENFORCING), "seen": seen}

    def run() -> bool:
        return destinations.sync(stores.destinations, box["enforcing"], box["seen"], TYPES)

    box["run"] = run
    return box


def test_one_untrusted_external_entry_for_each_host_a_connection_calls(stores, sync):
    assert sync["run"]()
    # GitHub's MCP server is a custom MCP server Template: its type comes from its host's domain.
    assert stores.of("platform") == [entry("api.githubcopilot.com", "github"), entry("mcp.tracker.example")]
    # The data check resolves the host from the same store, as a GitHub destination.
    resolved = live_catalogue(stores.destinations).resolve("api.githubcopilot.com")
    assert resolved.entry.source == "platform" and resolved.types == ("github", "unknown")


def test_the_type_comes_from_the_template_first():
    assert TYPES.type_of("github-app", "ghe.example.com") == "github"
    assert TYPES.type_of("custom-mcp-none", "api.githubcopilot.com") == "github"
    assert TYPES.type_of("custom-mcp-none", "copilot.githubcopilot.com") == "github"
    assert TYPES.type_of("custom-mcp-none", "notgithubcopilot.com") == "unknown"
    assert TYPES.type_of(None, "mcp.example.com") == "unknown"
    assert DestinationTypes().type_of("github-app", "api.githubcopilot.com") == "unknown", "no table, no type"


def test_nothing_changed_writes_nothing(stores, sync):
    real = stores.destinations.replace_written
    calls = []
    stores.destinations.replace_written = lambda source, entries: calls.append(source) or real(source, entries)
    sync["run"]()
    assert not sync["run"]()
    assert calls == ["platform"]


def test_a_changed_connection_changes_its_entry_and_a_deleted_one_drops_it(stores, sync, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    sync["run"]()
    sync["seen"]["agent-q"] = [github("conn-t", host="mcp2.tracker.example", name="Tracker")]  # its URL changed
    sync["run"]()
    assert [e["host_pattern"] for e in stores.of("platform")] == ["api.githubcopilot.com", "mcp2.tracker.example"]
    sync["seen"]["agent-q"] = []  # the Connection deleted
    sync["run"]()
    assert stores.of("platform") == [entry("api.githubcopilot.com", "github")]
    last = [json.loads(r.getMessage()) for r in caplog.records if "destinations-written" in r.getMessage()][-1]
    assert last["removed"] == ["mcp2.tracker.example"]
    sync["seen"]["agent-w"] = []
    sync["run"]()
    assert stores.of("platform") == []


def test_an_agent_turned_off_takes_its_hosts_with_it(stores, sync):
    sync["run"]()
    sync["enforcing"].pop("agent-q")
    sync["run"]()
    assert [e["host_pattern"] for e in stores.of("platform")] == ["api.githubcopilot.com"]


def test_the_operators_entries_are_never_touched(stores, sync):
    stores.destinations.replace_written("another-writer", [entry("mcp.other.example") | {"source": "another-writer"}])
    sync["run"]()
    assert [e.source for e in stores.destinations.written_entries()] == ["another-writer", "platform", "platform"]


def test_a_host_inside_the_cluster_gets_no_entry(stores, sync):
    sync["seen"]["agent-q"] = [
        github("c1", host="mcp-server"),
        github("c2", host="mcp.tools.svc.cluster.local"),
        github("c3", host="10.43.0.12"),
        github("c4", host="mcp.tools.svc"),
    ]
    sync["run"]()
    assert [e["host_pattern"] for e in stores.of("platform")] == ["api.githubcopilot.com"]


def test_two_connections_on_one_host_give_one_entry_with_the_known_type(stores, sync):
    sync["seen"]["agent-q"] = [github("conn-x", host="API.githubcopilot.com.", template="custom-mcp-oauth")]
    sync["seen"]["agent-w"] = [
        github("conn-y", host="ghe.example.com", template="github-app"),
        github("conn-z", host="ghe.example.com", template="custom-mcp-none"),
    ]
    sync["run"]()
    assert stores.of("platform") == [entry("api.githubcopilot.com", "github"), entry("ghe.example.com", "github")]


def test_it_waits_until_every_agents_connections_were_read(stores, sync):
    """After a restart, an agent the platform could not list yet would otherwise drop its hosts."""
    sync["seen"].pop("agent-q")
    assert not sync["run"]()
    assert stores.of("platform") == []


def test_the_entries_never_trust_and_never_make_internal(stores, sync):
    sync["run"]()
    for e in stores.of("platform"):
        assert e["data_destination_category"] == "external"
        assert e["data_destination_trust_level"] == "UNTRUSTED_EXTERNAL"


def test_a_refused_write_raises_for_the_loop(stores, sync, monkeypatch):
    monkeypatch.setattr(destinations, "TRUST_LEVEL", "TRUSTED_PARTNER")
    with pytest.raises(EntryRefused):
        sync["run"]()
    assert stores.of("platform") == []


def test_the_loop_fills_the_catalogue_and_survives_the_store_down(monkeypatch, dam, stores, stub_prb, caplog):
    caplog.set_level(logging.INFO, logger=LOGGER_NAME)
    dam.connections["agent-w"] = [github(tools=["issue_read"])]
    svc = service(
        monkeypatch,
        dam.holding(cr("agent-w", sentry=True)),
        stores,
        FakeState(),
        SENTRY_DESTINATION_TYPES='{"hosts": {"githubcopilot.com": "github"}}',
    )
    assert svc.run_once()
    assert stores.of("platform") == [entry("api.githubcopilot.com", "github")]

    dam.connections["agent-w"] = []
    stores.destinations.written_entries = lambda: (_ for _ in ()).throw(ConnectionError("the database is down"))
    assert svc.run_once(), "the store down stops neither the onboarding nor the platform's rules"
    assert "destinations-unavailable" in caplog.text
