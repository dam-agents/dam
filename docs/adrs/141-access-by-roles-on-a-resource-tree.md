---
id: 141
title: Access is decided by roles on a resource tree
status: accepted
supersedes:
subsystem: security-and-credentials
tags: [access, iam, roles, principals, api-keys, agent-editors, sub-agents]
summary: One decision answers every request, through the API, a socket or a file proxy — a principal (a user or an Agent) is allowed a permission on a resource when a role it holds there, from a relationship already stored, includes it and its credential's scopes name it; everything else is denied.
---

# ADR-141: Access is decided by roles on a resource tree

**Date:** 2026-12-07 **Status:** Accepted **Owner:** @jezekra1

## Context

Who may do what is decided today with three vocabularies: five scopes and an Agent binding on API keys (ADR-070), a separate list of permissions for Agent Editors, and owner checks written by hand inside about 65 API calls.
Sockets and file proxies repeat their own copies of those checks.
An Agent now calls the platform with a key of its own, and will make and drive sub-agents, so every new kind of caller has added another branch to each copy.
The model itself is small: two kinds of caller, a few relationships, one tree of things.
None of the code states it in words a reader already knows.

## Decision

Every request is decided by one decision: a **principal** is allowed a **permission** on a **resource** when a **role** it holds on that resource, or on the account above it, includes the permission, and its credential's scopes, when it has any, name it.
Everything else is denied.
The words are those of Google Cloud IAM.

- **Principals** are users and Agents.
  An Agent is a principal of its own, like a service account, inside its owner's account.
  A platform operator and an Agent Editor are users with a role.
  People in a channel, and text an Agent reads, act through the Agent and are no principal.
- **Credentials** prove a principal: a signed-in session, a user's API key, an Agent's API key.
  A credential may narrow its principal (ADR-143); it never decides alone.
- **Resources** form one tree: the install, an account, an Agent, a sub-agent.
  Every other record, such as a schedule, a network rule, an Environment, an artifact, an approval or a session, belongs to one Agent or to the account.
  The server reads which one from the record, never from the request.
  Sub-agents are one level deep: a sub-agent has no sub-agents.
- An account belongs to a user today.
  It is a node of its own, not the user, so an organisation can later hold an account in the same place.
- **Roles** come only from relationships the platform already stores, never from a second list:
  - `owner`: the user an account belongs to, on that account;
  - `editor`: a user on an Agent's Editor List, on that Agent;
  - `agent`: an Agent, on itself;
  - `parentAgent`: an Agent, on each of its sub-agents;
  - `admin`: a platform operator, on the install.
- A role held on an account reaches everything in it; a role held on an Agent covers that Agent alone.
  An Agent holds no role on its account, so nothing of the account is reachable as an Agent.
- **One table** says which permissions each role includes; a permission no role includes is denied to everyone.
  `editor` includes working with the Agent as its owner does: talking to it, its files, starting and stopping it, its schedules, skills, artifacts and Environments.
  It leaves to the owner what changes what the Agent holds or who reaches it: its Connections, network, channels, editors, settings, environment variables, terminal, spend limits, and deleting it.
  A test holds the ladder: `owner` includes everything `editor` does, and `editor` everything `agent` does, which is the most the platform's key on an Agent holds.
- **Layers**, each with one job:
  - authentication turns a credential into a principal;
  - one enforcement point, shared by API calls, sockets and file proxies, finds the resource, the role and the decision, and records it;
  - the Environment gate asks the same decision before it lets the owner or an editor open an Environment;
  - the decision reads no data, and the web app uses the same one to show what a person may do;
  - services hold the business rules, such as a giver giving only what it holds (ADR-143);
  - data access is filtered by what the enforcement point allowed.
- A request names its **actor**, who acts, and its **account**, whose data, budget and connections are used, as two separate things.
  No principal is ever turned into another: an editor's change is the editor's, made on the owner's account.
- A denial names the principal, the permission and the resource, so that a later step can hold a denied call for its owner's approval instead of refusing it.

## Consequences

- **Easier:** one enforcement point replaces the hand-written checks in about 65 API calls and the copies in sockets and file proxies, so a new API call cannot forget its check: it has nowhere else to declare its access.
- **Easier:** the decision for each of the 294 API calls on main, for each role and credential, can be printed as one table and held by a test.
- **Easier:** the audit trail names who acted, an editor or an Agent, where today it records the owner and a side note.
- **Harder:** every API call, socket and proxy moves to the enforcement point and names its resource, and every service that reads "the caller" has to choose between the actor and the account.
- **Harder:** an editor who talks to an Agent makes it act with everything its owner gave it, Connections included, so naming an editor trusts them with all of that.
- **Harder:** an editor who should reach an Agent's sub-agents, or a role that is not a stored relationship, needs a change to the model, not a setting.
- **Committed-to:** roles come from stored relationships alone: the account's user, the Editor List, the parent link and the operator role.
- **Committed-to:** sub-agents are one level deep; Agents that the older sub-agent tools start can nest today, and the step that builds sub-agents with an Agent's key decides what becomes of them.

## Alternatives Considered

- **A relationship engine, such as Zanzibar or OpenFGA** — earns its cost with many resource types and sharing a user defines; here five fixed roles come from four stored relationships, and an engine adds a service and a modelling language.
- **A policy language, such as Cedar or OPA** — a second language and an engine to read one table.
- **Three kinds of caller: a person, an owner key, an Agent key** — mixes who acts with how they proved it, so every check branches three ways.
- **Every role reaches down the tree** — an editor of an Agent would reach sub-agents nobody shared with them.
- **The account is the user** — simpler today, but an organisation owning Agents would then change every service that reads it.
- **An editor acts in a context made for the owner** — "who did this" has two answers, and every audit record needs a side note.
