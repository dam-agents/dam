---
id: 140
title: The Session Transcript keeps a durable copy on the agent's disk
status: accepted
subsystem: persistence
tags: [sessions, transcript, history, latency]
summary: agent-runtime writes every line its Session Transcript logs to one file per session in the agent's home and serves opens and older pages from it, read from its end, on every harness; the file is a validated cache that is dropped and rebuilt through the harness's history when the runtime cannot trust it, never the authority.
---

# ADR-140: The Session Transcript keeps a durable copy on the agent's disk

**Date:** 2026-12-01 **Status:** Accepted **Owner:** @kapetr

## Context

[ADR-026](026-session-log-replay.md) keeps each session's log in memory, capped at 2 MB, and fills it from the harness on a cold open.
Only the Claude Code image has a history provider; every other harness is started just to replay its history, and every fill reads the harness's whole store.
Once memory evicts the oldest part of a long session, that part cannot be paged back to.
A harness's store also holds only what the harness keeps as the conversation: on a Claude Code transcript of 64.6 MB with one compaction, the store's own read gave 233 frames of 2,226 messages.

## Decision

agent-runtime writes every line its Session Transcript logs to a replay log, one per session in the agent's home, and serves cold opens and older pages from that file, read from its end.
The file is a **validated cache, never the authority**: when the runtime cannot trust it, it drops it and rebuilds it once from the harness's history, as a cold open works today.

- The file holds the frames the chat showed live, in the order logged, with each message's streamed text merged into one line; inline image and audio bytes are kept.
- A line's position is its byte offset in the file, so a cursor survives a restart and an eviction from memory.
- A page costs a bounded read from the end or from a position, never a parse of the whole file.
- A file starts over, under a new epoch, whenever the log is rebuilt.
- The runtime drops a file only when it knows the file is wrong or incomplete: a failed write or a disk that cannot keep up, a rewind or a person asking to reload.
  A restart mid-turn keeps the file: a clean stop flushes it, and a hard kill loses at most the end of the one message that was streaming.
- The file goes with its Session and with the Agent; it has no byte cap.
- The harness's own store is unchanged and stays the source for a rebuild, for the model's context and for a rewind's cut.
- A Session with no replay log reads the harness's whole history once, through the image's provider or the harness, and that replay writes its log; no windowed read of the harness's store is kept beside it.

## Alternatives Considered

- **A history reader per harness** — each would map the harness's format to ACP again, apart from the adapter's own replay, and drift on every harness upgrade; no harness store keeps what a compaction dropped.
- **Redis** — [ADR-036](036-redis-platform-primitive.md) keeps Redis off the truth path, and the history would leave the agent's disk for a shared cluster store.
- **A byte cap per file or per agent** — it would cut exactly the longest sessions, the ones this decision is for.
- **Keep reading only the harness's store, from its end** — bounds Claude Code's open (#6478) but still starts every other harness and still loses what came before a compaction.

## Consequences

- **Easier:** a cold open starts no harness on any image; a page reads a bounded number of bytes, which a test checks on a 100 MB file.
- **Easier:** a session pages back to its first message after an eviction and after a compaction, since the file holds what the chat showed.
- **Harder:** the first open of a Session with no replay log, one from before this decision or after a drop, reads its whole history once: about 3 s for a 146 MB Claude Code transcript on a loaded machine, against about 0.25 s for a windowed read.
- **Harder:** the agent's disk holds about 0.5–0.7× of each harness's history again, measured on six Claude Code transcripts of 3–65 MB.
- **Harder:** the first prompt after a cold open now waits for the harness to start, where before the open did.
- **Harder:** a conversation the harness changes where the runtime cannot see it, such as a harness command line run by hand on a chat's session, shows stale until someone reloads it.
- **Committed-to:** every path that rewrites a session's history (a rewind, a take-back, a fork, a reset) keeps the file in step or drops it.
