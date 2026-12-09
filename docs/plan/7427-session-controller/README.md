# Session Controller

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/7427 · **PR:** https://github.com/dam-agents/dam/pull/7428

## Goal

A Session's conversation never loses lines, and the chat never shrinks or loses a prompt: opening, switching back, reconnecting, a model change, a restart and a crash all show the whole conversation, every prompt in the place it was sent.
Today a Session's state is spread over about twenty structures copied per harness lease, and every bug of the week came from a path meeting a combination it did not expect ([current-state.md](current-state.md)).

## Approach

One **Session Controller** per agent runtime sits above the harness leases and owns each Session's data; a lease becomes a pipe to one harness process.
The decisions below were grilled with the person on 2026-12-08 and are binding for every sub-issue.
Pages it changes: [sessions](../../architecture/sessions.md), [session-loading](../../architecture/session-loading.md), [persistence](../../architecture/persistence.md).

## Decisions

1. **One Session Controller per agent runtime, above the leases.**
   It is thin in logic and holds no harness protocol, but it is the only owner of each Session's data: its state, its transcript in memory, its Replay Log, its prompt queue and its watchers.
   A lease is a pipe to one harness process: it sends frames, passes frames back and reports whether the harness holds a Session.
   The per-lease copies came from #4490 reusing the single-harness runtime once per lease, not from a decision about them.
2. **A transcript stays in memory while nobody watches**, up to 128 MB per agent, the Session left longest evicted first.
   Closing an idle harness session is separate and stays.
3. **A prompt enters the transcript and the Replay Log when the controller accepts it**, as a queue record with its prompt id and text, written to disk before the controller confirms it.
   Later lines name the same prompt id and change only its state: edited, removed, undelivered, and started or steered, which is written where the user's message enters the conversation.
   The log stays append-only: a prompt's state is the sum of its lines, and nothing is moved or rewritten.
   The chat shows a prompt at the bottom until it really enters the conversation, then at the place it entered; an undelivered prompt stays at the bottom, marked, with Retry and Remove.
   The queue is rebuilt from the log after a restart, and the separate undelivered stores go.
   (Amended 2026-12-09: the prompt shows where it enters, not where it was queued.)
4. **A streaming reply is written as one merged line when it ends.**
   A warm Session is read from memory, and a line's file position is assigned when its write is queued, so where memory meets the file is always known.
5. **The chat catches up by address**: the Replay Log's epoch and a line's position, one numbering for memory and file.
   It sends the address of its last whole line and gets only what follows, plus the reply in progress and the current state (queue, turn).
   Only an epoch change sends a fresh tail; a rebuild of an unchanged history replacing the chat once is accepted.
   **What the chat shows only grows or updates; a load never makes it shorter.**
6. **A send is a record bound to its Session**, kept in the browser until the controller confirms it, resent by its prompt id after a reload, shown in place as sending, queued or failed.
   The controller accepts a prompt in any state, so the chat no longer holds sends while a Session opens.
   The websocket stays one per shown Session for now; one per agent is a later step.
7. **A cold open checks only a Session whose log ends in a turn with no end**, and runs the cheap check where the image reads the harness's history.
   The controller writes turn start and turn end lines, autonomous turns included.
   A cut-off Session is repaired by appending what is missing where a reader exists, else rebuilt once through the harness; every repair is logged.
8. **A move to another lease changes only the pipe.**
   The controller owns the queue, its order, edits, removals and "steer now"; a lease only runs turns: it asks the controller for the next prompt when its harness is free, asks at a steer point whether a waiting prompt steers in, and reports started, steered and ended.
   Nothing waits in a lease, so a move hands nothing over: the queue waits for the new harness to open the Session; a running turn still blocks a move.
   (Decided 2026-12-09.)
9. **Two state machines** (below) replace the twenty structures; only loading creates a log.
10. **Delivery**: five phases in #7428, each tested and pushed, one review when all are in; smoke tests after phases 3 and 4.

## States

| Session   | Meaning                                                    |
| --------- | ---------------------------------------------------------- |
| Unknown   | not in memory; its file may exist                          |
| Loading   | being filled from its file and repair, or from the harness |
| Ready     | transcript in memory, every line addressed                 |
| Rewriting | a rewind, reset or fork is writing a new epoch             |
| Deleted   | retired; refuses everything                                |

| Harness, per Session | Meaning                                                               |
| -------------------- | --------------------------------------------------------------------- |
| Closed               | the harness does not hold the Session                                 |
| Opening              | a load or resume is in flight, the first-prompt registration included |
| Open                 | turns can run                                                         |

Turns are separate: a queue and at most one running turn, both in the log.
Unstored, a Session the harness never stored, is a property: such a Session is never read from its file.

## Events

| Event                           | Unknown                                         | Loading                    | Ready                                                      | Rewriting                           | Deleted |
| ------------------------------- | ----------------------------------------------- | -------------------------- | ---------------------------------------------------------- | ----------------------------------- | ------- |
| Load or catch-up                | start loading; answer when Ready                | answer when Ready          | answer by address                                          | answer with the new epoch when done | refuse  |
| Page before an address          | read the file                                   | wait                       | memory, then file                                          | wait                                | refuse  |
| Prompt                          | start loading; log it when Ready                | hold; log it when Ready    | log as queued; open the harness if Closed                  | hold; log it when done              | refuse  |
| Harness frame                   | log a warning, drop                             | hold; apply after the fill | log in order                                               | hold                                | drop    |
| Harness load or resume answered | —                                               | —                          | harness Open; run the queue                                | harness Open                        | —       |
| Turn starts or ends             | —                                               | —                          | log the line                                               | —                                   | —       |
| Last watcher leaves             | —                                               | —                          | nothing; idle closes the harness later                     | —                                   | —       |
| Harness idle                    | —                                               | —                          | close the harness: Closed                                  | —                                   | —       |
| Memory budget full              | —                                               | —                          | evict the longest unwatched: Unknown                       | —                                   | —       |
| Model or provider change        | update metadata                                 | update metadata            | change the pipe; harness Closed; blocked while a turn runs | wait                                | refuse  |
| Rewind, reset, fork             | load first                                      | wait                       | Rewriting                                                  | —                                   | refuse  |
| Delete                          | Deleted                                         | Deleted after the fill     | close the harness; Deleted                                 | Deleted when done                   | —       |
| Lease tears down                | —                                               | —                          | harness Closed for its Sessions; nothing else              | harness Closed                      | —       |
| Runtime boots                   | every Session Unknown; queues come back on load |                            |                                                            |                                     |         |

An empty cell is a state the event cannot meet; meeting it is logged as a fault.

## Contract: catch-up by address

`session/load` takes one more field in its `_meta.platform`, beside `tail`, `replayBefore` and `loadToken`:

```ts
since?: { epoch: string; position: number } // the address of the last whole line the client holds
```

- With `since` and a matching epoch, the replay is every line after `position`, from memory or the file, then the reply in progress whole; the answer's `_meta.platform` carries the current state as today (queue, turn, attribution) plus `address: { epoch, position }`, the address of the last whole line sent.
- With `since` and another epoch, or without `since`, the replay is the newest tail as today, and the answer says `epochChanged: true` when `since` named another epoch.
- Every replayed and live `session/update` line carries its address in `_meta.platform.address`; a reply still streaming carries none.
- A prompt sent before the answer is held by the controller and logged after the history it follows; its queued line carries the prompt's id, which the client's send record matches.
- The fields are `_meta`, ACP's extension point: a client that sends no `since` gets today's replay.

The schemas live in `packages/api-server-api/src/modules/acp/types.ts`; the runtime parses them where it parses `tail` and `loadToken` (`acp-runtime.ts`, the `session/load` case).

## Sub-issues

| #   | Title                           | Scope                                                                                                       | Depends on |
| --- | ------------------------------- | ----------------------------------------------------------------------------------------------------------- | ---------- |
| 01  | One transcript per agent ✅     | Session Transcript and Replay Log one per agent, single writer, positions on enqueue, memory budget         | —          |
| 02  | Session states ✅               | the two state machines and the event table; only loading creates a log                                      | 01         |
| 03  | One prompt queue per agent ✅   | scheduler above the leases; prompts logged on acceptance; turn lines; queue rebuilt on restart              | 02         |
| 04  | Catch-up by address, runtime ✅ | addresses on lines, `since` on `session/load`, format stays 2                                               | 03         |
| 05  | Catch-up by address, UI         | cache keeps the address; return, reconnect and reload only append                                           | 04         |
| 06  | Sends as records                | send records bound to their session; held sends, browser undelivered records and the Reload history item go | 05         |
| 07  | Cold-open check                 | the turn rule, the cheap check, repair or one rebuild, logged                                               | 04         |
| 08  | Docs                            | architecture pages rewritten; the plan folder removed                                                       | all        |

```mermaid
graph LR
  01 --> 02 --> 03 --> 04
  04 --> 05 --> 06
  04 --> 07
  06 --> 08
  07 --> 08
```

## Conventions & glossary

- **Session Controller**: the one owner of a Session's state, transcript, Replay Log, queue and watchers in an agent runtime.
- **Lease**: a pipe to one harness process (harness, provider and process settings); it holds no conversation.
- **Address**: a line's Replay Log epoch and byte position; memory and file share it.
- **Epoch**: a Replay Log's identity; it changes only when the file starts over (rewind, reset, rebuild).
- **Send record**: a prompt the browser made, bound to its Session and kept until the controller confirms it.
- Apply `/typescript-engineering` for every runtime change and `/react-ui-engineering` for every UI change.
- The rebuild across compactions and the cheap repair read on this branch stay; the owner token, the in-memory-only log and the in-order line matching go in 01 and 02.
- Every change keeps `mise run check` and the runtime and UI suites green; 02 and 03 add runtime tests for the event table, because a state machine has no manual smoke path.

## Whole-feature smoke test

On the local cluster, with an agent that has a Claude Code and a pi Session:

1. Open a long Session, send a prompt, switch away before its turn starts, come back: the prompt is there, queued, then runs.
2. Work in the Claude Code Session while the pi lease idles out, restart the agent, open the Session: nothing is missing.
3. Change the Session's model while a prompt is queued: the prompt runs on the new model; nothing is missing.
4. Send while the agent sleeps, reload the page, come back: the send is there once, then confirmed.
5. Leave a long Session open while the agent works for minutes, let the websocket reconnect: the chat never shows fewer messages than before.

The browser probes in `~/work/smoke` (`held-send-7428.mjs`, `open-swap-6876.mjs`, `webkit-swap-6876.mjs`) replay 1, 4 and 5.

## Delivery

Each sub-issue is one atomic commit on `fix/replay-log-behind-harness`.
The whole feature lands as one PR, #7428, for #7427.
