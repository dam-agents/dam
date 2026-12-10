---
id: 147
title: One Session Controller per agent owns every Session's data
status: accepted
subsystem: sessions
tags: [sessions, transcript, history, prompts, leases]
summary: agent-runtime has one Session Controller per agent, above its harness leases, as the only owner of each Session's state, transcript in memory, Replay Log and waiting prompts; a lease is a pipe to one harness process, and a client catches up by the address of the last line it holds, so what the chat shows only grows.
---

# ADR-147: One Session Controller per agent owns every Session's data

**Date:** 2026-12-10 **Status:** Accepted **Owner:** @kapetr

## Context

When an agent gained several harness processes, one per harness and set of process-level settings, each lease reused the single-harness runtime unchanged, with its own copy of every Session it served: a transcript, a prompt queue, a loader and about twenty unnamed flags.
No decision covered that.
On dev it lost history: one lease shutting down closed a Replay Log another lease still wrote (hours missing), a model change moved a Session to a lease that closed the file and dropped the queue (half an hour missing), and a prompt to a Session closed as idle restarted its file with only the new turn.
The chat joined a returning Session's fresh tail to its cache by guessing a matching message, and a queued prompt was not history, so the chat shrank and prompts vanished on a switch.

## Decision

agent-runtime has one **Session Controller** per agent, above its harness leases.
It is the only owner of each Session's data: its state, its transcript in memory, its Replay Log and its waiting prompts.
A harness lease is a pipe to one harness process: it runs turns, steers and applies settings, and holds no Session data.
A client keeps the **address** of the last whole line it holds and catches up by it, so what the chat shows only grows.

- **States.** A Session is Unknown, Loading, Ready, Rewriting or Deleted, and only a load brings it into memory: a prompt for a Session not in memory waits for its load, and a stray harness frame never creates a log.
  Each lease separately has a Session closed, opening or open in its harness, and opens it lazily on its next prompt, never for a view.
- **Memory.** One transcript per agent keeps a Session after its harness closes it as idle, under one memory budget for all Sessions, the one unused longest going first; a chat also leaves after a day unused, and an unattended Session when its harness closes it.
- **The log.** The Replay Log has one writer.
  Every line has an address, the file's epoch and the line's position, known when the line is logged; one numbering covers memory and file.
  A streaming reply is written as one line when it ends.
- **Prompts.** A prompt enters the log when the controller accepts it, as a record with its id; later records change only its state.
  Its message enters the conversation where its turn starts or its steer lands, and the chat shows it at the bottom until then, an undelivered one included.
  The queue survives a move to another lease and a restart; a running turn still blocks a move.
- **Catch-up.** A load names the address of the client's last whole line and gets exactly the lines after it; another epoch gets the newest tail and says so.
- **Sends.** The browser keeps each send as a record until the runtime confirms it, and resends it by its prompt id after a reload; the runtime answers an id it holds as a duplicate.
- **Cold open.** Every turn writes a start and an end line.
  A log whose last turn has no end was cut off: it is repaired from the harness's history where the image reads it, else rebuilt once from the harness; every repair is logged.

## Alternatives Considered

- **One prompt scheduler per agent** — the scheduler speaks one harness process's request ids, settings order and steer points, so moving it above the leases would route all of that through them.
- **Queues kept per lease, handed over on a move** — two copies of one queue can disagree, and the hand-over is a race of its own.
- **A prompt shown where it was queued** — it would sit in the conversation before the agent received it, and a steered prompt would show in the wrong place.
- **A clean-stop marker instead of turn lines** — a crash writes no marker, and a turn line per Session tells which turn was cut.
- **Open the harness when a Session is viewed** — every view of an idle Session would start a harness load.
- **One websocket per agent** — a larger change with failure modes of its own; the socket stays one per shown Session.
- **Keep the tail swap and fix the join** — any join by content guesses; an address does not.

## Consequences

- **Easier:** a Session's history and queue survive a lease teardown, a move and a restart: each failure reported on dev has a test that reproduces it and passes.
- **Easier:** a return, a reconnect and a reload send only what follows the client's last line, from memory in the common case: a return on the local cluster answered in 0.15–0.3 s.
- **Harder:** the first prompt after an idle close waits for the harness to reopen the Session: 5–11 s for a Claude Code Session on the local cluster, where before the open paid it.
- **Harder:** every Session deployed before this rebuilds its Replay Log once on its first open, since the earlier format reads as absent.
- **Harder:** a crash between handing a prompt to the harness and writing its start line can run it again after a restart; the line is queued in the same tick as the send.
- **Harder:** the memory budget is soft: Sessions a lease shows, holds open or has work for are never evicted, so many busy Sessions can pass it.
- **Committed-to:** nothing but the Session Controller holds a Session's transcript, queue or log; a feature that keeps such data in a lease or in the browser alone reopens this decision.
- **Committed-to:** every line a client keeps carries its address, and every path that rewrites a Session's history starts a new epoch.
