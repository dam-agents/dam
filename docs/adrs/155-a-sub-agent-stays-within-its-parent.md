---
id: 155
title: A sub-agent stays within its parent
status: accepted
supersedes:
subsystem: sub-agents
tags: [access, iam, sub-agents, connections, egress, web-search]
summary: A sub-agent never holds, reaches or sends more than its parent does at that moment, whoever writes its grants and rules, the owner included; its grant of a Connection is a reference to its parent's, its requests and searches must also pass its parent's rules, and the egress check refuses a credential the grant does not name.
---

# ADR-155: A sub-agent stays within its parent

**Date:** 2026-12-23 **Status:** Accepted **Owner:** @jezekra1

## Context

A parent, and whoever steers it, uses everything its sub-agents hold (ADR-144).
Giving was copying, checked once when written (ADR-144, ADR-149).
So a sub-agent kept a Connection its parent later lost, and a scope its parent later narrowed.
The owner could also give it a Connection, a network rule or a web search its parent never had.
Each of those is reach the parent was never given (#7583).

## Decision

A sub-agent never holds, reaches or sends more than its parent does at that moment.
The parent bounds every grant and rule on a sub-agent, the owner's signed in too.
Nothing of the parent's is copied: it is read when it is used.

- **What it holds.**
  Its grant of a Connection is a reference to its parent's grant and stores no scope, tool access, channel limit or credential.
  The table refuses the reference while the parent holds none, and deletes it with the parent's.
- **What it reaches.**
  It keeps network rules of its own, and each request must also pass its parent's rules.
  A web search follows the stricter of the two rules, and web search control is on while the parent's is.
- **What it sends.**
  A gateway holds what it was last rendered with.
  So the egress check refuses a credential the grant does not name at that moment, for every Agent.
  A refused gateway is refreshed.
- **Both requests and credentials are checked twice**: before the egress check, and again when it allows, because an approval can take long.
- **The rule lives in the table's constraints and in application code**, never in a database trigger.
- **The platform's own Connection is the exception.**
  Each Agent holds it with a key of its own (ADR-143).

This amends ADR-144 and ADR-150, where what was given was the sub-agent's from then on, and ADR-149, where the owner granted a sub-agent more.

## Alternatives Considered

- **Keep the copies and compare on every write** — tried first: every kind of scope needed a comparison and every change of a parent a sync and a repair, 82 files for Connections alone.
- **Database triggers that keep the copies equal** — still copies, and the rule would live where application code does not show it.
- **Only the check on each request** — a narrowed parent would break its sub-agents instead of narrowing them, and a Connection the parent lost would still be listed on them.
- **The controller reads the parent's object at each render** — tried: a second place that decides what a grant means, and a gateway not yet rendered still sends the old credential.
- **Close the parent's lost access on open streams** — left out: a stream is checked when it opens, as for every Agent.

## Consequences

- **Easier:** a parent's loss or narrowing holds for its sub-agents from their next request, with no write on them.
- **Easier:** no two scopes are ever compared, so a new kind of scope needs no code here.
- **Easier:** a gateway a refresh missed is refused and then refreshed, for every Agent.
- **Harder:** a sub-agent cannot hold less of a Connection than its parent; the owner narrows the parent instead.
- **Harder:** widening a parent widens its sub-agents at once.
- **Harder:** at the upgrade a sub-agent loses a Connection its copy held on other terms than its parent's, because following the parent could give it more; the owner or the parent gives it again.
- **Harder:** after a grant changes, requests that use it are refused until the gateway is rendered again, where the old credential was sent before.
- **Harder:** each request costs one read of the Agent's grants, and one of the parent's rules for a sub-agent, twice when it is allowed.
- **Harder:** an empty stored value reads as no limit, so a read of a grant that skips the parent would give more; a build check refuses such a read.
- **Committed-to:** the reference on the grant with its two constraints, and the list of credentials each gateway route names.
