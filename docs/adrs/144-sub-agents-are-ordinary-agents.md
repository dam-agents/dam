---
id: 144
title: Sub-agents are ordinary Agents, made and driven with the dam CLI
status: accepted
supersedes:
subsystem: agent-lifecycle
tags: [access, iam, sub-agents, cli, invocations]
summary: A sub-agent is an ordinary Agent whose parent, recorded when it is made, never changes; an Agent makes, drives, enters and deletes its own sub-agents, up to a limit, with the dam CLI and its own key; agents:manage is checked on what holds an Agent, the account or the parent; only a person disables or enables an Agent; a link between machines opens only with the decision's answer; Invocations, their tools, SDKs and endpoints are removed.
---

# ADR-144: Sub-agents are ordinary Agents, made and driven with the dam CLI

**Date:** 2026-12-08 **Status:** Accepted **Owner:** @jezekra1

**Amends:** ADR-141 — the role `editor` on an Agent reaches its sub-agents; ADR-142 — where `agents:manage` is checked, that the `agent` role includes it, and a permission of its own for disabling and enabling; ADR-143 — an Agent may get machines, within a limit; ADR-132 and ADR-146 — the link between machines opens only with the access decision's answer.
The rest of all five stands.

## Context

ADR-141 gives an Agent the role `parentAgent` on its sub-agents, but no stored relationship says which Agent is whose sub-agent, so that role never applies.
Agents hand work to other Agents today through Invocations: twelve platform tools and two Driver SDKs, on a path the access decision never sees.
On that path the caller is known by the address it calls, and a sub-agent by the shape of its name.
Invocations keep their own copy of what an Agent is: launching, reaping, timeouts, result checks, questions to the owner, mirrored Connections, and their own chains for egress and spend, in about 12,000 lines.
An Agent now calls the platform with its own key through the `dam` CLI, so the same work can go through the one decision.

## Decision

A sub-agent is an ordinary Agent whose **parent** is another Agent in the same account.
The parent is a stored relationship of its own, recorded when the sub-agent is made, and it never changes.
An Agent makes, gives work to, enters and deletes its own sub-agents with the `dam` CLI and its own key, through the same decision as every other caller.
Invocations, their tools, their SDKs and their endpoints are removed, with no replacement.

- **What holds an Agent decides about it.**
  `agents:manage` makes, renames and deletes the Agents that something holds: the account holds its Agents, a parent holds its sub-agents.
  It is checked on the holder, never on the Agent itself.
  The `agent` role includes it, so an Agent manages its own sub-agents.
  No Agent renames or deletes itself, its parent or a sibling, because it holds no role on what holds them.
  There is no `subAgents:manage`.
- **What is inside a sub-agent is decided on the sub-agent**, through the parent's role `parentAgent`: its sessions and files, its terminal, putting it to sleep, waking and restarting it, and its schedules.
- **One level, held by the stored relationship itself**: it cannot record a parent that has a parent, whichever code writes it.
- **A limit on how many.** An Agent holds at most as many sub-agents as the install allows, ten unless the operator says otherwise; one more is refused.
  Nothing else bounds them: a sub-agent does not expire, and sleeps when idle like any Agent.
- **Making a sub-agent takes a name, a description, an avatar, a harness and a model, and nothing else**, for every caller.
  Everything else an Agent can hold is given afterwards, through the call and the permission that part already has.
- **A new sub-agent starts with what its parent holds, and less.**
  It runs on its parent's Template, with one model provider and the platform's Connection as itself, each only when its parent holds it.
  It carries what the owner restricted on its parent, tool approval included.
  It holds no other Connection and no network rule of its own.
- **Giving is copying, never wider.**
  What a parent gives a sub-agent is a copy no wider than the parent's own, the sub-agent's from then on, with its giver recorded (ADR-143).
  Which Connections, network rules and limits a parent gives, and how "no wider" is checked for each, is decided before any Agent gives one; until then only the owner gives a sub-agent more.
- **A sub-agent pays as its parent.**
  Its spend counts against its parent's limit; a limit of its own is among what a parent or the owner gives it later.
- **An Agent may now get machines.**
  ADR-143 named a machine among what no Agent's key gives; that part is amended.
  The limit above, the parent's spend limit and the owner's memory pool bound them.
- **Only a person disables and enables an Agent.**
  Taking an Agent out of service and putting it back is a permission of its own, `availability:manage`, which the owner and editors hold and no role of an Agent includes.
  So no Agent enables a sub-agent a person disabled.
- **What binds a parent is what the platform enforces outside the machine**: network rules and their approvals, Connections, spend and every platform call.
  Only a person answers a network approval.
- **A sub-agent's tool approval binds its own model, never its parent.**
  It starts as a copy of its parent's.
  The setting is kept inside the sub-agent's machine, whose files the parent may write, so it is no bound on the parent: what a parent does there runs as its own tool calls, under its own tool approval.
- **An editor of an Agent is an editor of its sub-agents.**
  The role `editor` on an Agent reaches its sub-agents: an editor sees them, talks to them, and makes and deletes them, with no terminal, Connections or network, as on the Agent.
- **The owner makes sub-agents too**, through the same call: `agents:manage` on the parent, which the owner's role reaches.
- **Every Agent holding the platform's Connection as itself may make sub-agents.**
  That Connection is the owner's switch until the owner can narrow the Agent's key (ADR-143).
- **Entering a sub-agent is one decision.**
  A parent enters its sub-agent's machine through the link between machines, the only way into a machine from another.
  The link opens only with a ticket the api-server gives for that one link, after it allows `terminal:manage` on the sub-agent with the parent's own key; the runner, which alone joins two machines, checks the ticket.
  The api-server decides every open link again each minute and whenever access changes, and has the runner close one it no longer allows.
  No link between machines admits an Agent on its own say, an Environment's included.
- **Deleting a parent deletes its sub-agents.**
- **A sub-agent makes no Environment**, so nothing an Agent makes has a machine below it.
- **What goes with Invocations:** results checked against a schema, a sub-agent's questions to the owner, a result delivered as a new turn that wakes the parent, script runs, and the copy of a sub-agent's conversation to its parent.
  A parent reads a sub-agent's answer from `dam run` or from its sessions.
  A report tool can be added later on this model.
- **Environments stay** until they are redesigned as sub-agents with a link from outside.
  Every access decision already reads an Environment as a sub-agent of the Agent it belongs to.
  The pieces they share with Invocations move to them before Invocations go.

## Consequences

- **Easier:** a sub-agent is listed, entered, billed and deleted like any Agent, through one decision; the Invocations module, the harness's sub-agent routes and tools, both SDKs and their web views (about 12,000 lines) go.
- **Easier:** a person and an Agent make a sub-agent with the same command, so the CLI's documentation and its tests cover both.
- **Easier:** the create call for a sub-agent accepts five fields, against 22 on the owner's create call, which also sets environment variables, a network preset, Connections and disk.
- **Harder:** an Agent that fanned work out with the Driver SDK now calls the CLI; it gets no schema-checked result, and no turn wakes it when a sub-agent finishes.
- **Harder:** until a parent can give Connections, a sub-agent an Agent makes reaches a model and the platform only; the owner gives it anything more.
- **Harder:** every model call of a sub-agent is checked against two limits, its own and its parent's.
- **Harder:** work a parent hands to a sub-agent set to ask before tools waits for a person, yet the setting does not bind the parent, which may change the sub-agent's files.
- **Harder:** a link between machines stays open while no api-server can reach its runner to close it.
- **Harder:** text an Agent reads can make it create sub-agents, up to the limit, without asking the owner, until the owner can narrow its key.
- **Harder:** a sub-agent cannot outlive its parent; to keep it, the owner keeps the parent.
- **Harder:** one more permission name; a stored key that may stop and start an Agent is given the new one once, so it keeps disabling and enabling.
- **Committed-to:** the parent relationship is stored, recorded once, and one level deep.
- **Committed-to:** `agents:manage` is checked on the holder of an Agent; a new kind of holder needs its own role to reach it.
- **Committed-to:** a platform tool an Agent calls outside the access decision can still do what its key may not, until those tools are replaced by the CLI.

## Alternatives Considered

- **`subAgents:manage` on the parent and `agents:manage` on the sub-agent** — two permissions in two places, and "never deletes itself" would rest on a row of the role table instead of on where the check is made.
- **Keep Invocations beside the CLI** — two ways to the same act, one of them outside the access decision.
- **Read the parent from the launch link or the inheritance record** — Environments share both, and the older tools nest up to sixteen levels deep.
- **Mirror the parent's Connections live** — a change to the parent would rewrite its sub-agents and undo what the owner chose for one of them.
- **Only the sub-agent's own spend limit** — ten sub-agents would hold ten times their parent's money.
- **Sub-agents that expire after a while asleep** — left out: an expiry is a setting of its own, which other kinds of Agent will need too.
- **The owner's full create call for sub-agents** — it sets environment variables, network presets, Connections and disk, none of which an Agent may change on itself.
- **Starting and stopping left as one permission with disabling** — a parent that may wake its sub-agent could then undo a person's disable.
- **Copying network rules one at a time now** — the most specific rule wins, so a copied allow without the parent's narrower deny reaches more than the parent.
- **A permission of its own for answering tool approvals** — a parent that writes its sub-agent's files can change its harness settings anyway, so the permission would promise what the machine cannot keep.
- **A link that expires after a few minutes instead of being closed** — every long session would reconnect, and a changed answer would still wait for the expiry.
- **Let the machine link keep its own rule** — two policies for one act, one of them outside the access decision.
