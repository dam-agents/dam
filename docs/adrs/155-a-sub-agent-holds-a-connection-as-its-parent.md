---
id: 155
title: A sub-agent holds a Connection as its parent holds it
status: accepted
supersedes:
subsystem: sub-agents
tags: [access, iam, sub-agents, connections]
summary: A sub-agent's grant of a Connection is a reference to its parent's grant and carries no scope, tool access, channel limit or credential of its own; every read takes them from the parent's grant, the grant exists only while the parent's does, and the parent bounds every grant on a sub-agent, the owner's too; the platform's own Connection is the exception.
---

# ADR-155: A sub-agent holds a Connection as its parent holds it

**Date:** 2026-12-22 **Status:** Accepted **Owner:** @jezekra1

## Context

A parent, and whoever steers it, uses everything its sub-agents hold (ADR-144).
Giving was copying, checked once when written (ADR-144, ADR-149).
So a sub-agent kept a Connection its parent later lost, kept a scope its parent later narrowed, and the owner could give it a Connection its parent never held.
Each of those is reach the parent was never given (#7583).
A first attempt kept the copies and compared them with the parent's on every write.
It needed a comparison per kind of scope, a sync on each change of a parent, and a repair for rows written before: 82 files and 3,800 added lines for Connections alone.

## Decision

A sub-agent holds a Connection as its parent holds it.
Its grant is a reference to its parent's grant of the same Connection, and carries no scope, tool access, channel limit or derived credential of its own.

- **Every read takes those from the parent's grant.**
  A change of the parent's grant holds for its sub-agents at once.
  Nobody changes them on a sub-agent.
- **The grant exists only while the parent's does.**
  It cannot be written while the parent holds none, and it goes in the statement that removes the parent's.
- **The parent bounds every grant on a sub-agent, the owner's signed in too.**
  This amends ADR-149, where the owner granted a sub-agent more, and ADR-144, where what was given was the sub-agent's from then on.
  It amends ADR-150 too, where a sub-agent did not follow its parent's Connections and no record tied one Agent's access to another's.
- **The rule is in the table's constraints and in application code, never in a database trigger.**
  One read resolves a grant, one writer decides how a grant is held, and a build check refuses any other read of what a grant reaches.
- **The platform's own Connection is not held this way.**
  Each Agent holds it with a key of its own (ADR-143).
- **Existing copies follow their parent's grant from this release on.**
  A copy that was narrower than its parent's becomes as wide as its parent's, never wider.
  A grant whose parent holds none is removed.
- **A sub-agent cannot hold less of a Connection than its parent, for now.**
  When that is wanted, the reference is where a narrower term goes, checked to be within the parent's.

## Alternatives Considered

- **Keep the copies and compare on every write** — the first attempt: every new kind of scope needs its own comparison, and every path that changes a parent needs a sync.
- **A copy the database keeps equal with triggers** — still a copy, and the rule would live where application code does not show it.
- **A table of links beside the grants** — six more reads of who holds what would have to join it, and it repeats the fields each Agent keeps on a grant.
- **Leave it as copying** — rejected by #7583: a sub-agent outlives its parent's loss of a Connection.

## Consequences

- **Easier:** a parent's loss or narrowing of a Connection reaches its sub-agents' grants with no write of ours; the foreign key and the one read do it.
- **Easier:** no comparison of two scopes exists, so a new kind of scope needs none.
- **Harder:** a sub-agent cannot hold fewer repositories, read-only tools or fewer Slack channels than its parent; the owner narrows the parent instead.
- **Harder:** widening a parent's grant widens its sub-agents' at once.
- **Harder:** the owner no longer grants a sub-agent a Connection its parent lacks, and grants the parent first; the parent could already use it through the sub-agent (ADR-144).
- **Harder:** an empty stored value reads as no limit, so a read of a grant that skips the parent would give a sub-agent more than its parent; the build check is what refuses such a read.
- **Harder:** a controller that reads Agent objects and no database sees only what they name, so a sub-agent's object names its parent for such a Connection, and the controller reads the parent's object at each render.
- **Committed-to:** the reference on the grant and its two constraints, and the controller's view, which resolves a grant the same way.
