# Session loading

Last verified: 2026-12-17

Session loading is how `agent-runtime` gives a client the history of a Session it opens, returns to or scrolls back through.
It serves the history from memory or from the Session's **Replay Log**, so an open costs the same at any length and starts no harness.
A client that has shown the Session before catches up by **Address**: it gets only what follows the last line it holds.

## How it works

### The Replay Log

Every line the agent's Session Transcript logs also goes to the Session's Replay Log, a file in the agent's home.
The lines keep their order, and a message's streamed text is merged into one line when the message ends.
Writing happens beside the live path, so a viewer never waits for the disk.
One transcript per agent writes every file, whichever harness lease runs the Session, so a file has one writer.

Each line has an Address: the file's **Epoch** and the line's position in the file.
The position is known the moment the line is logged, so memory and file share one numbering.
A reply still streaming has no Address until it is one line.
A line the store cannot write drops the file and logs it, so a file never stops short in silence.

### Opening a Session

1. A Session the agent holds in memory is served from memory.
   The agent keeps a Session after its harness closes it as idle, under one memory budget for all Sessions, and drops the one unused longest first.
2. A Session not in memory fills from the newest part of its Replay Log.
   Where the image reads the harness's own history, its reader supplies only the messages newer than the file's last write, and the fill appends them.
3. Without a usable Replay Log, the image's **session-history provider** reads the whole history once, else the harness's own load does.
4. The answer names where the history came from, how long the read took, and the Address of the last whole line it sent.

Only a load brings a Session into memory.
A prompt for a Session not in memory waits while it loads, so the new turn always follows its history.
A Session filled without its harness stays closed in the harness until its next prompt, which opens it there quietly first.

### Catching up by Address

A client that holds a Session sends the Address of its last whole line with its load.
The runtime replies with exactly the lines after it, from memory or, when memory no longer reaches back, from the file.
A reply still streaming comes last, whole so far.
An Address of another Epoch, as after a rewind, gets the newest tail instead, and the answer says the Epoch changed.
So a return, a reconnect and a reload only add to what the chat shows.

### The cold-open check

The Session Controller writes a start and an end line for every turn.
A Replay Log whose last turn has no end was cut off while that turn ran, by a crash or a fault.
Its next cold open checks it.
Where the image reads the harness's history, what the file missed is appended; with no reader, the Session is rebuilt once from the harness under a new Epoch.
A log that ended between turns is served as it is.
Every repair and rebuild is logged.

### Paging back

A load asks for the newest tail and gets a cursor to the older part.
The cursor names a position in the Replay Log, and the page is read backwards from there, so a page costs the same however long the Session grew.
Paging reaches the Session's first message, and a cursor into the file still pages after a restart.
A cursor from before the file started over is refused, and the client loads the Session again.

### Images the log gave up

The log in memory is capped at 10 MiB, and over the cap it gives up image and audio bytes first.
The Replay Log got each line before that, its bytes included.
A replay from memory that reaches such an entry reads its line back from the file, at its position, once pending writes are on disk.
So a busy Session the runtime still holds shows the image after a reload, and no harness or provider runs for it.
An entry the file no longer holds, or a Session without a Replay Log, shows `[image not kept in history]`.
The file's write limit counts a large line only in part, so one pasted image never drops the file.

### When the Replay Log is dropped

The Replay Log is a cache the runtime validates, never the authority.
The runtime drops it when it is incomplete or wrong: a failed write, a disk that cannot keep up, or a rewind.
The next open then rebuilds the log, and a whole replay writes a new Replay Log under a new Epoch.
A whole read crosses compactions: it returns the conversation from its first message.
A Replay Log of an older format reads as absent, so its Session rebuilds it once.
A restart keeps the Replay Log: a clean stop writes what is still buffered, and reopening trims a half-written last line.

### In the UI

The chat keeps a copy of each Session it showed in this tab: the lines the runtime sent, with their Addresses, and the prompts that wait.
A return draws that copy at once, then catches up by the Address of its last whole line.
A copy whose last turn started and never ended, or a Session the list shows running, draws with the agent working, and the catch-up confirms or ends it.
Until the catch-up answers, grey dots at the end say the conversation may not be the newest.
They show only when the catch-up takes longer than most, so an unchanged conversation shows nothing.
A reply working at the end is grey too until the catch-up confirms it.
The copy never holds a reply still streaming as whole: that reply comes again with the catch-up, so nothing is drawn twice.
A Session the tab has not shown waits for its load.
A [Page Conversation](page-conversations.md), which the app follows outside the chat view, loads and catches up the same way, from the tab's copy when it holds one.
The view stays on the message being read while older pages arrive or content above it grows.
While the chat follows the newest message, it puts the view back at the bottom after every change of the messages.

## Guarantees

- An open starts no harness process when the Session has a Replay Log.
- A page reads a bounded part of the Replay Log, whatever its size.
- A catch-up sends exactly the lines after the client's Address, none twice and none missing.
- A return, a reconnect or a reload never shows fewer messages than before.
- A cold open never reads the harness's whole history to check its Replay Log.
- A Replay Log is never started over with part of a history.
- A Replay Log cut off mid-turn is repaired or rebuilt once on its next cold open; one that ended between turns is never rebuilt.
- A Session flagged unstored is never served from its Replay Log.
- An image the log gave up shows again on every load while the Replay Log holds it.

## Related

- [sessions](sessions.md): the Session Controller, prompt delivery and rewinds.
- [persistence](persistence.md): where the Replay Log lives in the agent's home.
- [observability](observability.md): the trace of a Session load.
