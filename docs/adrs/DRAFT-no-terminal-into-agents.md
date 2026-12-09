---
title: No terminal into agent machines
status: proposed
subsystem: security-and-credentials
tags: [terminal, cli, sandbox, access]
summary: Remove the web terminal, its Shell and the runtime's PTY; `dam chat` becomes a chat client over the agent's chat relay, so people act on an agent only through prompts, the browser stream, runtime calls and file proxies.
---

# DRAFT: No terminal into agent machines

**Date:** 2026-12-09 **Status:** Proposed **Owner:** @jjeliga

## Context

ADR-146 removed SSH into agent machines and kept the owner's web terminal and `dam chat`.
Both ran a terminal device on the machine through the api-server's terminal relay: a harness's own TUI, or the agent user's login shell (Shell).
That is interactive command execution on an autonomous agent's machine, which the security review that led to ADR-146 asked to remove.
A terminal reaches no network past the gateway and forwards no credential, so it is not the hole SSH was; what it adds is direct, deterministic control of the machine by a person.
The team has not decided yet whether removing SSH is enough, so this record goes with its own pull request beside ADR-146's.

## Decision

The platform offers no terminal into an agent's machine: the web terminal, its Shell, the api-server's terminal relay and the runtime's PTY are removed.
`dam chat` stays, as a chat client in the person's own terminal that speaks the agent's chat relay as the web chat does: it starts nothing on the machine but the agent's harness, and it answers permission requests at its prompt.

A person then acts on an agent only by prompting it (the web chat, `dam chat`, `dam run`, channels), through the browser stream, through runtime calls and through the file proxies.
A Session an earlier terminal left behind lists as a chat, and loading it replays what its harness kept.

If accepted, this record supersedes ADR-146's statement that the owner's web terminal and `dam chat` stay.

## Alternatives Considered

- **Keep the terminal (ADR-146 alone)** — the terminal opens no path past the gateway and no credential, and the owner can make the agent run any command through a chat anyway.
- **Remove only the Shell** — a harness's TUI runs shell commands too (Claude Code's `!`), so the terminal would still give direct command execution.
- **Remove `dam chat` with the terminal** — it was the CLI's way to talk to an agent interactively, and the chat relay serves it without a terminal device.

## Consequences

- **Easier:** no endpoint in the runtime spawns a process for a person; the PTY's native dependency, its reaper, its liveness sweep and its relay with their own wake and supersede rules are gone.
- **Harder:** a person cannot drive a harness's own TUI, its slash commands and screens, or run a command on the machine directly; they ask the agent instead, and each such command is the agent's own tool call, kept in its transcript.
- **Harder:** `dam chat` shows text and one line per tool call, with no images, attachments or model switching yet, and a one-time move at runtime start turns old terminal Sessions into chats: one that sat under an id of the harness's own changes its id, keeping its earlier spend under the old one, and a shell or one with no conversation to load retires.
- **Committed-to:** any interactive way into the machine, a terminal included, needs a new ADR that supersedes this one.
