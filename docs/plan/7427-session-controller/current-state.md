# Session management today: a map

What holds a Session's conversation and decides its state, as of `e4dde02fd`, from a read of the code.
The facts below carry their code references in the review notes of the sessions that produced them; this page keeps the shape.

## Who holds a conversation

| Copy                   | Lives in                                          | Written by                                                    | Dropped when                                                                               |
| ---------------------- | ------------------------------------------------- | ------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| Harness history        | the agent's home                                  | the harness                                                   | never; it is the authority                                                                 |
| Session Transcript     | runtime memory, one per harness lease             | whatever frame arrives first                                  | idle reap 3 s after the last viewer leaves, lease teardown, a move to another lease, reset |
| Replay Log             | the agent's home, one store shared by every lease | each lease's transcript, through a write queue and a merger   | failed write, rewind, Reload history, format change                                        |
| Prompt queue           | runtime memory, one per lease                     | the prompt scheduler                                          | turn start, a move, teardown, crash                                                        |
| Session cache          | browser tab memory                                | the chat, after 1 s of quiet                                  | tab reload, 20 MB cap                                                                      |
| Message list on screen | the browser                                       | six writers: cache, preview, load, pages, live updates, sends | every switch, reconnect and failed load                                                    |

## Runtime: one session's state is about twenty structures in three places

- **Per lease** (one runtime per harness, model and settings pair): the log, its pending source, channel cursors, the bootstrap fill, cold, rehydrating, orphaned, cutting and rewriting flags, applied settings, the reap timer, engaged channels, the scheduler's turns, queues, steers and settings, the harness's busy state, and per-turn bookkeeping.
- **Shared by every lease**: the Replay Log store and the session metadata store.
- **Lease router**: which lease a session belongs to, recomputed from metadata on every frame, and the sessions it moved.

The states these combine into have no name in the code.
Contradictory combinations are reachable:

- **Closed in the harness looks like unknown.** An idle close sends `session/close` and clears the cold flag, so the next prompt goes straight to the harness, which resumes on its own, and the transcript is never refilled.
- **A log can exist with no history.** The echo of a prompt, or a stray harness frame, creates the log; a rehydrate on a new lease caches metadata for a log that holds only new lines.
- **A late rehydrate answer** runs on a session that was already torn down.

## The life of a prompt

- A prompt is accepted, then may wait for about eight reasons: the lease gate, no model yet, a running turn, settings, a cold harness, the first-prompt registration, no harness process, a steer point.
- **The user's message enters the history only when its turn starts.** Until then it exists only in memory and in the load answer's `queue` field; a crash loses it, a restart does not recover it.
- **A move to another lease drops the queue**, and its prompts become undelivered; only a running turn blocks the move.

## History persistence

- Lines reach the file through each lease's transcript; any lease may append, and the last to open a file owns its close.
- **The merger holds back the message that is streaming**, and a cold read does not wait for it.
- A line's position in the file is known only after its write lands, so where the in-memory window meets the file is often unknown.
- **Only Claude Code can read its own history without starting the harness**; every other harness is rebuilt by running `session/load`.
- The in-sync check compares the file's last write with the transcript's, so it misses lines lost before the last write and appends repairs at the end.

## UI

- **The websocket is per shown session**, closed and opened on every switch; sends for a session no longer shown, deletes and queue edits use sockets of their own.
- **Six code paths write the message list**, three of them by replacing it wholesale: a failed load, a reconnect, a failed page.
- **The cache leaves out queued and unconfirmed messages**, and an open resets the queue to empty, so a prompt waiting for its turn vanishes on return until the load answers.
- **A held send is component state**: a switch, a reconnect or a failed load drops it back to the draft; a page reload keeps only the undelivered records in local storage.

## What this explains

| Seen                                      | Cause                                                                                                             |
| ----------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Hours missing from a long Session         | another lease closed the shared file                                                                              |
| Half an hour missing                      | a move to another lease closed the file the new lease wrote                                                       |
| Only "hey" after a held send              | a prompt after an idle close reached the harness with no refill; on main the file restarts with only the new turn |
| A prompt vanishes after a switch and back | queued prompts are not history, the cache leaves them out, and the open resets the queue                          |
