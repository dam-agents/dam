# API keys

Last verified: 2026-12-02

## Overview

An **API key** is a long-lived credential a person makes for a caller with no browser session: the `dam` CLI in a pipeline, a cron job, a Satellite's worker.
It shares the `Authorization: Bearer` slot with Keycloak tokens and is marked by a `pk_` prefix; the bearer middleware dispatches by prefix and both paths yield one principal shape.
The plaintext is shown once, and the database keeps only its hash.
A key acts for its owner: it carries the owner's `sub`, what it may do, and optionally the Agent it belongs to.
An **Agent's API key** belongs to one Agent and is issued only by the platform, as the derived credential of a scoped grant of the platform Connection ([connections](connections.md)); a call made with it is that Agent's call.
A key never acts as a platform operator, and never as an Agent Editor ([agent-editors](agent-editors.md)).

## What a key may do

What a principal may do is a list of **access entries**.
Each entry names an area of the API (agents, credentials, satellites), an action in it (read, operate, manage, serve) and a reach: every Agent, or a list of them.

- Entries add up, and each keeps its own reach: a wider reach for one action never widens another.
- Reading an area comes with operating or managing it.
  Operating and managing are separate: a key that manages Agents does not run work in them.
- A **scope** is the name of one area and action, such as `agents:operate`.

A key is stored in one of two forms.

- **Scopes and one agent binding**, the form of every key a person makes.
  The key holds one entry for each scope, and the binding is the reach of every one of them.
- **Entries of its own**, the form of an Agent's API key, which the platform writes from the Agent's grant of the platform Connection.
  Each action can then have its own reach.
  Such a key is stored with no scopes and an empty binding, so a server from before entries gives it nothing.
  Today an Agent's key holds one entry, reading its Agent.

A signed-in person holds every scope on every Agent.

## Gates

A tRPC procedure is built on a gate that names the area and action it needs, and for some, that the need must reach every Agent.
The gate refuses a principal with no entry that covers the need.
Otherwise the procedure runs bound to the reach of the covering entries: the request context is the caller's, with those Agents as its binding.
Code behind the gate, in routers and services alike, reads that binding and nothing else, so one call never mixes the reach of two actions.
The relays to an Agent — its live sockets, the runtime's tRPC relay and the file import — ask whether the key operates that Agent.

A part of the API that names no area and action sees the Agents that every entry of the key reaches.
That is the narrowest reach, so a surface that only reads the binding stays within every entry.

Some procedures are not open to keys at all: making and revoking keys needs an interactive sign-in, so a leaked key cannot make another, and operator actions need the operator role, which only a sign-in carries.

## Making a key

A person makes a key in Settings or with `dam auth token create`, up to a fixed number of live keys, as scopes and one binding.
Managing Agents and serving Satellites reach every Agent: management procedures span the owner's Agents, and a Satellite runs work queued by any Agent granted to it, so a narrower reach would not hold.
A binding names only Agents the owner owns.
No person states entries: what an Agent's key may do follows the Agent's grant, so changing it is changing the grant.

## Lifetime

A key outlives its owner's sign-in: the api-server asks the identity provider whether the owner still may act, keeps a yes a minute, and refuses an unanswered directory as unavailable (503, retryable).

A key is checked when a request or connection opens, so every long-lived stream it opens — an HTTP subscription, the tRPC WebSocket, an agent relay — re-checks the key every few seconds and ends once it is revoked or expired.
That re-check is a poll, since a revoke can land on another replica; its interval bounds how long a revoked key keeps a stream.

Deleting an Agent drops it from the binding of every key and from every entry that names it, so a later same-named Agent is not covered.
A key that belongs to the deleted Agent is revoked with it.
