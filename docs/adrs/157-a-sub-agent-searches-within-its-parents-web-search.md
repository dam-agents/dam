---
id: 157
title: A sub-agent's web search is held to its parent's
status: accepted
supersedes:
subsystem: web-search-control
tags: [access, sub-agents, web-search]
summary: A sub-agent's web search control is turned on with its parent's and stays on while the parent's is, and the egress check also reads the parent's; a sub-agent's search is refused when either rule denies it and runs unasked only when both allow it.
---

# ADR-157: A sub-agent's web search is held to its parent's

**Date:** 2026-12-22 **Status:** Accepted **Owner:** @jezekra1

## Context

A parent, and whoever steers it, uses what its sub-agents reach (ADR-144).
A sub-agent copied its parent's web search control when it was made, and kept a web search rule of its own.
The owner could then turn the control off on a sub-agent, or turn it on for the parent later, or let a sub-agent search where its parent's rule asked or denied, and the parent searched through it.

## Decision

A sub-agent has web search control on while its parent has, and both rules hold on its searches.

- **The switch is kept in step, and only ever turned on.**
  A new sub-agent starts with its parent's setting, and turning it on for a parent turns it on for its sub-agents.
  Nobody turns it off for a sub-agent while its parent's is on; turning the parent's off leaves its sub-agents on.
- **The check does not rest on that step.**
  The egress check treats the control as on when the sub-agent's or its parent's is on.
  A sub-agent the step missed has its model calls refused, since its gateway does not send what the check reads.
- **The stricter rule decides, at each search.**
  A deny of either refuses the search, and it runs unasked only when both allow it; otherwise it waits for the owner.
- **A sub-agent may be stricter than its parent.**
  Its own control and rule stay its own, so an App can be held to more than its parent.
- **The parent bounds the owner too,** as for Connections (ADR-155) and network rules (ADR-156).

## Alternatives Considered

- **Nothing stored: every reader, the controller included, works the switch out from the parent** — the controller of an install that keeps Agents as Kubernetes objects reads no database and its Agent objects name no parent.
- **The parent's control and rule are the sub-agent's, with none of its own** — no App could be stricter than its parent.
- **Only the egress check reads the parent** — the sub-agent's gateway would not send the bodies the check reads, so its model calls would always be refused.

## Consequences

- **Easier:** one write path turns the switch on for a parent's sub-agents, the same in both stores; production keeps Agents as Kubernetes objects.
- **Harder:** turning the control off for a parent leaves it on for its sub-agents, and the owner turns each off.
- **Harder:** an "Always allow" on a sub-agent's approval runs it unasked only once its parent's rule allows search too.
- **Committed-to:** every reader in the api-server asks one function that adds the parent's setting, and a build check refuses any other read.
