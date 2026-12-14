---
id: 148
title: A Restricted Agent is a constraint on the Agent resource
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, iam, grants, restricted-agents, egress, data-leak]
summary: A Restricted Agent carries a constraint set at its creation and never changed, inherited down the resource tree: no role holds a permission that widens what it reaches, it holds only approved Connections at an approved scope, and the gateway and the web app close what the access decision cannot see.
---

# ADR-148: A Restricted Agent is a constraint on the Agent resource

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @jjeliga

## Context

An Agent that works with confidential data can send it out of the organization in many ways: a model call, a host it is allowed to reach, a tool that writes, an Agent it starts, a page it publishes, a picture a browser loads.
Each of these has its own setting today, and the owner, or an Agent that was misled, can loosen every one.
An owner who wants an Agent that cannot leak has to set them all and then never change one.
ADR-141 and ADR-143 now decide every request from roles on a resource tree, and give every Agent its Connections through grants with a scope.
Those two say what a principal may do.
Nothing yet says what nobody may do on one Agent.

## Decision

A **Restricted Agent** is an Agent resource that carries a constraint: its data does not leave the organization without a person's approval of the exact content that leaves.
The constraint is set when the Agent is created, is never changed, and is inherited by everything below it in the resource tree.

- **It is a property of the resource, not a setting.**
  No request sets or clears it after the create, and an Agent that exists cannot become restricted.
  Whether a person is offered a Restricted Agent may depend on a feature switch; whether an Agent is restricted never does.
- **No role widens it.**
  On a Restricted Agent no role, `owner` included, holds a permission whose use gives the Agent more to reach: a host, a Connection, a wider scope, a model, a channel, a person who can make it act, or a looser rule.
  The one access decision of ADR-141 enforces this, from the constraint the resource arrives with.
  A constraint only takes away: it never adds a permission to a role.
- **It holds only approved Connections.**
  A Restricted Agent is granted a Connection only when the install approves that Connection for Restricted Agents, and no wider than the approved scope.
  A model provider is a Connection, and its approved models are its scope.
  The service that writes a grant enforces this for every principal, as it enforces that a giver gives only what it holds (ADR-143).
- **It never acts as its owner.**
  Its grant of the platform's Connection stays scoped to the Agent itself.
- **It is inherited.**
  A sub-agent, a schedule and an Environment of a Restricted Agent are restricted, as a sub-agent already never reaches more than its parent (ADR-143).
- **The install's operators keep the approved sets**: which Connections, at which scope, which models and which hosts count as inside the organization.
  This record names the sets and not their contents.
- **What the access decision cannot see is closed where it happens.**
  A request that leaves the Agent's machine is decided at the gateway, by the same constraint.
  What a person's browser loads from an Agent's output is decided in the web app.
  Neither is decided on the Agent's machine.
- **Approval means the exact content.**
  A person's approval lets data out only where that person sees what leaves.
  An approval that shows a destination and not the content opens nothing on a Restricted Agent.
- **Each way out is closed by its own change.**
  Until all are closed the feature stays internal, and the mark promises nothing.

## Consequences

- **Easier:** the two roles an Agent holds already include no permission that gives it more to reach, and a test holds that list (ADR-143), so an Agent that was misled cannot loosen itself today; the constraint adds the owner and nothing else on that side.
- **Easier:** `editor` already leaves Connections, network rules, channels and settings to the owner (ADR-141), so an editor needs no rule of its own.
- **Easier:** one enforcement point serves API calls, sockets and file proxies (ADR-141), so a new API call cannot skip the constraint.
- **Easier:** a denial already names the principal, the permission and the resource (ADR-141), which is what a later step needs to ask a person instead of refusing.
- **Harder:** the decision of ADR-141 reads one table of roles; it now also reads a constraint from the resource, so the printed table of decisions gains a second dimension, restricted or not, for every permission the constraint takes away.
- **Harder:** `agent` includes managing its own Environments, artifacts, schedules and skills, and `owner` includes sharing a knowledge base and releasing a case study; each can carry data out, so each needs a decision of its own under the constraint.
- **Harder:** three enforcement places, the access decision, the gateway and the web app, must agree on one constraint; a way out closed in two of them is still open.
- **Harder:** an owner cannot make a mistake good: an Agent restricted by error is deleted and made again, and an Agent that should have been restricted is made again too.
- **Harder:** an install with no approved Connection for a model provider cannot run a Restricted Agent at all.
- **Committed-to:** the constraint is never cleared, so every later feature that lets an Agent reach something states what it does on a Restricted Agent.
- **Committed-to:** the operators' approved sets are install-level records that the `admin` role manages.

## Alternatives Considered

- **A mode of its own, with its own checks in each service**: the shape ADR-141 replaced: owner checks written by hand in about 65 API calls, with copies in sockets and file proxies.
- **A role, such as `restrictedOwner`**: roles come only from stored relationships (ADR-141), and a role adds permissions where this takes them away.
- **A setting the owner can turn off**: an owner who is asked to, or an Agent acting as its owner, turns it off, and data already sent does not come back.
- **Narrower key scopes alone**: scopes narrow a key, not a person signed in, so the owner would still loosen everything.
- **A preset of today's settings applied at create**: nothing keeps them, and each stays loosenable by the permission that manages it.
- **Enforced on the Agent's machine**: the Agent controls that machine.
