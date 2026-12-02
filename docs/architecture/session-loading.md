# Session loading

Last verified: 2026-12-02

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

### Opening a Session

1. A Session the runtime still holds in memory is served from memory.
2. A cold Session fills its log from the newest part of its Replay Log.
3. Without a usable Replay Log, the image's **session-history provider** fills the log, else the harness's own load.
4. The answer names where the history came from and how long the read took, and the relay's trace records it ([observability](observability.md)).

A Session filled without its harness stays cold for the harness.
The first prompt then rehydrates the harness silently, with `session/resume` or `session/load`, and drops its replay.
Prompts sent meanwhile wait and go out in order.

### Paging back

A load asks for the newest tail and gets a cursor to the older part.
A page before that cursor comes from memory while memory holds it, and then from the Replay Log.
Memory keeps whole messages, so the two meet at a line of the file.
Paging reaches the Session's first message.
A cursor from before the log was rebuilt is refused, and the client loads the Session again.

### When the Replay Log is dropped

The Replay Log is a cache the runtime validates, never the authority.
The runtime drops it when it is incomplete or wrong: a failed write, a disk that cannot keep up, a rewind, or a fill from a provider's window.
A person can also pick **Reload history** in the Session's menu, unless the Session is busy.
The next open then rebuilds the log, and a whole replay writes a new Replay Log.
A restart keeps the Replay Log: a clean stop writes what is still buffered, and reopening trims a half-written last line.

### In the UI

The chat reads the newest tail and draws it while the load engages the Session.
It keeps the tail of each Session it showed in memory, so a return draws the Session at once and then swaps in the fresh tail.
The swap keeps each message's identity, so nothing on screen is rebuilt.
The view stays on the message being read while older pages arrive or content above it grows.
The message box takes typing at once and holds a send until the Session is open and connected.
While the agent wakes, the chat says so; a load that fails offers Retry.

## Guarantees

- An open starts no harness process when the Session has a Replay Log.
- A page reads a bounded part of the Replay Log, whatever its size.
- A Replay Log never holds only part of a Session's history.
- A Session flagged unstored is never served from its Replay Log.

## Related

- [sessions](sessions.md): the Session Transcript, rewinds and prompt delivery.
- [persistence](persistence.md): where the Replay Log lives in the agent's home.
- [observability](observability.md): the trace of a Session load.
