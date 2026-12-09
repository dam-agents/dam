---
id: 146
title: No SSH into agent machines from outside
status: accepted
supersedes: 062
subsystem: security-and-credentials
tags: [ssh, cli, sandbox, access]
summary: Remove dam ssh, the api-server's SSH relay and the agent's per-connection sshd; people reach an agent only through the api-server, and the one SSH path into a machine left is the Environment Link from the agent that launched it.
---

# ADR-146: No SSH into agent machines from outside

**Date:** 2026-12-09 **Status:** Accepted **Owner:** @jjeliga

## Context

`dam ssh` gave a person a real SSH session into an autonomous agent's machine: a login shell, file copy, port forwards and editor remote sessions, tunnelled over a WebSocket through the api-server.
A security review asked that an autonomous agent sandbox carry no SSH access, because it mixes a cloud coding environment into an autonomous agent runtime.

## Decision

People no longer reach an agent's machine over SSH: `dam ssh`, the api-server's SSH relay and the agent's per-connection `sshd` are removed, and agent images no longer ship an SSH server.
A person reaches an agent only through the api-server: its relays (chat, the owner's web terminal and `dam chat`, the browser stream, runtime calls) and its file proxies.

The one SSH path into a machine that stays is the Environment Link, and it is not a way in from outside:

- Only an agent's own machine opens it, and only into a child that agent launched: one of its Environments or one of its sub-agents.
- The VM runner joins the two machines over vsock on the same runner.
  It is never routed through the api-server, the pod network or any exposed port, so no person, CLI or external host can dial it.
- It is one-way: nothing in the child can connect back to its parent.
- The link is its own authorization: no key or credential is issued that could be copied out and used elsewhere.

So only the parent agent's own machine opens it.
Whoever can make that agent run a command (its owner's terminal, a prompt from a person with access to the agent, a Schedule) can reach the child through it, but the child is one that agent launched, and the link adds no way into the parent itself.

Restoring SSH from outside, in any form, needs a new ADR that supersedes this one.

## Alternatives Considered

- **Keep `dam ssh` for the owner only** — the review objects to SSH into the sandbox as such, and the owner was already its only user.
- **Remove the web terminal too** — the review's concern is SSH from a person's own machine; the terminal stays owner-only behind `terminal:manage`.
- **Remove the Environment Link as well** — it is the only way an agent reaches its Environments and sub-agents, and no outside party can dial it.

## Consequences

- **Easier:** the platform's security documentation can state that no SSH reaches an agent's machine from outside its runner; one relay, one runtime endpoint and one CLI command fewer carry an access check.
- **Harder:** editor remote sessions (VS Code, Zed), `scp` and port forwards into an agent are gone; tools that ran commands on an agent over `dam ssh`, such as the `dam` skill's diagnosis steps, now read files with `dam file get` and download transcripts to extract them locally.
- **Harder:** an owner who wants a cloud coding environment has none until one is offered as a separate machine.
- **Committed-to:** the Environment Link stays reachable only from the parent's machine over the runner's vsock; any change that lets the api-server, the pod network or a person's machine reach a machine's SSH server reverses this decision.
