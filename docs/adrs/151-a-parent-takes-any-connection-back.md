---
id: 151
title: A parent takes any Connection back from its sub-agent
status: accepted
supersedes:
subsystem: sub-agents
tags: [access, sub-agents, connections]
summary: An Agent takes any Connection back from its sub-agent, its last model provider too; a sub-agent left without a provider gets none of the platform's accord, and only its owner grants it another.
---

# ADR-151: A parent takes any Connection back from its sub-agent

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @jezekra1

**Amends:** ADR-149 — the one refusal of a revoke, a sub-agent's last model provider, is dropped.
The rest of ADR-149 stands.

## Context

ADR-149 lets an Agent take any Connection back from its sub-agent, except the sub-agent's last model provider.
That exception guarded one path: an Agent left with no provider was given the install's shared one, which nobody had granted it.
ADR-149 itself closed that path for sub-agents: the platform never attaches a provider to a sub-agent, neither the shared one nor a new Connection of the owner's.
The exception now guards nothing, and it is a special rule a parent must learn about.

## Decision

An Agent takes any Connection back from its sub-agent, its last model provider too.
Revoking only narrows what the sub-agent reaches, so no revoke by a parent is refused.
A sub-agent left without a model provider stays without one: the platform gives it none of its own accord, and only its owner grants it another.

## Alternatives Considered

- **Keep the refusal** — it protects against no widening once the platform attaches no provider to a sub-agent, and it is one more rule in the grant check.
- **Refuse only when the sub-agent is running** — the sub-agent's model calls fail either way, and a parent that takes a provider does so on purpose.

## Consequences

- **Easier:** the grant check has one kind of refusal, a grant wider than the boundary Agent holds; a revoke has none.
- **Harder:** a parent can leave its sub-agent unable to make model calls; its calls fail until the owner grants it a provider again.
- **Committed-to:** the platform never attaches a model provider to a sub-agent by itself; if that changes, this decision needs to be revisited, since a revoke would then lead to a provider nobody granted.
