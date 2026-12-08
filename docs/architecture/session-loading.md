# Session loading

Last verified: 2026-12-08

Session loading is how `agent-runtime` gives a client the history of a Session it opens or scrolls back through.
It serves the history from memory or from the Session's **Replay Log**, so an open costs the same at any length and starts no harness.
The chat in the UI waits for it in the background, and shows a Session it showed before at once.

## How it works

### The Replay Log

Every line the Session Transcript logs also goes to the Session's Replay Log, a file in the agent's home.
The lines keep their order, and a message's streamed text is merged into one line.
Writing happens beside the live path, so a viewer never waits for the disk.
Each line has a position in the file, and a page is read backwards from a position.
So a page costs the same however long the Session grew.

An agent can run several harnesses, each in a lease of its own, and all of them share one store of Replay Logs.
A file belongs to the lease that opened it, so a lease that shuts down or lets a Session go closes only its own files.
A line the store cannot write drops the file and logs it, so a file never stops short in silence.

### Opening a Session

1. A Session the runtime still holds in memory is served from memory.
2. A cold Session fills its log from the newest part of its Replay Log.
   If the harness's own history is newer than the file's last write, its reader supplies only the newer messages, and the fill appends them to the file.
   A file in sync costs one file check.
3. Without a usable Replay Log, the image's **session-history provider** reads the whole history once, else the harness's own load does.
4. The answer names where the history came from and how long the read took, and the relay's trace records it ([observability](observability.md)).

A Session filled without its harness stays cold for the harness.
The first prompt then rehydrates the harness silently, with `session/resume` or `session/load`, and drops its replay.
Prompts sent meanwhile wait and go out in order.

### Paging back

A load asks for the newest tail and gets a cursor to the older part.
When the Replay Log holds the line the cursor names, the cursor names its position in the file, and the page is read from there.
Only a Session without a usable Replay Log pages from memory.
Paging reaches the Session's first message.
A cursor into the file still pages after a restart, or after the runtime forgot an idle Session and filled it again.
A cursor from before the file started over is refused, and the client loads the Session again.

### When the Replay Log is dropped

The Replay Log is a cache the runtime validates, never the authority.
The runtime drops it when it is incomplete or wrong: a failed write, a disk that cannot keep up, or a rewind.
A person can also pick **Reload history** in the Session's menu, unless the Session is busy.
The next open then rebuilds the log, and a whole replay writes a new Replay Log.
A whole read crosses compactions: it returns the conversation from its first message, not only what follows the last compaction.
A Replay Log of an older format reads as absent, so its Session rebuilds it once.
A restart keeps the Replay Log: a clean stop writes what is still buffered, and reopening trims a half-written last line.

### In the UI

Without a cached copy, the chat reads the newest tail and draws it while the load engages the Session.
It keeps each Session it showed in memory, so a return draws the Session at once and then swaps in the fresh tail.
The swap joins the two at a message both start with the same prompt, reply or tool call id, and keeps the cached history before it.
Without such a message, the fresh tail replaces the whole conversation, since a position in history is never guessed from text.
The swap keeps each message's identity, so nothing on screen is rebuilt.
The view stays on the message being read while older pages arrive or content above it grows.
While the chat follows the newest message, it puts the view back at the bottom after every change of the messages.
The message box takes typing at once and holds a send until the Session is open and connected.
While the agent wakes, the chat says so; a load that fails offers Retry.

## Guarantees

- An open starts no harness process when the Session has a Replay Log.
- A page reads a bounded part of the Replay Log, whatever its size.
- A cold open never reads the harness's whole history to check its Replay Log.
- A Replay Log is never started over with part of a history.
- A Replay Log that falls behind is filled in on its next cold open, where the image can read the harness's history.
- A Session flagged unstored is never served from its Replay Log.
- Swapping in a fresh tail never drops or repeats a message.

## Related

- [sessions](sessions.md): the Session Transcript, rewinds and prompt delivery.
- [persistence](persistence.md): where the Replay Log lives in the agent's home.
- [observability](observability.md): the trace of a Session load.
