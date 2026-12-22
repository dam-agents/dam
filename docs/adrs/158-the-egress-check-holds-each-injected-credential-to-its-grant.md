---
id: 158
title: The egress check holds each injected credential to its grant
status: accepted
supersedes:
subsystem: grant-scopes
tags: [access, sub-agents, egress, credentials]
summary: Each route of a gateway names the Connection credentials it injects, by their Secrets' keys, and the egress check refuses a request whose credential is not the one the Agent's grant names when the request is made; a gateway that names nothing passes, except for a sub-agent.
---

# ADR-158: The egress check holds each injected credential to its grant

**Date:** 2026-12-22 **Status:** Accepted **Owner:** @jezekra1

## Context

A grant names the credential an Agent's gateway sends: a derived credential's key, or the Connection's own Secret (ADR-155).
The controller mounts that Secret from the Agent's object, and the egress check was never told which one the gateway sends.
An object not yet written again after a grant changed kept the old credential on the wire.
A sub-agent then sent its parent's old, wider GitHub token after the parent's grant was narrowed.

## Decision

Each route of a gateway tells the egress check which Connection credentials it injects, and the check refuses a credential the grant does not name at that moment.

- **The route names what it injects.**
  Each credential is named by its Connection and its Secret's key, with no key for a Connection's own Secret.
  A route addressed to one Connection names that Connection's credentials alone.
  A route of no Connection names every credential it leaves on.
- **The grant is read when the request is made**, through the one read of a grant's terms, so a sub-agent's key is its parent's at that moment.
- **The bound is one check around the whole egress check.**
  It asks before the check and again when the check allows, and only ever turns an allow into a refusal.
- **A malformed list is refused.**
- **A gateway that names nothing passes, except for a sub-agent.**
  Such a gateway was rendered before this check, and refusing every Agent would stop them all until each gateway is rendered again.
  A connection the gateway passes on unopened injects nothing.

## Alternatives Considered

- **Trust the controller to render every change** — a missed or late render is the gap this closes, and nothing saw it.
- **Send the Secret's content or a hash of it** — the key already names the credential the grant chose, and no secret leaves the gateway.
- **Refuse a gateway that names nothing for every Agent** — every gateway rendered before this change would stop until rendered again.

## Consequences

- **Easier:** a stale credential on an Agent's object is refused at the next request, with nothing to sweep.
- **Harder:** each request that injects a credential costs a read of the Agent's grants, twice when it is allowed.
- **Harder:** an Agent whose gateway still holds an old credential is refused until its gateway is rendered again.
- **Committed-to:** every route of a gateway names what it injects, and a new route that asks the check must name it too.
