---
id: 149
title: An Agent gives its sub-agents only what it holds
status: accepted
supersedes:
subsystem: sub-agents
tags: [access, iam, sub-agents, connections, egress, spend]
summary: An Agent gives its own sub-agents Connections, network rules and a spend limit, each no wider than its own at that moment; the service that writes each one checks that for every caller and records the giver; a wider gift is refused; an Agent takes back only what an Agent gave; only the owner, signed in, gives a sub-agent more.
---

# ADR-149: An Agent gives its sub-agents only what it holds

**Date:** 2026-12-09 **Status:** Accepted **Owner:** @jezekra1

**Amends:** ADR-143 — the role `parentAgent` now includes three permissions that change what a sub-agent reaches, each bounded where it is written; ADR-144 — which Connections, network rules and limits a parent gives, and how "no wider" is checked for each.
The rest of both stands.

## Context

A sub-agent starts with a model provider and the platform's Connection, and nothing else (ADR-144).
Only the owner gives it more, so an Agent whose sub-agent needs GitHub or one more host stops and waits for a person.
Letting the Agent give is not safe as the code stands: the call that writes a grant checks only that the owner owns the Connection.
Three side effects of that call also undo the owner: a host the owner removed is written again, an Agent left with no provider gets the install's shared one, and a parent's change is copied over its children.

## Decision

An Agent gives its own sub-agents Connections, network rules and a spend limit, each no wider than what the Agent itself holds at that moment.
The service that writes each of them checks that for every caller, and records who gave it.
A gift that is wider is refused with the reason, and only the owner, signed in, gives a sub-agent more.

- **Three permissions join the role `parentAgent`**: `connections:manage`, `egressRules:manage` and `spendLimits:manage`.
  The role `agent` includes none of them, so no Agent changes what it holds itself.
  They are among the switches an owner sets per Agent; until those exist, the platform's Connection is the switch (ADR-144).
- **A Connection.**
  An Agent gives a Connection it holds, as its own grant holds it: the same scope and the same tool access.
  The sub-agent gets a credential of its own, never its parent's.
  The platform's Connection is given as itself only, whoever gives it: a sub-agent never acts as its owner.
  A grant that limits Slack channels is the owner's to give.
- **A network rule.**
  An Agent writes an allow rule on its sub-agent only when every request the rule lets through is one the Agent's own rules let through at that moment.
  A doubt is read as wider.
  It writes no rule for a wildcard host, no deny, and no rule that would win over a deny the owner set on the sub-agent.
- **A Connection brings its hosts by the same check.**
  Each host of a Connection an Agent gives is written only where the giver reaches all of it.
  A host left out stays out until the owner adds it.
- **A spend limit.**
  An Agent sets a sub-agent's daily limit no higher than its own limit of the same kind.
  The sub-agent's spend still counts against its parent's limits (ADR-144).
- **Wider is refused, with what the giver lacks.**
  The refusal names the principal, the permission and the resource, so the owner's later approval of a refused call (ADR-141) can hold this one too.
- **An Agent takes back only what an Agent gave.**
  What the owner gave a sub-agent, or restricted on it, is the owner's alone.
  No Agent removes a sub-agent's last model provider.
- **The giver is recorded** on every grant, every network rule and every limit: the Agent, or the person.
- **A person's API key is held to the same bound on a sub-agent.**
  Only a person signed in gives a sub-agent what its parent does not hold.
- **Everything else under those permissions stays the owner's**: a network preset, a wildcard host, changing a rule, web search, the platform's own rule, a grant's scope, tool access and channels.
  A test lists every call the three permissions open, and a new one fails the build until a person reads it and says what an Agent may do there.
- **What a person removed stays removed, for every caller.**
  A host of a Connection that a person removed from an Agent is not written again when that Agent's Connections change.
  The owner brings it back by adding the rule.
- **Nothing follows the parent afterwards.**
  What a sub-agent was given is its own; a later change to its parent reaches it only when someone gives or takes again (ADR-143).

## Consequences

- **Easier:** an Agent gives its sub-agent GitHub or a host with one `dam` command and no person; before, every such gift was a stop for the owner.
- **Easier:** one check decides "no wider" for a network rule and for a Connection's hosts; it is the check that already holds the older tools' children to their launching Agent.
- **Easier:** the giver on each grant keeps it possible to take a parent's loss from its sub-agents later (ADR-143), and shows the owner what an Agent passed on.
- **Harder:** an Agent whose own rules deny part of a host cannot give that host as a whole; it gives the narrower rule, or the owner does.
- **Harder:** text an Agent reads can make it pass everything it holds to a sub-agent; the sub-agent then reaches what the Agent already reached, and no more.
- **Harder:** a parent cannot remove from its sub-agent what the owner gave it; the owner removes that.
- **Harder:** the three permissions also name calls an Agent must never make, so each of those now refuses an Agent in its own service, and the test of the closed list is what keeps a new call from opening by default.
- **Harder:** a model call of a sub-agent with a limit of its own reads one more counter.
- **Harder:** a host a person removed from a Connection's rules no longer returns on the next change; an owner who wants it back adds it.
- **Committed-to:** every service that writes what an Agent holds bounds the write by its giver, for every caller, and stores the giver.
- **Committed-to:** an Agent's gift is checked once, when it is written; a parent's later loss does not reach its sub-agents (ADR-143).

## Alternatives Considered

- **Copy the parent's rules for named hosts** — a parent could not give less than a whole host, and a copied allow needs every narrower deny of the parent copied with it.
- **Hold a sub-agent to its parent's rules at the gate on every request** — the owner could then give a sub-agent nothing beyond its parent, and a parent's loss would cascade; ADR-143 decided both the other way.
- **Ask the owner when a gift is wider** — the approval of a refused call is one feature for every permission (ADR-141), not a second path for this one.
- **Permissions of their own for giving** — three more names for the same three writes; the bound belongs to the write, whoever calls it.
- **Let a parent remove anything from its sub-agent** — it would undo what the owner chose there, which no Agent may.
- **Mirror the parent's Connections and rules live** — rejected in ADR-144: a change to the parent would rewrite what the owner chose for a sub-agent.
