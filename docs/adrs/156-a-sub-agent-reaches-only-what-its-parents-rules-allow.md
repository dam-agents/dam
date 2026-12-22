---
id: 156
title: A sub-agent reaches only what its parent's network rules allow
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, sub-agents, egress]
summary: A sub-agent keeps network rules of its own, and each of its requests must also pass its parent's rules, read when the request is made; nothing is copied or kept in step, and no rule or approval on a sub-agent, the owner's too, opens what its parent's rules hold back.
---

# ADR-156: A sub-agent reaches only what its parent's network rules allow

**Date:** 2026-12-22 **Status:** Accepted **Owner:** @jezekra1

## Context

A parent, and whoever steers it, uses everything its sub-agents reach (ADR-144).
Since ADR-150 a sub-agent's requests were decided by its own rules alone.
A rule the owner wrote on a sub-agent, or an approval the owner gave it, then opened a host its parent could not reach, and the parent reached it through the sub-agent.
An App needs rules narrower than its parent's, so a sub-agent's rules cannot simply be its parent's.

## Decision

A sub-agent keeps network rules of its own, and each of its requests must also pass its parent's rules, read when the request is made.

- **The bound is one check around the whole egress check.**
  Every answer for a sub-agent passes it, whichever rule, approval or later code gave the answer.
  It only ever turns an allow into a refusal.
- **Nothing is copied or kept in step.**
  A change of the parent's rules holds for its sub-agents at their next request.
  No write of a rule or an approval is checked against the parent.
- **The parent is asked twice.**
  Before the check, so nobody is asked to approve what the parent cannot reach.
  Again when the check allows, so an answer that took long never outlives a rule the parent lost.
- **The parent lets a request through by its standing access only.**
  That is a rule of the parent that allows it, a model provider the parent holds, or an address of the platform itself.
  An approval the parent got once does not count.
- **A request the gateway did not open passes only where the parent allows the whole host.**
  A parent's rule that reads a method or a path there refuses it, because nobody read what it asks for.
- **The parent bounds the owner too.**
  This amends ADR-150, where a sub-agent's network followed nobody's, and ADR-149, where the owner granted a sub-agent more.
  The owner allows the host on the parent first.

## Alternatives Considered

- **Check every write of a rule against the parent** — an earlier build of this did; it needed every path that writes a rule or answers an approval to agree, and one missed path opened the bound.
- **A sub-agent follows its parent's rules** — an App runs untrusted code and needs fewer hosts than its parent (ADR-150).
- **Copy the parent's rules and keep the copies in step** — two stores that must agree, and a missed update widens a sub-agent without a trace.
- **Leave the owner free to give a sub-agent more** — the parent uses what its sub-agent reaches, so the owner would widen the parent without saying so (ADR-144).

## Consequences

- **Easier:** one function decides the bound, and its tests run it over the stored rules; no write path, present or future, can open it.
- **Easier:** removing a rule from a parent closes the host for its sub-agents at their next request, with nothing to sweep.
- **Harder:** a rule or an approval on a sub-agent beyond its parent is stored and does nothing; the refusal says so, and the pages of both Agents state the bound.
- **Harder:** each request of a sub-agent costs a read of its parent and of its parent's rules, twice when it is allowed.
- **Harder:** a sub-agent of a parent whose rules read paths on a host needs rules that read them too, or its unopened requests to that host are refused.
- **Committed-to:** the egress check stays the one place every forwarded request passes, and the bound stays around all of it.
