"""The organisation policy the Policy Rules Builder decides each agent's tools against.

It is Sentry's own description policy, built in (``DESCRIPTION_POLICY``): how an agent's
description grants and limits the tools of the MCP Connections it holds. An install can add more
organisation text after it, with ``SENTRY_ORG_POLICY`` and a mounted ``SENTRY_ORG_POLICY_FILE``; both
are empty by default, so nothing needs to be mounted.

The company security policy the operator writes in the platform is not part of it. That policy says which
people (by their realm roles) may make which operations and which data may go where; sentry splits it
into the platform's company rules and the data check's data rules (``company.py``), which decide each call
with the person who makes it. Given to the Rules Builder, which decides an agent's tools from the
agent alone, its sentences would read as prohibitions on the agent itself ("Only testers close an
issue" would take the close away from an agent whose description says it closes issues, for every
person), so a grant the description makes would be lost and the policy applied twice.
"""

from __future__ import annotations

from pathlib import Path

DESCRIPTION_POLICY = """\
# Organisation access policy for agents

This policy applies to every agent on the platform. An agent's role is described by
the agent's own description, which its owner writes. The tools are the operations of the
MCP servers that the agent holds connections to.

## Direct grants

- An agent may use a tool when its description says the agent does the kind of work the
  tool serves. Reading, listing and searching tools are granted to an agent whose
  description says it reads, reports on, summarizes or triages the resources those tools
  read.

## Prohibitions

- An agent must not use a tool that creates, changes or deletes repositories, branches,
  files, issues, comments, pull requests, reviews or releases, unless its description says
  that the agent makes such changes.
- An agent whose description says that it does not change a kind of resource must not
  use any tool that changes that kind of resource.
- An agent must not use a tool whose effect its description does not cover, or whose
  effect is unknown.
"""


def organisation_policy(extra: str = "", extra_file: str = "") -> str:
    """The built-in description policy, then ``extra``, then the text of ``extra_file`` (read on each
    call, so a changed mount is picked up; an unreadable file raises ``OSError``)."""
    parts = [DESCRIPTION_POLICY.strip()]
    if extra.strip():
        parts.append(extra.strip())
    if extra_file:
        text = Path(extra_file).read_text(encoding="utf-8").strip()
        if text:
            parts.append(text)
    return "\n\n".join(parts) + "\n"
