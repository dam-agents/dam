---
id: 143
title: An API key narrows its principal, never widens it
status: accepted
supersedes: 070
subsystem: security-and-credentials
tags: [access, iam, api-keys, scopes, sub-agents, escalation]
summary: An API key belongs to one principal, a user or one Agent, and its scopes only narrow what that principal's roles allow; an Agent's key carries two lists, on itself and on its sub-agents, capped by its roles, and nothing an Agent does gives any Agent more reach.
---

# ADR-143: An API key narrows its principal, never widens it

**Date:** 2026-12-07 **Status:** Accepted **Owner:** @jezekra1

## Context

ADR-070 gave API keys five scopes and an Agent binding.
An Agent now holds a key of its own, and anything that can make an Agent act can use that key: a web page it reads, a message in a channel it answers, a file in a repository.
So what such a key allows must be safe in a stranger's hands, and the owner must be able to choose it per Agent.
ADR-141 decides every request from roles; this record says what a key adds to that, and how no Agent gains reach.

## Decision

An API key is a credential of exactly one principal, a user or one Agent, and its **scopes only narrow**: a request made with it is allowed when the principal's role allows it and the key's scopes name it.

- A **user's key** carries one list of scopes, over everything that user's roles reach.
- An **Agent's key** carries two lists: one for its own Agent and one for its sub-agents.
  The roles `agent` and `parentAgent` are their ceiling.
  The two lists are the switches an owner turns on and off per Agent, such as managing schedules on the Agent itself but not on its sub-agents.
- The platform issues every Agent's own key, as the credential its grant of the platform's Connection derives.
  Until the owner narrows that grant, the key holds everything the two roles give, so a permission added to a role reaches every such key with no change to stored keys.
  The owner's narrowing is kept on the grant, as a GitHub grant keeps its repositories, and the key holds a copy of it.
  A key a person makes for an Agent is the same kind of key, checked the same way.
- Kept from ADR-070: the `pk_` prefix in the bearer slot, a hash stored and the key shown once, a key refused once its owner is deactivated, and no key making or revoking keys.
- A key's **scopes** are not a grant's **scope**, the part of a Connection a grant reaches ([grant scopes](../architecture/grant-scopes.md)).

No Agent gains reach:

- The roles `agent` and `parentAgent` include no permission that gives any Agent more to reach: a host, a secret, a Connection, a machine, money, a person who can make it act, a looser rule, or speaking as the owner.
- A test names every change an Agent's key can cause, and a new one fails the build until a person reads it and adds it.
- **A sub-agent never reaches more than its parent through anything an Agent does.**
  - It starts with nothing; a regular sub-agent gets a model provider and the platform's Connection as itself, from what its parent holds.
  - A parent gives it only what the parent holds, no wider than the parent's own grant.
  - The service that writes a grant checks that for every principal, and records who gave it.
- **A parent works only through what its sub-agent holds.**
  A prompt it sends, a terminal it opens and a file it reads use the sub-agent's Connections, rules and spend, never the parent's.
- **Two exceptions, both the owner's alone.**
  - The owner, signed in, may give a sub-agent more than its parent holds, and the parent may then use it through the sub-agent.
  - What the owner takes from a parent stays with its sub-agents.
  The recorded giver of every grant keeps it possible to take a parent's loss from its sub-agents later.
- A permission only a person signed in may use is in no key's scopes.
- A request an Agent's roles or scopes do not allow is refused today.
  Asking the owner instead, to allow it once or always, can be added at the enforcement point without changing this model: always would add a scope, once a grant for that one request.

## Consequences

- **Easier:** the owner's future per-Agent switches fit the scope a grant already stores and a key's two lists; no new table is needed for them.
- **Easier:** the same code checks the key the platform issues and a key a person makes, so a test of one is a test of both.
- **Harder:** stored keys move once to the new names; a key bound to more than one Agent has no place in this model and is revoked by that move.
- **Harder:** a permission added to the `agent` or `parentAgent` role reaches at once every Agent whose owner has not narrowed its grant, so adding one decides for all of them.
- **Harder:** until a parent's loss reaches its sub-agents, a parent can still use, through a sub-agent, a Connection the owner took from it.
- **Committed-to:** an Agent's key has exactly two lists, and a grant records who gave it.
- **Committed-to:** the closed list of changes an Agent's key can cause; each new entry needs a person.

## Alternatives Considered

- **One list on an Agent's key** — cannot switch something on for the Agent itself and off for its sub-agents.
- **Entries with an area, an action and a reach** — rejected on 2026-12-04 as hard to read; the two lists say the same with plain names.
- **A key bound to a list of Agents (ADR-070)** — a key is a user's, over all they reach, or one Agent's; nothing in between.
- **The platform's key storing its lists, rewritten by a migration on every role change** — a forgotten migration leaves older Agents behind without a sign, and each one rewrites live credentials.
- **A parent's loss taken from its sub-agents now** — deferred by the owner; the recorded giver keeps it possible.
