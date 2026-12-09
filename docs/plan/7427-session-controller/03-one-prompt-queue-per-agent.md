# 03 — One prompt queue per agent

**Depends on:** 02-session-states
**Part of:** Session Controller — see [README](./README.md)

## Context

The prompt scheduler is per lease and in memory, so a move to another lease drops the queue and a crash loses it, and a prompt becomes history only when its turn starts.
This slice moves the scheduler under the controller and writes every prompt to the log on acceptance, with turn start and end lines.

## Implementation plan

Apply `/typescript-engineering`.

1. The controller owns the waiting queue: its order, edits, removals and "steer now" (`prompt-scheduler.ts` `update`, `remove`, `steerNow` and the waiting part of `submit`).
   A lease's prompt scheduler keeps only the running turn, its steering and its settings: it asks the controller for the next prompt when its harness is free, asks at a steer point whether a waiting prompt steers in, and reports started, steered and ended.

2. On acceptance, log a queue record with the prompt id and text, flushed to disk before the prompt is confirmed to the client.
   Edited, removed and undelivered are state lines for that prompt id; started and steered are written where the user's message enters the conversation, which stays today's echo in `onTurnStarted` / `appendUserPromptToLog`.
   The load answer's `queue` is the prompts whose last line leaves them waiting, read from the log.

3. Log a turn-started line when a turn starts, beside today's turn-ended line; autonomous turns (`autonomous-turns.ts`) log both too.

4. A move to another lease (`moveSession`) keeps the queue; queued prompts wait for the new harness to open the Session.
   A running turn still blocks the move.

5. After a restart, a Session's load rebuilds its queue from the log: queued prompts with no start and no removal run again.

6. Remove the runtime's undelivered store (`infrastructure/undelivered-prompt-store.ts`) and the `undelivered` load meta; an undelivered prompt is its log line marked undelivered.

7. Runtime tests for: accepted then switched away and loaded (the prompt is in the replay), moved with a queue, restart with a queue.

8. Decided while building it:
   - The waiting prompts live in the agent's one queue store (`services/prompt-queue-store.ts`), and each lease's scheduler sees only the Sessions routed to it, so the steering, batching and settings logic stays as it was.
   - A lease takes a waiting prompt over before it sends it: its own request id, mapped to the sender's connection on that lease.
     A move attaches each waiting prompt's sender to the new lease and resumes the queue there, which opens the Session in the new harness first.
   - A queue record passes the Replay Log merger without ending a streaming reply, so a prompt sent mid-reply never splits that reply in the file.
   - A queued prompt is confirmed to its sender once its record is written; a prompt that starts at once is confirmed at once, since its user message follows.
   - A turn's end line is written before the next turn starts, so turns never interleave in the log.
   - The runtime's undelivered store and the `undelivered` load meta stay until 06, which moves the chat to the queue records; an undelivered prompt also gets its record now.
   - A prompt with no prompt id gets no record.

## Acceptance criteria

- [ ] A load returns a queued prompt as part of the history, in the place it was sent.
- [ ] A move to another lease keeps every queued prompt, and they run on the new lease.
- [ ] After a restart, prompts that had not started run.
- [ ] The log has a start and an end line for every turn, autonomous ones included.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
On the cluster: send a prompt, switch away before its turn starts, come back: the prompt is there, queued.
