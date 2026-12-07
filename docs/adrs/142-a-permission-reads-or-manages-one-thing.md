---
id: 142
title: A permission reads or manages one thing
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, iam, permissions, api-keys]
summary: Every permission is reading or managing one thing, and managing includes reading it; making and deleting a thing is managing what contains it, so no Agent can delete itself; one table lists every permission, and each API call names exactly one.
---

# ADR-142: A permission reads or manages one thing

**Date:** 2026-12-07 **Status:** Accepted **Owner:** @jezekra1

## Context

ADR-141 decides every request from a permission, so the platform needs one list of permissions that a reader can take in at once.
Today's three vocabularies name the same rights differently, and a few rights carry a verb of their own, such as deleting an Agent, only so that one line could say "on a sub-agent yes, on itself never".
In a tree of resources that rule follows from where a right is checked, so the special verb is no longer needed.

## Decision

Every permission names one thing and one of two verbs: `thing:read` or `thing:manage`.
Managing a thing includes reading that same thing, and no permission includes another.

- **Making and deleting a thing is managing what contains it.**
  `agents:manage` on the account makes and deletes its Agents.
  `subAgents:manage` on an Agent makes and deletes that Agent's sub-agents.
  An Agent therefore never deletes itself: deleting it is a permission on the account, where no Agent holds a role (ADR-141).
- A Satellite worker taking and reporting its jobs is `satelliteJobs:manage`.
- Reading an Agent, `agents:read`, includes its configuration: its environment variables and its channel bindings.
- **One table** lists every permission with one line saying what it allows; nothing else names a right.
- **Each API call names exactly one permission**, and the resource it applies to.
- A permission that only a person signed in may use, such as making API keys or naming an Agent's editors, is marked so in the table, and no API key ever carries it (ADR-143).
- The names are kept from the work that led here where they already fit; stored keys move to them once (ADR-143).

## Consequences

- **Easier:** about 70 permissions fit on one page, against about 280 if each API call had its own.
- **Easier:** the platform's own Agent key, a key a person makes, an editor and the web app all read the same names.
- **Harder:** a key cannot be allowed to make Agents and refused deleting them, since both are `agents:manage`.
- **Harder:** whoever may read an Agent reads its environment variables, so an editor sees them, and the People page has to say so.
- **Committed-to:** the names are a public contract, in stored keys and CLI flags; renaming one needs a migration.

## Alternatives Considered

- **One permission per API call, as Google Cloud does** — about 280 names, and a role becomes a list of hundreds of lines nobody reads.
- **Keep verbs of their own, such as create and delete** — no other thing has them, and the rule they encoded now follows from the tree.
- **Separate reads for environment variables and channel bindings** — not wanted: whoever may read an Agent reads how it is set up.
