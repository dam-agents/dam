---
id: 152
title: An Agent that acts as its owner is never shared
status: accepted
supersedes:
subsystem: agent-editors
tags: [access, agent-editors, connections]
summary: An Agent that holds the platform Connection as its owner has no Agent Editors; naming one and giving a shared Agent owner access are refused under one lock per Agent, the access decision gives no editor role on such an Agent, and the release takes the editors off every Agent that is both.
---

# ADR-152: An Agent that acts as its owner is never shared

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @jezekra1

## Context

An Agent holds the platform Connection as itself, with a key that reaches only that Agent, or as its owner, with the owner's key.
As its owner it can make, change and delete every Agent and Connection of the owner.
Whoever makes an Agent act can use everything it holds, and an Agent Editor makes it act with every chat.
Until now the platform allowed an Agent to be both shared and acting as its owner, and only a warning on its People page said what that meant: through one prompt, every editor could act as the owner on everything the owner holds.

## Decision

An Agent that acts as its owner on the platform is never shared.
The owner cannot name an Agent Editor on it, and cannot give an Agent that has editors the platform Connection as its owner.
The platform Connection as itself stays allowed on a shared Agent, and taking every editor off is always allowed.

- An Agent acts as its owner when it holds a grant of the platform Connection with no scope or no key of its own, a grant from before scopes included.
- Both writes are checked where they are written, under the one lock every write of the Agent's grants holds, and each reads the other's state inside it, so two changes at once cannot pass each other.
- Every write that can give an Agent owner access takes that check.
- The access decision is the second wall: a person on the Editor List of such an Agent holds no editor role on it, so a write path the checks miss still gives nothing.
- A parent that acts as its owner passes no editors down to its sub-agents.
- The release takes the editors off every Agent that is both, records each removal, and the Agent's People page says whom it took off and why the Agent cannot be shared.
- Scope: Agent Editors only.
  Slack and Telegram channels where other people talk to such an Agent are the next step; other Connections an Agent holds as its owner are out, since whoever steers the Agent can already use those.

## Alternatives Considered

- **Keep the warning** — it told the owner, and left every editor able to act as the owner on everything.
- **Refuse in the access decision alone** — a stored list that names people who hold nothing misleads the owner and every reader of the list.
- **Check each write without a shared lock** — an editor named while the scope is cleared passes both checks at once.
- **Narrow the Agent to act as itself at the release** — it changes what an Agent the owner set up on purpose can do, with no one asked; taking editors off loses no data, since the owner can name them again.

## Consequences

- **Easier:** sharing an Agent never reaches past it; the owner's account is reachable only through Agents nobody else edits.
- **Harder:** an owner who wants both must keep two Agents; the agent the assistant creates acts as its owner from the start, so it cannot be shared until its owner narrows it.
- **Harder:** the release takes editors off without asking; each removal is recorded so the owner can see whom to add again.
- **Committed-to:** every write of an Agent's Editor List and of a grant that makes it act as its owner holds the Agent's grant lock; a new path that writes either must take it too.
- **Committed-to:** the access decision reads whether an Agent acts as its owner on every request, from the Agent's grants.
