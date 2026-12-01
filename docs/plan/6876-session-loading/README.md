# Session loading: open any session fast and whole

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6876

## Goal

Opening a session in the web UI is fast at any length, on every harness, and never starts a process only to show history.
Every session pages back to its first message, also after the runtime's in-memory log evicted its oldest part and after the harness compacted the conversation.
Returning to a session the browser showed shortly before draws it at once, with no spinner, and scrolling never moves the view by itself.

## Approach

**The runtime keeps its own copy of each Session Transcript on disk.**
Today the Session Transcript (`session-transcript.ts`, [ADR-026](../../adrs/026-session-log-replay.md)) lives only in memory, capped at 2 MB.
A cold open fills it from the harness: through the image's session-history provider (Claude Code only), else through the harness's own `session/load`, which starts the harness ([sessions](../../architecture/sessions.md#session-inside-the-machine)).
Both read the harness's whole store, and both see only what the harness keeps as "the conversation": after a compaction, Claude Code's `getSessionMessages` returns only the part after it (a 64.6 MB transcript with 2,226 messages gave 233 frames).

This feature writes every line the Session Transcript logs, as it logs it, to a **transcript file**, one JSONL file per Session under the runtime's `.platform/` directory.
A cold open and every "load older" read that file from its end.
The file is harness-agnostic: it holds the ACP frames the chat showed live, so no harness needs a reader of its own and nothing drifts from an adapter's replay.

The file is a **validated cache, never the authority**.
When the runtime cannot trust it, it drops it and rebuilds it once through today's path (provider, else harness `session/load`), so the worst case is today's behaviour.
Live streaming does not change: harness → runtime → in-memory log → browser, chunk by chunk.

What stays as it is: the Claude Code session-history provider (it finds the message a rewind cuts at, and it is Claude Code's rebuild source, faster than `session/load`), the session-cut provider, and the harness `session/load` fallback for images with neither.

**Base:** PR #6478 (Fixes #6434) reads Claude Code's transcript from its end, adds the provider `window()`, relay spans and ADR-137.
It touches the same runtime files (`session-bootstrap.ts`, `session-transcript.ts`, `history-provider.ts`).
Slices 02–04 start only after it merged; rebase the branch onto main first.

### The transcript file

- Path: `<home>/.platform/transcripts/<sessionId>.jsonl`, beside the other runtime documents (`server.ts` wires `stateDir: join(homeDir, ".platform")`).
- Line 1, the header: `{"v":1,"epoch":"<uuid>","sessionId":"…"}`.
  `v` is the format version; an unknown `v` is treated as no file.
  `epoch` changes whenever the file is rebuilt or cut.
- Every other line is one Session Transcript line, exactly as the transcript logs it (the JSON-RPC line, `_meta.platform` included), with one transformation: consecutive `agent_message_chunk` / `agent_thought_chunk` / `user_message_chunk` lines of the same message (same `messageId`, same kind, nothing between them) are buffered and written as **one** line whose text is the concatenation, once the message ends (another kind of line arrives, the turn ends, or the session is closed).
  ACP allows a chunk of any size, so the merged line is still a valid frame and the chat renders it the same.
- Inline image and audio bytes stay in the file; only the in-memory copy gives way to a placeholder under pressure, as today.
- **Position** = the byte offset of a line's start in the file.
  It is the transcript's sequence number for every line that reached the file, so a cursor survives a restart and an eviction.
- Written by appending to an open descriptor; `fsync` at turn end and on close.
  A failed write marks the file invalid (it is deleted and the session served from memory as today).
- Deleted with its Session (delete, rewind by copy deleting the original) and with the Agent (it lives in the home).
  No byte cap.

### What is stale

The runtime marks a file stale only from what it sees itself (no harness store positions):

- **Restart mid-turn:** an active-turns marker (`active-turn-store.ts`) inherited at boot names the session.
- **A terminal on the conversation:** the runtime starts a terminal session for a conversation that has a file (by its id, or through `terminalSessionPins`).
- **A failed write** (above).
- **Reload history:** a person asks for it from the session menu.

A stale file is dropped and rebuilt once through the provider or the harness; the rebuilt log is written to a new file with a new epoch.

### Cursors and epochs over the wire

Page cursors keep their opaque shape (`encodePageCursor` in `session-transcript.ts`) but carry `epoch:position` instead of the in-memory `generation:seq`.
A cursor of another epoch is refused, as a stale cursor is today, and the client reloads.
`_meta.platform` of a `session/load` answer adds `history: { source: "memory" | "file" | "provider" | "harness", readMs }` so the relay span from #6478 can record which path an open took.

## Sub-issues

| #   | Title                                    | Scope                                                                                                                         | Depends on          |
| --- | ---------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| 01  | Transcript file ✅                       | Store, header, merged writes, tail and before-cursor reads, delete with Session; ADR-138; glossary                            | —                   |
| 02  | Open and page from the file              | Cold fill and `replayPage` from the file; positions as seq; lazy backfill; silent first-prompt rehydrate for every harness    | 01 (+ #6478 merged) |
| 03  | Staleness and rewrites                   | Stale signals, drop and rebuild, rewind cuts the file, copy-rewind and fork copy the prefix, Reload history                   | 02                  |
| 04  | Open-path report and docs                | `_meta.platform.history` on loads, recorded on the relay span; loading path in `sessions.md`, `persistence.md`                | 02, 03              |
| 05  | Client-side session cache ✅             | In-memory tail cache per session, byte-capped LRU; open draws it at once, then refetches and swaps with stable message ids    | —                   |
| 06  | Scroll anchoring                         | Reproduce the jump, then a message anchor in `use-chat-scroll.ts`                                                             | 05                  |
| 07  | The message box while a session opens ✅ | Always editable; Enter holds the send until the conversation is open and the channel is live; Stop and permissions stay gated | 05                  |
| 08  | The chat's connection indicator ✅       | Spinner after the agent menu while a Session opens; a floating pill with Retry for a real drop; no header badge               | 07                  |

```mermaid
graph LR
  01 --> 02 --> 03 --> 04
  02 --> 04
  05 --> 06
  05 --> 07
  07 --> 08
```

05 and 06 change only the UI and keep today's load contract, so they can be implemented before or in parallel with 01–04; their smoke tests read best after 02.

## Conventions & glossary

- **Session Transcript**: the runtime's per-session log of logged lines (glossary, `docs/ubiquitous-language.md`).
  With this feature it has an in-memory window and a **transcript file**; slice 01 updates the glossary entry, which today says "not saved to disk".
- **Transcript file**: the on-disk copy above.
  Not the harness's own history (Claude Code's `.jsonl` under `~/.claude/projects/`), which this plan never writes except through the session-cut provider.
- **Epoch**: the file's identity; a rebuild or a cut gives a new one.
- **Position**: a line's byte offset in its file.
- **Stale**: the runtime no longer trusts a file; it is dropped and rebuilt.
- **Rebuild**: filling the log again from the provider or harness and writing a new file.
- Apply `/typescript-engineering` to agent-runtime and api-server work (the store is infrastructure behind a port the services use; domain stays I/O-free) and `/react-ui-engineering` to `packages/ui`.
- Verification is the existing suite (`mise run test`, `mise run check`, and `check:format` / `check:lint` explicitly) plus each slice's manual smoke test.
  The one prescribed new test is slice 01's bytes-read test: "open time does not grow with transcript size" has no other deterministic check.

## Whole-feature smoke test

On a local cluster (`mise run cluster:install`) with this branch, and an agent on each of claude-code, codex and pi-agent:

1. In each, hold a conversation of a few turns with a tool call and an image, then grow one past 2 MB (paste large outputs).
2. `ls -la ~/.platform/transcripts/` in the agent's terminal: one file per session, the first line a header.
3. Sleep the agent, wake it, open each session: the newest messages show; no harness process runs (`ps -ef | grep -E 'claude|codex|pi'` shows none for that session) until a prompt is sent.
4. Scroll up to the first message of the >2 MB session; every page loads, and the view stays on the message read.
5. In the Claude Code session, run `/compact`, sleep and wake, open it: messages from before the compaction are still there.
6. Rewind a message: the chat keeps everything above it; reload the page: the same.
7. Open another session and come back within the app: the chat draws at once, with no spinner.
8. In the relay traces (#6478's spans), the opens of step 3 carry `history.source=file`; the first open of a session created before this branch carries `provider` or `harness`, the next one `file`.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6876.
