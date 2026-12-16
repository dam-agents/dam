"""One data check: the gate's question, decided by ``sentry.decide``, as the gate's answer.

- ``valid_question``: the question, or None when it lacks what the check needs.
- ``people_of``: the people the call is made for, each ``{username, roles}``.
- ``answer_of``: the gate's answer for a ``Decision``:

  - ``allow``: ``{"verdict": "allow"}``;
  - ``block`` with sentences: ``{"verdict": "deny", "policy": [sentence, ...], "carries": ...}``,
    each sentence once, in the order the rules fired;
  - ``block`` with no sentence: ``undecided``, because no policy sentence states the refusal. The
    sentences are OPA's answer's, from the policy it serves: the shipped rules, in force before
    the onboarder first wrote the company policy's, state none;
  - ``undecided``: ``undecided``, with the reason ``decide()`` gave, such as OPA's failure, "no
    classifier configured", "the arguments are too large to classify (...)" (over the check's
    ``max_chars``), "the arguments could not be classified (ClassifierBusy)" (the classifier not
    free within the wait) or "the arguments are not well-formed Unicode (surrogate code units)".

  The reason is for the log; the gate refuses an undecided call with a retry, except one too
  large to classify, which a retry cannot pass: that one it refuses without.
- ``Checker``: the catalogue, the detector, OPA and the audit, and ``check(question)``. The data
  rules are the ones OPA serves, as the onboarder publishes them: the check reads no rule store,
  and a write of the onboarder reaches it once OPA serves it.
"""

from __future__ import annotations

import threading
from dataclasses import dataclass
from typing import Any

from sentry.audit import AuditSender
from sentry.classification import Detector
from sentry.data_rules.opa import OpaClient
from sentry.decide import ALLOW, BLOCK, Decision, decide
from sentry.store import CachedCatalogue

from .settings import DEFAULT_LOCK_WAIT_SECONDS, DEFAULT_MAX_CHARS

NO_SENTENCE = "refused by rules no policy sentence states: the policy's data rules are not in force yet"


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


class ClassifierBusy(TimeoutError):
    """The classifier was not free within the wait: the call is undecided."""


class LockedDetector:
    """A detector one call at a time: the model is shared by every request thread. A call waits at
    most ``wait_seconds`` for it and then raises ``ClassifierBusy``, which ``decide()`` answers as
    undecided, so no call waits past the gate's own wait."""

    def __init__(self, detector: Detector, wait_seconds: float = DEFAULT_LOCK_WAIT_SECONDS) -> None:
        self._detector = detector
        self._lock = threading.Lock()
        self._wait = wait_seconds

    def detect(self, text: str) -> list[tuple[int, int, str]]:
        if not self._lock.acquire(timeout=self._wait):
            raise ClassifierBusy(f"the classifier was not free within {self._wait} s")
        try:
            return self._detector.detect(text)
        finally:
            self._lock.release()


@dataclass
class Checker:
    """What a check needs: the catalogue, the detector, OPA and the audit. With no detector
    (``None``) every call is undecided ("no classifier configured"); a check that means to find
    nothing is given ``sentry.classification.NullDetector``. A call whose classifiable text is
    longer than ``max_chars`` is undecided before the detector reads it."""

    catalogue: CachedCatalogue
    detector: Detector | None
    opa: OpaClient
    audit: AuditSender | None = None
    max_chars: int = DEFAULT_MAX_CHARS

    def check(self, question: dict[str, Any]) -> tuple[dict[str, Any], Decision]:
        """The answer to a valid question, and the decision it comes from. The processing agent is
        the Agent's id, as the onboarder names it in the data rules."""
        arguments = question.get("arguments")
        decision = decide(
            arguments if arguments is not None else {},
            host=question["host"],
            agent=question["agent"]["id"],
            people=people_of(question),
            catalogue=self.catalogue,
            detector=self.detector,
            opa=self.opa,
            audit=self.audit,
            tool=question["tool"],
            max_classifiable_text=self.max_chars,
        )
        return answer_of(decision), decision
