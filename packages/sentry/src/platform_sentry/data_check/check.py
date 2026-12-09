"""One data check: the gate's question, decided by ``sentry.decide``, as the gate's answer.

- ``valid_question``: the question, or None when it lacks what the check needs.
- ``people_of``: the people the call is made for, each ``{username, roles}``.
- ``answer_of``: the gate's answer for a ``Decision``:

  - ``allow``: ``{"verdict": "allow"}``;
  - ``block`` with sentences: ``{"verdict": "deny", "policy": [sentence, ...], "carries": ...}``,
    each sentence once, in the order the rules fired;
  - ``block`` with no sentence (the shipped rules, before the onboarder wrote the company
    policy's): ``undecided``, because no policy sentence states the refusal;
  - ``undecided``: ``undecided``, with the reason ``decide()`` gave.

  The reason is for the log; the gate refuses an undecided call with a retry.
- ``PolicyCache``: the composed data rules, read again from the rule store at most every TTL, so a
  write of the onboarder reaches the check; the last policy read stays in force while the store
  cannot be read.
- ``Checker``: the stores, the detector, OPA and the audit, and ``check(question)``.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

from sentry.audit import AuditSender
from sentry.classification import Detector
from sentry.data_rules.opa import OpaClient
from sentry.data_rules.written import ComposedPolicy
from sentry.decide import ALLOW, BLOCK, Decision, decide
from sentry.store import CachedCatalogue, RuleStore

NO_SENTENCE = "refused by rules no policy sentence states: the policy's data rules are not in force yet"
NO_POLICY = "the data rules could not be read"


def valid_question(doc: Any) -> dict[str, Any] | None:
    """The gate's question, or None when it lacks what the check needs."""
    if not isinstance(doc, dict):
        return None
    agent, connection = doc.get("agent"), doc.get("connection")
    if not isinstance(agent, dict) or not isinstance(agent.get("id"), str) or not isinstance(agent.get("name"), str):
        return None
    if not isinstance(connection, dict) or not isinstance(connection.get("name"), str):
        return None
    if not isinstance(doc.get("host"), str) or not isinstance(doc.get("tool"), str) or not doc["tool"]:
        return None
    if not isinstance(doc.get("operations", []), list):
        return None
    people = doc.get("people")
    if people is not None and not isinstance(people, list):
        return None
    return doc


def people_of(question: dict[str, Any]) -> list[dict[str, Any]]:
    """The people the call is made for, each {username, roles}; none for a call nobody is behind."""
    out = []
    for person in question.get("people") or []:
        if not isinstance(person, dict) or not isinstance(person.get("username"), str) or not person["username"]:
            continue
        roles = person.get("roles")
        out.append(
            {
                "username": person["username"],
                "roles": [r for r in roles if isinstance(r, str) and r] if isinstance(roles, list) else [],
            }
        )
    return out


def answer_of(decision: Decision) -> dict[str, Any]:
    """The gate's answer for ``decision`` (the module docstring)."""
    if decision.outcome == ALLOW:
        return {"verdict": "allow"}
    if decision.outcome == BLOCK and decision.sentences:
        return {"verdict": "deny", "policy": list(dict.fromkeys(decision.sentences)), "carries": decision.carries}
    if decision.outcome == BLOCK:
        return {"verdict": "undecided", "reason": NO_SENTENCE}
    return {"verdict": "undecided", "reason": decision.reason or "no decision"}


class PolicyCache:
    """The rule store's composed policy, read again at most every ``ttl`` seconds."""

    def __init__(self, store: RuleStore, ttl: float = 5.0, clock: Callable[[], float] = time.monotonic) -> None:
        self._store = store
        self._ttl = ttl
        self._clock = clock
        self._lock = threading.Lock()
        self._value: tuple[float, ComposedPolicy] | None = None

    def get(self) -> ComposedPolicy:
        """The policy; the last one read when the store cannot be read now. Raises when none was
        ever read."""
        with self._lock:
            if self._value is not None and self._clock() - self._value[0] < self._ttl:
                return self._value[1]
        try:
            policy = self._store.composed()
        except Exception:
            with self._lock:
                if self._value is not None:
                    return self._value[1]
            raise
        with self._lock:
            self._value = (self._clock(), policy)
        return policy


class LockedDetector:
    """A detector one call at a time: the model is shared by every request thread."""

    def __init__(self, detector: Detector) -> None:
        self._detector = detector
        self._lock = threading.Lock()

    def detect(self, text: str) -> list[tuple[int, int, str]]:
        with self._lock:
            return self._detector.detect(text)


@dataclass
class Checker:
    """What a check needs: the composed policy, the catalogue, the detector, OPA and the audit."""

    policy: PolicyCache
    catalogue: CachedCatalogue
    detector: Detector | None
    opa: OpaClient
    audit: AuditSender | None = None

    def check(self, question: dict[str, Any]) -> tuple[dict[str, Any], Decision | None]:
        """The answer to a valid question, and the decision it comes from (None when the data rules
        could not be read). The processing agent is the Agent's id, as the onboarder names it in
        the data rules."""
        try:
            policy = self.policy.get()
        except Exception:  # noqa: BLE001 - no data rules to decide by: undecided
            return {"verdict": "undecided", "reason": NO_POLICY}, None
        arguments = question.get("arguments")
        decision = decide(
            arguments if arguments is not None else {},
            host=question["host"],
            agent=question["agent"]["id"],
            people=people_of(question),
            policy=policy,
            catalogue=self.catalogue,
            detector=self.detector,
            opa=self.opa,
            audit=self.audit,
            tool=question["tool"],
        )
        return answer_of(decision), decision
