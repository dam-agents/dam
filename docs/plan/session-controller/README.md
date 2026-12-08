# Session Controller

A plan for #7427, grilled with the person on 2026-12-08.
The map of what exists today is in [current-state.md](current-state.md).

## The problem

A Session's conversation is held in five places, and a Session's state is spread over about twenty structures, copied per harness lease.
The states they combine into have no names, so every path that creates, fills, moves or drops a Session can meet one it does not expect.
That is where this week's holes, vanishing prompts and shrinking chats came from.

## Decisions

1. **One Session Controller per agent runtime, above the leases.**
   It is thin in logic and holds no harness protocol, but it is the only owner of each Session's data: its state, its transcript in memory, its Replay Log, its prompt queue and its watchers.
   A lease is a pipe to one harness process: it sends frames, passes frames back and reports whether the harness holds a Session.
   The per-lease copies came from #4490 reusing the single-harness runtime once per lease, not from a decision about them.
2. **A transcript stays in memory while nobody watches**, up to 128 MB per agent, the Session left longest evicted first.
   Closing an idle harness session is separate and stays.
3. **A prompt enters the transcript and the Replay Log when the controller accepts it**, marked queued.
   Later events change only its state: started, steered, edited, removed, undelivered.
   The queue is rebuilt from the log after a restart.
   An undelivered prompt stays where it was sent, so the separate undelivered stores and their append-at-the-end go.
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
   The queue survives it and waits for the new harness to load the Session; a running turn still blocks a move.
9. **Two state machines** (below) replace the twenty structures; only loading creates a log.
10. **Delivery**: five phases in #7428, each tested and pushed, one review when all are in; smoke tests after phases 3 and 4.

## States

| Session | Meaning |
|---|---|
| Unknown | not in memory; its file may exist |
| Loading | being filled from its file and repair, or from the harness |
| Ready | transcript in memory, every line addressed |
| Rewriting | a rewind, reset or fork is writing a new epoch |
| Deleted | retired; refuses everything |

| Harness, per Session | Meaning |
|---|---|
| Closed | the harness does not hold the Session |
| Opening | a load or resume is in flight, the first-prompt registration included |
| Open | turns can run |

Turns are separate: a queue and at most one running turn, both in the log.
Unstored, a Session the harness never stored, is a property: such a Session is never read from its file.

## Events

| Event | Unknown | Loading | Ready | Rewriting | Deleted |
|---|---|---|---|---|---|
| Load or catch-up | start loading; answer when Ready | answer when Ready | answer by address | answer with the new epoch when done | refuse |
| Page before an address | read the file | wait | memory, then file | wait | refuse |
| Prompt | start loading; log it when Ready | hold; log it when Ready | log as queued; open the harness if Closed | hold; log it when done | refuse |
| Harness frame | log a warning, drop | hold; apply after the fill | log in order | hold | drop |
| Harness load or resume answered | — | — | harness Open; run the queue | harness Open | — |
| Turn starts or ends | — | — | log the line | — | — |
| Last watcher leaves | — | — | nothing; idle closes the harness later | — | — |
| Harness idle | — | — | close the harness: Closed | — | — |
| Memory budget full | — | — | evict the longest unwatched: Unknown | — | — |
| Model or provider change | update metadata | update metadata | change the pipe; harness Closed; blocked while a turn runs | wait | refuse |
| Rewind, reset, fork | load first | wait | Rewriting | — | refuse |
| Delete | Deleted | Deleted after the fill | close the harness; Deleted | Deleted when done | — |
| Lease tears down | — | — | harness Closed for its Sessions; nothing else | harness Closed | — |
| Runtime boots | every Session Unknown; queues come back on load | | | | |

An empty cell is a state the event cannot meet; meeting it is logged as a fault.

## Phases

1. **Controller and states.** The transcript, the prompt scheduler and the Replay Log move above the leases; the lease becomes a pipe; the two state machines and the event table above, each row with a runtime test.
2. **Prompts on acceptance.** Queued prompt lines, turn start and end lines, the queue rebuilt after a restart; the undelivered stores go.
3. **Catch-up by address.** Addresses on every line, the catch-up request and answer, the UI appending by address; the guessing join and the preview read go. Smoke test.
4. **Sends as records.** The browser's send records, resend by prompt id, pending states in place; held sends, the separate undelivered handling and the Reload history menu item go. Smoke test.
5. **Cold-open check.** The turn rule, the cheap check, repair or one rebuild, logged.

From the current branch, the rebuild across compactions and the cheap repair read stay.
The format becomes version 3 for the new lines, one more one-time rebuild on dev.
The owner token, the in-memory-only log and the in-order matching go with phase 1.
`session-loading.md` and `sessions.md` are rewritten for the new model, and this folder is removed before merge.

## Tests

- A runtime test per row of the event table.
- Browser probes for this week's four bugs: the hole after a lease shutdown, the hole after a model change, the history lost after a held send, the prompt that vanishes after a switch.
- The full suite, and the person's smoke tests after phases 3 and 4.
