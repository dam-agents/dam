---
id: 154
title: An owner grants an Agent's own key a list of switches
status: accepted
supersedes:
subsystem: grant-scopes
tags: [access, iam, api-keys, connections]
summary: The owner grants the key an Agent holds from the platform's Connection one list of plain-language switches, as an OAuth grant lists its scopes; a new grant lists every switch but making sub-agents and Apps, a switch added later reaches no grant until its owner ticks it, and reading is always on; this replaces ADR-143's rule that an un-narrowed key grows with its roles.
---

# ADR-154: An owner grants an Agent's own key a list of switches

**Date:** 2026-12-11 **Status:** Accepted **Owner:** @jezekra1

## Context

ADR-143 lets an owner narrow an Agent's own key, and says that until the owner does, the key holds everything the `agent` and `parentAgent` roles give, so a permission added to a role reaches every such key.
Building the narrowing (#7425) showed that this gives a grant two states, narrowed or not, and that a narrowed one must also remember which switches its owner has seen.

## Decision

The grant of the platform's Connection stores one list: the switches its owner granted the Agent's own key, the way an OAuth or GitHub App grant lists its scopes.

- A switch has plain words and turns on one permission of the `agent` or `parentAgent` role that changes something; every such permission has one.
- Reading has no switch: the key always holds every read of its two roles.
- The key holds those reads and the permissions of the listed switches, nothing else.
- A new grant lists every switch but making sub-agents and making Apps; each starts a machine, so the owner turns them on for an Agent that needs them.
- Grants that existed before this decision list every switch, so no Agent loses what it uses.
- A switch added later is in no existing grant: the owner sees it unticked and decides.
- Only the owner, signed in, changes the list; a list naming anything but a switch is refused.

This replaces ADR-143's rule that a key its owner has not narrowed grows with its roles; the rest of ADR-143 stands.

## Alternatives Considered

- **Un-narrowed keys grow with the roles, narrowed ones keep on and off lists (ADR-143 as written)** — two states, plus a record of what the owner has seen to show a new switch.
- **Store what is switched off** — a switch added later would be on in every grant without its owner choosing it.

## Consequences

- **Easier:** a grant has one shape, so the web app, the CLI and the key read the same list; the first build needed two states and a seen list for the same switches (PR #7576).
- **Harder:** a change an Agent gains in a role reaches no Agent until its owner ticks the new switch, so a feature built on it needs each owner to act.
- **Harder:** a new Agent whose work makes sub-agents or Apps, such as one that builds a pull request's App, needs its owner to turn that on first.
- **Harder:** every key and grant existing before this needed a migration that lists every switch of the release, so that nothing they allow changed.
- **Committed-to:** every permission of the two roles that changes something has a switch; a test fails the build for one that has none.
