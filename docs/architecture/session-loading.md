# Session loading

Last verified: 2026-12-01

## Opening a Session

How agent-runtime serves the history of a Session to a client that opens it, and how the chat waits for it.
The log itself, the Session Transcript and its Transcript File, is in [sessions](sessions.md#session-inside-the-machine); the file's place in the agent's home is in [persistence](persistence.md).

A `session/load` that opts in replays **only the newest tail** of the log, bounding the open cost at any length; without the opt-in the whole log replays, per ACP.
The response reports any cut, with a cursor when an older range exists; a load presenting that cursor is paged the older range, and past the oldest entry memory holds the cursor pages the Transcript File, read from a position backwards a page at a time, back to the Session's first message.
A cut without a cursor remains only for a log with no file.
Cursors carry the log's generation: one minted before the log was rebuilt is refused and the client reloads.
Replay shares the connection with live fan-out, so replayed frames are tagged to their load for exact attribution.

Both verbs are runtime-mediated: a hot `session/resume` engages the channel and answers synthetically with no replay.
A cold request parks as a waiter.
A cold fill reads the Session's Transcript File first, its newest part or the whole of it, so no image reader and no harness runs to show history; a fill from the file keeps appending to it, and the first prompt rehydrates the harness silently, as for a provider below.
The file is a validated cache, never the authority: a fill from an image provider's window drops it (a file never holds only part of a history), a whole replay starts it over, a rewind drops it before its refill, and **Reload history** in a Session's menu drops it and the Session's log on request, refused while a turn runs; a Session flagged unstored is never served from it.
A restart keeps the file: a clean stop writes the message still streaming and syncs it, a hard kill leaves the lines already written, and a file reopened to append is cut back to its last whole line; at worst the end of the one message that was streaming is missing.
A failed write, or writes queued past 4 MB for a disk that cannot keep up, drop the file; scrolling past memory then shows the cut without a cursor until the next cold open or a Reload history rebuilds it.
Without a usable file the image's provider, then the harness, fill the log as below.
Every load answer names where its history came from and how long that read took, in `_meta.platform.history` (`memory`, `file`, `provider` or `harness`), which the relay's request span records ([observability](observability.md)).
An image may declare a **session-history provider**: it fills the log with no harness process, and the first prompt rehydrates the harness silently, replay dropped — with `session/resume` where the harness advertises that session capability, `session/load` otherwise.
A provider module runs in a worker thread that the runtime's entry point starts before the server loads, since its import takes most of a second on a machine.
A provider may also read **windows** of the history: the newest part, or the part before a cursor it answered with.
A cold load that opts into the tail then fills the log from the newest window alone, so opening a long Session costs the same however long its history grew, and its cut carries a cursor that pages the older part from the provider, window by window; a load without the opt-in first gets the part before the window, and a fill that keeps the conversation — a fork, a reset, the runtime's own — reads the history whole.
How Claude Code's provider reads a window from its transcript is in [its README](../../packages/agents/claude-code/README.md#session-history).
Resume is the better fit: the log already holds the history, so a harness that streams its replay only after answering the load would otherwise duplicate it.
Otherwise, or on provider failure, the runtime's own `session/load` fills the log, reaching no client.
Waiters are then served from the log; the UI also reads its newest tail as data, a window of the provider's when the log is cold, and renders it while the load engages the session.
On a waking Agent the UI asks for that tail at the click, as it asks for the session list: the agent's tRPC relay holds the ask until the Agent answers, and an ask it refuses is asked again once the Agent is operable.
While the open waits for an Agent that sleeps or is still starting, the chat says it is waking the Agent.
A hold that ends without the Agent replaces the wait with its cause and Retry, apart from a Session that would not load.
When the socket that carries the load goes away, as when an api-server replica shuts down, the UI asks the load again on a new socket instead of reporting that the Session would not load.
A load that fails while the session list shows the Session running, as when the chat opens a kit update Session during its first turn, is asked again for about ten seconds before the chat shows that the Session would not load.
A live message of the shown Session — its text, thinking or a tool call, not a run start or another platform update — takes that error away.
The UI then reads the Session's history again, without a spinner, on a fresh channel: the runtime keeps a replay cursor per channel, and the channel that carried the live message would replay only what it has not sent.
When that read fails too, the chat engages the Session without it and keeps the live messages it shows.
