---
id: 150
title: "Invocations are removed: an Agent's only helpers are its sub-agents"
status: accepted
supersedes: [077, 094, 133, 135]
subsystem: sub-agents
tags: [sub-agents, invocations, environments, egress, connections, spend]
summary: Every Invocation tool, route, SDK, table, permission and screen is removed in one change, and sub-agents are the one way an Agent has helpers; an Environment is a sub-agent of the Agent that makes it, with network rules and Connections of its own only; only a person signed in gives any Agent a Slack Connection; at deploy a kept child its Agent launched itself becomes that Agent's sub-agent and every other child is removed; a sub-agent's parent pays and nothing else redirects spend; stored chats and usage history stay readable.
---

# ADR-150: Invocations are removed: an Agent's only helpers are its sub-agents

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @jezekra1

**Supersedes:** ADR-133 and ADR-135 — no Agent follows another's network rules or words rules for it any more.
**Amends:** ADR-109 — an Environment is now a sub-agent and may hold Connections; ADR-144 — what happens to the children alive when Invocations go, and an Environment counts as a sub-agent.
ADR-078 was already replaced by ADR-133.

## Context

ADR-144 decided that Invocations go, and ADR-149 gave a parent the grants it needs to equip a sub-agent without a person.
Until they go, an Agent has two kinds of helper: a sub-agent, which every access decision sees, and an Invocation child, which none sees.
Each kind has its own answer to who pays, whose network rules apply, what keeps a machine awake and what deletes it.
Children of the old kind are alive on installs today, so the removal must say what becomes of them.

## Decision

Every Invocation tool, route, SDK, table, permission and screen is removed in one change.
Sub-agents (ADR-144, ADR-149) are the one way an Agent has helpers, and an Environment is one of them.

- **What goes.**
  The twelve platform tools, the agent-side routes behind them, both Driver SDKs and the image skill that taught them.
  The delegation record and its runs, the two permissions that read and managed them, and the delegation cards, the list of children under an Agent and the command that listed kept ones.
  With them go what only they needed: the pin that held an Agent awake for a child, the sweep of throwaway Agents, and the chain an egress or spend decision walked to a child's root.
- **Children alive at deploy.**
  A child that was launched to be kept, by the Agent itself, and that still exists becomes an ordinary sub-agent of that Agent.
  Every other child is removed at deploy: one launched for a single result, and one launched by another child.
  The sub-agent model has no place for either: a sub-agent does not expire, and a parent has no parent (ADR-144).
- **An Environment is a sub-agent.**
  An Agent's Environment is recorded as its sub-agent before it exists, one level deep, under the same limit as its other sub-agents.
  It reaches only the hosts its own rules allow, and starts with none; its requests and approvals are its own.
  It holds only Connections its parent names at create, or grants later, each one its parent holds.
  Its parent copies rules to it and grants it Connections as to any sub-agent (ADR-149); only the owner gives it more.
  No Environment follows its Agent's rules or Connections, and no Agent words a rule for it.
- **Environments alive at deploy.**
  An Environment of an Agent that is no sub-agent becomes that Agent's sub-agent.
  One that followed its Agent's rules gets a copy of them; one that held rules its Agent worded loses those; one with its own copy keeps it.
  An Environment of a sub-agent is removed, since a sub-agent has no sub-agents.
- **Slack only from a person signed in.**
  Only a person signed in gives a Slack Connection, limited to some channels or not, to any Agent, whatever key the caller uses; a parent never is.
  The platform cannot tell a key in a person's hands from the same key inside an Agent, so a channel limit holds only if no key gives the Account again.
  The launch record that held a child to its launcher's channels goes.
  At deploy every sub-agent loses the Slack Connections it holds, and the owner grants them again where wanted.
- **A sub-agent's parent pays.**
  The payer of a sub-agent is its stored parent, and every other Agent pays for itself.
  Nothing else redirects spend.
- **Stored history stays readable.**
  An old chat shows the removed tools' calls as plain tool calls.
  Sessions that Invocations left in an Agent's home still read and list without an error.
  Usage history of earlier spawns stays in analytics; nothing adds to it.

## Consequences

- **Easier:** one model to read and to secure: 334 files and 2,906 mentions name Invocations today, and the server module alone is 36 files and 5,730 lines.
- **Easier:** who pays and whose rules apply is one stored parent, one level up; the removed chain was walked up to sixteen levels.
- **Easier:** every act on a helper passes the access decision; the twelve tools were calls outside it (ADR-144).
- **Harder:** an Agent no longer runs a command in a fresh machine and reads its stored output later; it runs the command in a sub-agent over the link, and nothing stores the output.
- **Harder:** no result is checked against a schema and none is delivered later as a turn; a parent reads the answer `dam run` prints, or the sub-agent's sessions.
- **Harder:** a helper cannot ask the owner a question with options, a deadline and a default, in the home feed or in Slack; the owner reads the sub-agent's chat.
- **Harder:** the owner no longer sees a helper's work as a card in the parent's chat, with its transcript and a way to continue from it; a sub-agent is listed as an Agent with a parent.
- **Harder:** a script that fanned work out with the Driver SDK, in JavaScript or Python, is rewritten on the `dam` CLI, within the limit of sub-agents for each parent, ten by default.
- **Harder:** a child removed at deploy takes its unfinished work and its disk with it; the Agent that launched it finds the tools gone.
- **Committed-to:** chats and sessions written before the removal keep reading without an error, though no screen is built for them.
- **Harder:** an Environment no longer follows its Agent's network rules or Connections as they change; its parent copies a host or grants a Connection to it each time.
- **Harder:** an Agent above its limit of ten sub-agents, its Environments counted, after deploy makes no new one until it is below.
- **Harder:** an Agent that reads Slack gets its Slack Connection from a person signed in, never from a key, a script or its parent.
- **Committed-to:** no Agent words a network rule for another, and no record of what one Agent takes from another stays.
- **Committed-to:** a check of a result, a question to the owner or a wake on finish, if wanted again, is built on sub-agents and the access decision (ADR-144).

## Alternatives Considered

- **Keep both models** — two answers to who pays, whose rules apply and who may act, one of them outside the access decision (ADR-144).
- **Keep the tools as a façade over sub-agents** — a schema-checked result, a later turn, an owner's question and a child that removes itself are what sub-agents lack, so most of the removed code would stay.
- **Convert every child** — a one-off child would outlive its one result and count against its parent's limit of ten, and a child of a child cannot have a stored parent.
