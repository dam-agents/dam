# 01 — Transcript file

**Part of:** Session loading — see [README](./README.md)

## Context

The storage half of the feature: every line the Session Transcript logs is also written to the session's transcript file, and the file can be read from its end and before a position without parsing what is not needed.
Nothing reads it for an open yet (slice 02); this slice makes the file exist, correct and bounded to read.
It also records the decision (ADR-138) and updates the glossary.

## Implementation plan

Apply `/typescript-engineering`.

1. **ADR** with the `/adr` skill: `docs/adrs/138-transcript-file.md` (take the next free number if 138 is gone), amending ADR-026: the Session Transcript gets a durable copy per session; the file is a validated cache, never the authority; rebuild through the existing path; why not per-harness readers (drift from adapters, compaction) and why not Redis (ADR-036's truth-path rule; history stays on the agent's disk).
   Run `mise run //docs:fix:adr-index`.
2. **Glossary** (`docs/ubiquitous-language.md`): rewrite **Session Transcript** (in-memory window + transcript file; drop "not saved to disk"), add **Transcript File**, keep "this term never means the harness's own history".
3. **Domain** `packages/agent-runtime/src/modules/acp/domain/transcript-merge.ts`: a pure merger.
   Input: logged lines in order.
   Output: lines to write, merging consecutive same-kind, same-`messageId` chunk lines (`agent_message_chunk`, `agent_thought_chunk`, `user_message_chunk`) into one, keeping the first line's `_meta.platform` (its `at` is the message's start); `flush()` emits what is buffered.
   Every other line passes through unchanged.
4. **Infrastructure** `packages/agent-runtime/src/modules/acp/infrastructure/transcript-file-store.ts`, behind a port `TranscriptFiles` the services use:
   - `open(sessionId)`: creates `<stateDir>/transcripts/<sessionId>.jsonl` with the header line (`v: 1`, a new `epoch`), or opens an existing valid one; returns `{ epoch }`.
   - `append(sessionId, line)` → the position the line will start at (merging through step 3; a buffered chunk's position is the position of its merged line).
   - `flush(sessionId, { sync })`: writes the merge buffer; `sync` does an `fsync` (turn end, close).
   - `readTail(sessionId, { maxLines, maxBytes })` and `readBefore(sessionId, position, { maxLines, maxBytes })`: read backwards from the end / from `position` in fixed-size chunks (64 kB), split on newlines, stop once the limit is reached; return `{ epoch, lines: { position, line }[], firstPosition, atStart }`.
     Report `bytesRead` on the result (used by the test and by slice 04).
   - `remove(sessionId)`, `invalidate(sessionId, cause)` (deletes, logs a warning).
   - A write error invalidates the file and never throws into the transcript.
   - A file whose header does not parse or whose `v` is unknown reads as absent.
5. **Wire it** in `session-transcript.ts`: every path that appends to the in-memory log (`append`, `appendEcho`, `appendReplay` → `appendToLog`) also appends to the store, and `forget` flushes.
   The in-memory behaviour does not change in this slice.
   Inject the store through `SessionTranscriptDeps` (optional, so existing unit tests keep constructing it without one) and construct it in `compose.ts` with `stateDir` from `server.ts`.
6. **Flush points** in `acp-runtime.ts`: `flush({ sync: true })` where the turn ends (`buildPlatformTurnEndedNotification` / `finishRun` paths) and where a session closes.
7. **Delete with the Session**: where `acp-runtime.ts` tears down a deleted session (the block that calls `transcript.forget` after `session/close`, around `forgetSession`), call `remove`.
   A `resetSession` does **not** remove it in this slice (slice 03 decides the cut).
8. **The one prescribed test** (exception: "open time does not grow with transcript size" has no other deterministic check): `packages/agent-runtime/src/modules/acp/infrastructure/__tests__/transcript-file-store.test.ts` — write a small file (1 MB) and a large one (100 MB of lines, a few with 1 MB base64 payloads), `readTail` 200 lines from each, assert `bytesRead` of both is within the same bound (lines read + one chunk), and that `readBefore` pages joined back to the start equal the whole file.

## Acceptance criteria

- [ ] A chat session on any harness has `~/.platform/transcripts/<sessionId>.jsonl`, the header first, then one line per logged line, with streamed chunks merged per message.
- [ ] The merged file, replayed through the UI's projection, gives the same messages as the live stream (same text, same tool calls).
- [ ] `readTail` and `readBefore` read a bounded number of bytes independent of the file size (the new test).
- [ ] Deleting a Session deletes its file; a write error deletes the file and logs a warning, and the live chat keeps working.
- [ ] ADR-138 is in the index; the glossary's Session Transcript no longer says it is not saved to disk.
- [ ] `mise run test` and `mise run check` pass, `check:format` and `check:lint` too.

## Smoke test

`mise run //packages/agent-runtime:test` (the new store test included) and `mise run check`.
Then on a local cluster with this branch: open a chat on a claude-code agent, send a prompt that streams a long reply and runs a tool; in the agent's terminal `head -c 300 ~/.platform/transcripts/*.jsonl` shows the header, and `wc -l` grows by a few lines per message, not one per token.
Delete the session from the sidebar: its file is gone.
