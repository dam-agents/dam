# 03 — One prompt queue per agent

**Depends on:** 02-session-states
**Part of:** Session Controller — see [README](./README.md)

## Context

The prompt scheduler is per lease and in memory, so a move to another lease drops the queue and a crash loses it, and a prompt becomes history only when its turn starts.
This slice moves the scheduler under the controller and writes every prompt to the log on acceptance, with turn start and end lines.

## Implementation plan

Apply `/typescript-engineering`.

1. `packages/agent-runtime/src/modules/acp/services/acp-runtime/prompt-scheduler.ts`: one per agent, owned by the controller; a lease runtime asks it for the next frame to send and reports answers, instead of owning it.
2. On acceptance, log the user's message as a queued-prompt line with its prompt id (today's echo in `onTurnStarted` / `appendUserPromptToLog` moves to acceptance).
   Steered, edited, removed and undelivered become state lines for that prompt id.
3. Log a turn-started line when a turn starts, beside today's turn-ended line; autonomous turns (`autonomous-turns.ts`) log both too.
4. A move to another lease (`moveSession`) keeps the queue; queued prompts wait for the new harness to open the Session.
   A running turn still blocks the move.
5. After a restart, a Session's load rebuilds its queue from the log: queued prompts with no start and no removal run again.
6. Remove the runtime's undelivered store (`infrastructure/undelivered-prompt-store.ts`) and the `undelivered` load meta; an undelivered prompt is its log line marked undelivered.
7. Runtime tests for: accepted then switched away and loaded (the prompt is in the replay), moved with a queue, restart with a queue.

## Acceptance criteria

- [ ] A load returns a queued prompt as part of the history, in the place it was sent.
- [ ] A move to another lease keeps every queued prompt, and they run on the new lease.
- [ ] After a restart, prompts that had not started run.
- [ ] The log has a start and an end line for every turn, autonomous ones included.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
On the cluster: send a prompt, switch away before its turn starts, come back: the prompt is there, queued.
