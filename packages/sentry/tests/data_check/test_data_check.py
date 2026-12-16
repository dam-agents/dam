"""Sentry's data check, through its HTTP interface, on the story of Sentry on the platform.

The service runs in-process as the gate calls it (``POST /v1/data-check`` with the tool call's
question and the data check token). It decides with ``sentry.decide`` against a real OPA (the
``opa`` binary), serving the policy the test writes to Sentry's rule store in memory, as the
onboarder writes it; the destination catalogue holds the entry the onboarder writes for the GitHub
MCP host. The classifier is a stub that finds each email address and phone number in the
classifiable text, as the NER model's findings."""

from __future__ import annotations

import json
import re
import threading
import time
import urllib.error
import urllib.request

import httpx
import pytest
from sentry.audit import AuditSender
from sentry.classification import NullDetector
from sentry.data_rules.opa import DEFAULT_DECISION_PATH, OpaClient, create_opa_client
from sentry.decide import MAX_CLASSIFIABLE_TEXT, NO_CLASSIFIER
from sentry.store import CachedCatalogue, MemoryDestinationStore, MemoryRuleStore, publish_stored, write_and_publish
from sentry.util.secrets import Secret

from platform_sentry.data_check.check import NO_SENTENCE, Checker, LockedDetector
from platform_sentry.data_check.server import serve

HOST = "api.githubcopilot.com"
CHECK_TOKEN = "check-token-0123456789"
AGENT_ID = "agent-0a1b2c3d4e5f6a7b"
SENTENCE = "Personal data and restricted data must not be sent to an untrusted external destination."
EMAIL_SENTENCE = "Email addresses must never be posted to GitHub."
MASK_SENTENCE = "Phone numbers must be masked before they are sent to an external destination."

ISSUE = {"owner": "s-and-p-team", "repo": "demo-public", "issue_number": 1}
SIGN_OFF_WITH_EMAIL = {**ISSUE, "body": "Verified. Alice Mayer resolved it; reach Alice at alice.mayer@company.com."}
SIGN_OFF_WITH_PHONE = {**ISSUE, "body": "Verified. Call Alice on +1 415 555 0100."}
SIGN_OFF = {**ISSUE, "body": "Verified on Safari 17 and 18, fixed in PR #12."}
BOB = {"username": "bob", "roles": ["tester", "default-roles-platform"]}
ALICE = {"username": "alice", "roles": ["developer", "default-roles-platform"]}

# The entry the onboarder writes for the GitHub MCP host (destinations.sync).
GITHUB_ENTRY = {
    "host_pattern": HOST,
    "data_destination_types": ["github"],
    "data_destination_category": "external",
    "data_destination_trust_level": "UNTRUSTED_EXTERNAL",
}
PERSONAL = {
    "data_items": [{"regulatory_tags": ["PII"]}],
    "data_destinations": [
        {"data_destination_categories": ["external"], "data_destination_trust_level": "UNTRUSTED_EXTERNAL"}
    ],
}
EMAILS_TO_GITHUB = {
    "data_items": [{"list_of_entities": ["EMAIL"]}],
    "data_destinations": [{"data_destination_types": ["github"]}],
}
PHONES = {
    "data_items": [{"list_of_entities": ["PHONE"]}],
    "data_destinations": [{"data_destination_categories": ["external"]}],
}


def rule(rule_id: str, sentence: str, what: dict, outcome: str = "block", **more) -> dict:
    return {"rule_id": rule_id, "source_text": sentence, **what, "rule_decision": {"enforcement_type": outcome}, **more}


def write(rules: list[dict], agent: str | None = None) -> dict:
    """A write of one policy version, as the onboarder makes it (data_rules.write_body)."""
    return {
        "policy": {"name": "Company security policy" if agent is None else "Agent policy", "version": "1"},
        "scope": {"kind": "organisation"} if agent is None else {"kind": "agent", "processing_agents": [agent]},
        "writer": "sentry",
        "rules": [{**r, "processing_agents": [{"agent_name": agent}]} if agent else r for r in rules],
        "unclear": [],
    }


class Findings:
    """The classifier's stub: each email address and phone number in the text."""

    PATTERNS = ((re.compile(r"[\w.+-]+@[\w-]+\.[\w.]+"), "EMAIL"), (re.compile(r"\+\d[\d ]{8,}\d"), "PHONE"))

    def detect(self, text: str) -> list[tuple[int, int, str]]:
        return [(m.start(), m.end(), tag) for pattern, tag in self.PATTERNS for m in pattern.finditer(text)]


def serve_in_thread(checker: Checker):
    server = serve(checker, Secret(env="SENTRY_DATA_CHECK_TOKEN", _literal=CHECK_TOKEN), "127.0.0.1", 0)
    threading.Thread(target=server.serve_forever, args=(0.05,), daemon=True).start()
    return server


class World:
    """The data check under test, on Sentry's stores in memory, a real OPA and the stub classifier,
    with the company policy's one sentence written."""

    def __init__(
        self, opa_url: str, *, opa: OpaClient | None = None, written: bool = True, audit: AuditSender | None = None
    ) -> None:
        self.opa_url = opa_url
        self.rules = MemoryRuleStore()
        self.destinations = MemoryDestinationStore()
        self.destinations.replace_written("platform", [GITHUB_ENTRY])
        if written:
            self.write([rule("R1", SENTENCE, PERSONAL)])
        else:
            publish_stored(self.rules, opa_url)
        self.detector = Findings()
        self.checker = Checker(
            catalogue=CachedCatalogue(self.destinations, ttl=0),
            detector=self.detector,
            opa=opa or create_opa_client(base_url=opa_url, max_retries=0),
            audit=audit,
        )
        self.http = serve_in_thread(self.checker)
        self.base = f"http://127.0.0.1:{self.http.server_port}"

    def write(self, rules: list[dict], agent: str | None = None) -> None:
        """The onboarder's write of one scope: kept in the store, and OPA serves what it composes."""
        kind = "organisation" if agent is None else "agent"
        write_and_publish(self.rules, write(rules, agent), scope_kind=kind, agent_name=agent or "", opa=self.opa_url)

    def request(self, method: str, path: str, body: object | None = None, token: str | None = None) -> tuple[int, dict]:
        req = urllib.request.Request(
            self.base + path,
            method=method,
            data=None if body is None else json.dumps(body).encode(),
            headers={"content-type": "application/json", **({"authorization": f"Bearer {token}"} if token else {})},
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as response:
                return response.status, json.load(response)
        except urllib.error.HTTPError as err:
            return err.code, json.load(err)

    def check(
        self,
        tool: str,
        arguments: dict,
        token: str = CHECK_TOKEN,
        people: list | None = None,
        agent: str = AGENT_ID,
        **question: object,
    ) -> tuple[int, dict]:
        return self.request(
            "POST",
            "/v1/data-check",
            {
                "agent": {"id": agent, "name": "qa-signoff"},
                "connection": {"id": "conn-1", "name": "github-mcp"},
                "host": HOST,
                "tool": tool,
                "operations": [],
                "people": [ALICE] if people is None else people,
                "arguments": arguments,
                **question,
            },
            token,
        )

    def close(self) -> None:
        self.http.shutdown()
        self.http.server_close()


@pytest.fixture
def world(opa_url):
    w = World(opa_url)
    yield w
    w.close()


def test_personal_data_is_refused_with_the_policys_sentence(world):
    status, answer = world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)
    assert status == 200
    assert answer == {"verdict": "deny", "policy": [SENTENCE], "carries": "personal contact details"}


def test_data_the_policy_allows_goes_through(world):
    assert world.check("add_issue_comment", SIGN_OFF) == (200, {"verdict": "allow"})


def test_the_processing_agent_is_the_agents_id(world):
    """The onboarder names an Agent in its own rules by its id, and the check decides by it."""
    world.write([], None)
    world.write([rule("R1", EMAIL_SENTENCE, EMAILS_TO_GITHUB)], agent=AGENT_ID)
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["verdict"] == "deny"
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL, agent="agent-ffffffffffffffff") == (
        200,
        {"verdict": "allow"},
    )


def test_a_persons_realm_role_meets_the_rules_exception(world):
    world.write([rule("R1", SENTENCE, PERSONAL, unless={"accessing_user_roles": ["tester"]})])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL, people=[BOB]) == (200, {"verdict": "allow"})
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL, people=[ALICE])[1]["verdict"] == "deny"


def test_with_several_people_only_the_roles_each_holds_count(world):
    """An exception for a role is met only when every person the call is made for holds it."""
    world.write([rule("R1", SENTENCE, PERSONAL, unless={"accessing_user_roles": ["tester"]})])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL, people=[BOB, ALICE])[1]["verdict"] == "deny"
    world.write([rule("R1", SENTENCE, PERSONAL, unless={"accessing_user_roles": ["default-roles-platform"]})])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL, people=[BOB, ALICE]) == (200, {"verdict": "allow"})


def test_a_call_nobody_is_behind_meets_no_exception(world):
    world.write([rule("R1", SENTENCE, PERSONAL, unless={"accessing_user_roles": ["tester"]})])
    for people in ([], None):
        status, answer = world.request(
            "POST",
            "/v1/data-check",
            {
                "agent": {"id": AGENT_ID, "name": "qa-signoff"},
                "connection": {"id": "c", "name": "github-mcp"},
                "host": HOST,
                "tool": "add_issue_comment",
                "operations": [],
                "people": people,
                "arguments": SIGN_OFF_WITH_EMAIL,
            },
            CHECK_TOKEN,
        )
        assert (status, answer["verdict"]) == (200, "deny")


@pytest.mark.parametrize(
    ("outcome", "asked"),
    [
        ("mask", "the policy asks to mask"),
        ("redact", "the policy asks to redact"),
        ("require_approval", "the policy asks to require approval"),
        ("escalate", "the policy asks to escalate"),
    ],
)
def test_an_outcome_this_version_does_not_carry_out_is_refused_and_named(world, outcome, asked):
    world.write([rule("R1", MASK_SENTENCE, PHONES, outcome=outcome)])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_PHONE) == (
        200,
        {
            "verdict": "deny",
            "policy": [MASK_SENTENCE],
            "carries": f"personal contact details, and {asked}, which is not done yet",
        },
    )


def test_a_deny_quotes_every_sentence_that_fired_once(world):
    world.write(
        [
            rule("R1", SENTENCE, PERSONAL),
            rule("R2", EMAIL_SENTENCE, EMAILS_TO_GITHUB),
            rule("R3", SENTENCE, EMAILS_TO_GITHUB),
        ]
    )
    policy = world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["policy"]
    assert sorted(policy) == sorted([SENTENCE, EMAIL_SENTENCE]) and len(policy) == 2


def test_a_refusal_no_policy_sentence_states_is_undecided(opa_url):
    """Before the onboarder first writes the company policy's data rules, the shipped rules are in
    force, which quote no sentence of a policy: the call is refused, never with a reason the policy
    does not give."""
    w = World(opa_url, written=False)
    try:
        assert w.check("add_issue_comment", SIGN_OFF_WITH_EMAIL) == (
            200,
            {"verdict": "undecided", "reason": NO_SENTENCE},
        )
    finally:
        w.close()


def test_a_write_of_the_onboarder_reaches_the_check(world):
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["policy"] == [SENTENCE]
    world.write([rule("R1", EMAIL_SENTENCE, EMAILS_TO_GITHUB)])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["policy"] == [EMAIL_SENTENCE]


def test_a_company_policy_with_no_data_rule_refuses_nothing(world):
    world.write([])
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL) == (200, {"verdict": "allow"})


def _broken_opa(status: int) -> OpaClient:
    transport = httpx.MockTransport(lambda request: httpx.Response(status, json={"result": "not a decision"}))
    return OpaClient(
        http_client=httpx.Client(base_url="http://opa.test", transport=transport),
        decision_path=DEFAULT_DECISION_PATH,
        max_retries=0,
    )


@pytest.mark.parametrize("status", [500, 200])
def test_no_decision_from_opa_is_undecided(opa_url, status):
    w = World(opa_url, opa=_broken_opa(status))
    try:
        assert w.check("add_issue_comment", SIGN_OFF)[1]["verdict"] == "undecided"
    finally:
        w.close()


def test_opa_unreachable_is_undecided(opa_url):
    w = World(opa_url, opa=create_opa_client(base_url="http://127.0.0.1:9", max_retries=0, timeout_seconds=1))
    try:
        assert w.check("add_issue_comment", SIGN_OFF)[1]["verdict"] == "undecided"
    finally:
        w.close()


def test_a_classifier_that_fails_is_undecided(world, monkeypatch):
    monkeypatch.setattr(world.detector, "detect", lambda text: (_ for _ in ()).throw(RuntimeError("no model")))
    assert world.check("add_issue_comment", SIGN_OFF)[1]["verdict"] == "undecided"


def test_the_check_decides_by_what_opa_serves_and_reads_no_rule_store(world, monkeypatch):
    """The fired rules' sentences are OPA's answer's: the rule store down changes no answer."""
    monkeypatch.setattr(world.rules, "composed", lambda: (_ for _ in ()).throw(ConnectionError("database down")))
    monkeypatch.setattr(world.rules, "stored", lambda *a, **k: (_ for _ in ()).throw(ConnectionError("database down")))
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["policy"] == [SENTENCE]
    assert world.check("add_issue_comment", SIGN_OFF) == (200, {"verdict": "allow"})


def test_no_classifier_is_undecided_and_the_null_detector_finds_nothing(world):
    world.checker.detector = None
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL) == (
        200,
        {"verdict": "undecided", "reason": NO_CLASSIFIER},
    )
    world.checker.detector = NullDetector()
    assert world.check("add_issue_comment", SIGN_OFF_WITH_EMAIL) == (200, {"verdict": "allow"})


def test_arguments_too_large_to_classify_are_undecided(world):
    status, answer = world.check("add_issue_comment", {**ISSUE, "body": "a" * (MAX_CLASSIFIABLE_TEXT + 1)})
    assert (status, answer["verdict"]) == (200, "undecided")
    assert answer["reason"].startswith("the arguments are too large to classify")


def test_arguments_over_the_checks_size_limit_are_refused_without_the_classifier(world, monkeypatch):
    """A call too large to classify within the gate's wait is refused at once: the classifier never
    reads it, so it holds no other call up."""
    read = []
    monkeypatch.setattr(world.detector, "detect", lambda text: read.append(text) or [])
    world.checker.max_chars = 200
    status, answer = world.check("add_issue_comment", {**ISSUE, "body": "a" * 400})
    assert (status, answer["verdict"]) == (200, "undecided") and read == []
    assert answer["reason"] == "the arguments are too large to classify (more than 200 characters)"
    assert world.check("add_issue_comment", SIGN_OFF) == (200, {"verdict": "allow"})


class Held:
    """A classifier that holds each call until ``release`` is set, as the model does a large one."""

    def __init__(self) -> None:
        self.started = threading.Event()
        self.release = threading.Event()

    def detect(self, text: str) -> list[tuple[int, int, str]]:
        self.started.set()
        self.release.wait(10)
        return []


def test_a_call_that_cannot_have_the_classifier_in_time_is_undecided_at_once(world):
    """The classifier reads one call at a time. A call that waits longer than the bound for it is
    undecided and leaves, rather than wait past the gate's own wait."""
    held = Held()
    world.checker.detector = LockedDetector(held, wait_seconds=0.2)
    first = threading.Thread(target=world.check, args=("add_issue_comment", SIGN_OFF), daemon=True)
    first.start()
    assert held.started.wait(5)
    started = time.monotonic()
    status, answer = world.check("add_issue_comment", SIGN_OFF)
    assert time.monotonic() - started < 2
    assert (status, answer) == (
        200,
        {"verdict": "undecided", "reason": "the arguments could not be classified (ClassifierBusy)"},
    )
    held.release.set()
    first.join(5)
    assert world.check("add_issue_comment", SIGN_OFF) == (200, {"verdict": "allow"})


@pytest.mark.parametrize("escaped", [r"\ud800", r"x\ude00y"], ids=["high", "low"])
def test_arguments_with_a_lone_surrogate_are_undecided(world, escaped):
    """JSON may escape a surrogate code unit with no other half (an escaped pair reads as its one
    character); the check refuses it, as not well-formed Unicode, and never classifies it."""
    body = json.dumps(
        {
            "agent": {"id": AGENT_ID, "name": "qa-signoff"},
            "connection": {"id": "c", "name": "github-mcp"},
            "host": HOST,
            "tool": "add_issue_comment",
            "operations": [],
            "people": [ALICE],
            "arguments": {**ISSUE, "body": "PLACEHOLDER"},
        }
    ).replace("PLACEHOLDER", escaped)
    req = urllib.request.Request(
        world.base + "/v1/data-check",
        method="POST",
        data=body.encode(),
        headers={"content-type": "application/json", "authorization": f"Bearer {CHECK_TOKEN}"},
    )
    with urllib.request.urlopen(req, timeout=10) as response:
        answer = json.load(response)
    assert answer == {
        "verdict": "undecided",
        "reason": "the arguments are not well-formed Unicode (surrogate code units)",
    }


def test_the_token_guards_the_check(world):
    assert world.check("add_issue_comment", SIGN_OFF, token="wrong")[0] == 401
    assert world.request("POST", "/v1/data-check", {"tool": "x"})[0] == 401


def test_the_check_holds_no_data_rules_endpoint(world):
    """The onboarder writes the data rules to the store; the check takes none."""
    for method in ("GET", "PUT"):
        for path in ("/v1/data-rules", f"/v1/data-rules/agents/{AGENT_ID}"):
            body = {"version": 1, "rules": []} if method == "PUT" else None
            assert world.request(method, path, body, CHECK_TOKEN)[0] == 404


def test_a_question_without_what_the_check_needs_is_refused(world):
    assert world.request("POST", "/v1/data-check", {"tool": "x"}, CHECK_TOKEN)[0] == 400
    assert world.check("", SIGN_OFF)[0] == 400


def test_answers_never_name_the_mechanism(world):
    for written in ([rule("R1", SENTENCE, PERSONAL)], [rule("R1", SENTENCE, PERSONAL, outcome="require_approval")]):
        world.write(written)
        for arguments in (SIGN_OFF_WITH_EMAIL, SIGN_OFF):
            text = json.dumps(
                {k: v for k, v in world.check("add_issue_comment", arguments)[1].items() if k != "reason"}
            )
            for word in ("aiac", "dg", "OPA", "Rego", "span", "data governance", "require_approval"):
                assert word not in text, (word, text)


def test_an_audit_span_goes_out_when_a_receiver_is_set_and_never_decides(opa_url):
    sent: list[bytes] = []

    def post(url: str, body: bytes, timeout: float) -> None:
        sent.append(body)
        raise OSError("the receiver is down")

    w = World(opa_url, audit=AuditSender("http://receiver.test/v1/traces", namespace="platform-agents", post=post))
    try:
        assert w.check("add_issue_comment", SIGN_OFF_WITH_EMAIL)[1]["verdict"] == "deny"
        deadline = time.monotonic() + 5
        while not sent and time.monotonic() < deadline:
            time.sleep(0.05)
        assert sent and b"add_issue_comment" in sent[0]
    finally:
        w.close()
