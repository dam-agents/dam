---
id: 141
title: API keys state access as entries of area, action and reach
status: accepted
subsystem: api-keys
tags: [api-keys, authorization, scopes]
summary: What a principal may do on the platform API is a list of entries, each an area, an action and the Agents it reaches; a key's scopes and agent binding are read as such entries, the platform writes an Agent's key as entries from its grant, and every gated procedure runs in the reach of the area and action it needs.
---

# ADR-141: API keys state access as entries of area, action and reach

**Date:** 2026-12-02 **Status:** Accepted **Owner:** @jezekra1 **Amends:** ADR-070

## Context

ADR-070 gave an API key a set of scopes and one agent binding that holds for all of them.
A key therefore cannot read one set of Agents and operate another, and an Agent that acts on the platform as itself needs exactly that: it reads itself, and must not operate itself, because operating includes answering its own approvals.
The work that lets an Agent create and run sub-agents needs a third and fourth reach on the same key.
Each of those could have been a rule of its own in the procedures concerned; the owner asked for one format instead.

## Decision

What a principal may do on the platform API is a list of **access entries**, each naming an area of the API, an action in it, and the Agents it reaches.
Entries add up, and each keeps its own reach: a wider reach for one action never widens another.

- A scope is the name of one area and one action. The scope names of ADR-070 stay, and so do their rules: reading an area comes with operating or managing it, and operating and managing are separate.
- A key made of scopes and one agent binding holds one entry for each scope, with the binding as the reach of each. No existing key changes what it may do, and none is rewritten.
- Only the platform writes entries, on the key it issues to an Agent from the Agent's grant of the platform Connection. Such a key carries no scopes and an empty binding, so a server that knows only those two gives it nothing.
- A person makes keys as scopes and one binding, as before. What an Agent's key may do follows its grant, so no person states entries by hand.
- A gate that needs an area and an action runs its procedure bound to the reach of the entries that cover that need. Code behind the gate reads the caller's binding as before, and that binding is the reach of the call.
- A part of the API that states no area and action sees the Agents that every entry of the key reaches: the narrowest reach, never the widest.

## Alternatives Considered

- **A rule in each procedure that needs a different reach** — every later need (sub-agents, running work in a sub-agent) would add another rule, and no one place would say what a key may do.
- **A map from scope to binding beside the existing columns** — keeps two formats, and the same area, action and reach are needed for access on other connections.
- **Letting a person state entries when making a key** — no caller needs it: an Agent's key is the platform's to write, and a hand-made entry would drift from the grant it should follow.
- **Rewriting every stored key into entries** — a server one version back would read no scopes and refuse every key during an upgrade or after a rollback.
- **Passing the reach to each of the roughly 150 places that read the caller's binding** — a place that was missed would keep the wrong reach silently; binding the whole call cannot miss one.
- **The widest reach for parts of the API that state no need** — an entry that reads every Agent would let a narrower action reach them too.

## Consequences

- **Easier:** an Agent's key can read its Agent and operate others, which no key could before.
  One test names the gate of every procedure and checks keys with a narrowed action against all of them, so a change to who may call what shows as a changed line.
  Later reaches, such as an Agent's own sub-agents, are new values of one field and need no new rule in a procedure.
- **Harder:** a call whose need has a reach other than the key's narrowest builds its request context twice.
  Two stored forms exist, scopes with a binding and stated entries, and every reader of a key goes through one function that turns either into entries.
  An Agent's key issued after this change stops working on a server rolled back to a version before it, until the key is issued again.
- **Committed-to:** the area and action names are the scope names of ADR-070, a public contract in CLI flags and stored keys.
  The narrowest reach is the default: a new surface that reads the caller's binding without stating a need stays within every entry.
