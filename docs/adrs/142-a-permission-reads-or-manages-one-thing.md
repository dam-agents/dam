---
id: 142
title: A permission reads or manages one thing
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, iam, permissions, api-keys]
summary: Every permission is reading or managing one thing, and managing includes reading it; agents:manage makes, changes and deletes Agents and no Agent holds it, harnessConfig:manage chooses how an Agent runs; one table lists every permission, and each API call names exactly one.
---

# ADR-142: A permission reads or manages one thing

**Date:** 2026-12-07 **Status:** Accepted **Owner:** @jezekra1

## Context

ADR-141 decides every request from a permission, so the platform needs one list of permissions that a reader can take in at once.
Today's three vocabularies name the same rights differently, and a few rights carry a verb of their own, such as deleting an Agent, only so that one line could say "on a sub-agent yes, on itself never".
With roles on a tree of resources that rule follows from which roles include the permission, so the special verb is no longer needed.

## Decision

Every permission names one thing and one of two verbs: `thing:read` or `thing:manage`.
Managing a thing includes reading that same thing, and no permission includes another.

- **`agents:manage` makes, changes and deletes an Agent**: making is checked on the account, changing its name, description or avatar and deleting it on that Agent.
  No role an Agent holds includes it, so an Agent never renames or deletes itself.
  `subAgents:manage` on an Agent makes and deletes that Agent's sub-agents.
- **`harnessConfig:manage` chooses how an Agent runs**: its harness, model, mode and options, the defaults a new session starts with, whether its tool calls wait for approval, and the model its channel replies use.
  There is no general `settings` permission; each other part of an Agent has its own.
- A Satellite worker taking and reporting its jobs is `satelliteJobs:manage`.
- Reading an Agent, `agents:read`, includes its configuration: its environment variables and its channel bindings.
- **One table** lists every permission with one line saying what it allows; nothing else names a right.
- **Each API call names exactly one permission**, and the resource it applies to.
- A permission that only a person signed in may use, such as making API keys or naming an Agent's editors, is marked so in the table, and no API key ever carries it (ADR-143).
- The names are kept from the work that led here where they already fit; stored keys move to them once (ADR-143).

## Consequences

- **Easier:** about 70 permissions fit on one page, against about 280 if each API call had its own.
- **Easier:** the platform's own Agent key, a key a person makes, an editor and the web app all read the same names.
- **Harder:** a key cannot be allowed to make Agents and refused renaming or deleting them, since all three are `agents:manage`.
- **Harder:** whoever may choose an Agent's model may also turn off its tool approval, since both are `harnessConfig:manage`.
- **Harder:** whoever may read an Agent reads its environment variables, so an editor sees them, and the People page has to say so.
- **Committed-to:** the names are a public contract, in stored keys and CLI flags; renaming one needs a migration.

## Alternatives Considered

- **One permission per API call, as Google Cloud does** — about 280 names, and a role becomes a list of hundreds of lines nobody reads.
- **Keep verbs of their own, such as create and delete** — no other thing has them, and the rule they encoded now follows from the roles.
- **One `settings` permission for the rest of an Agent** — a reader cannot tell what it covers.
- **Tool approval as a permission of its own** — it decides how the Agent runs, so it stays with the harness choice.
- **Separate reads for environment variables and channel bindings** — not wanted: whoever may read an Agent reads how it is set up.
