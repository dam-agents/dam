# 02 — Open and page from the file

**Depends on:** 01-transcript-file, and PR #6478 merged (rebase onto main first)
**Part of:** Session loading — see [README](./README.md)

## Context

Delivered in two commits: **02a** (cold opens and pages from the file, through #6478's windowed provider; done) and **02b** (paging into the file once the in-memory log evicted its oldest part, #6508; done).

The read half: a cold open fills the Session Transcript from the newest part of its file, with no provider and no harness, and "load older" pages from the file down to the first message, whatever memory evicted (#6508).
A session with no valid file takes today's path, and what that path fills is written to a new file, so the next open reads the file (lazy backfill; nothing runs in the background).
The harness is started only by the first prompt, which rehydrates it silently, for every harness as for Claude Code today.

## Implementation plan

Apply `/typescript-engineering`.

1. **Positions as sequence numbers** in `session-transcript.ts`: an entry that reached the file keeps its file position as `seq`; `nextSeq` follows the file.
   Lines not yet flushed (an open merge buffer) get a provisional seq above the last position and are renumbered on flush; channel cursors compare by seq, so keep them monotonic (map provisional → flushed in `setCursor` / `fanOut`).
   Replace `generation` with the file's `epoch` in `encodePageCursor` / `decodePageCursor`; a session without a file keeps a random generation as today.
2. **Window, not cap-and-forget**: memory still holds at most `logBytesCap`, but evicting an entry that is in the file sets the log's floor to its position instead of `truncated`; `truncated` stays only for entries that never reached the file (no file, or invalidated).
3. **`replayPage` falls through to the file**: a cursor below what memory holds is served by `TranscriptFiles.readBefore(position)`, the lines tagged to the load as replayed lines are today, and the answer's `older` cursor is the page's `firstPosition` until `atStart`.
4. **Cold fill from the file** in `session-bootstrap.ts`: before the provider or harness attempt (the cold path that today calls `provider.fetch` or `startHarnessLoad`), try `TranscriptFiles.readTail(sessionId, { maxLines: replayTailEvents, maxBytes: logBytesCap })`; when it answers, fill the log from those lines (`appendReplay` without re-writing them to the file), mark the session served like a provider fill (`harnessColdSessions`, so the first prompt rehydrates), and answer the load with the older cursor.
   Keep #6478's windowed provider path as the next option, then the harness.
5. **Fills that are not from the file are persisted**: a provider or harness fill (and #6478's whole-load paths: fork fill, reset) writes a fresh file (`open` with a new epoch) with what it filled.
   A windowed provider fill (#6478) writes only the window, so the file is marked **partial** in its header (`partial: true`); a partial file serves tails and pages down to its first line, then the page below asks the provider (`window({ before })`), as #6478 pages today.
6. **Rehydrate on the first prompt for every harness**: the path #6478 / today use for a provider-served session (`rehydratingSessions`, `rehydrateLoadIds`, replay dropped) is taken for a file-served session too: `session/resume` where the harness advertises it, else `session/load` with its replay dropped.
   Check the harnesses' `initializeCapabilities` in their `runtime-manifest.yaml` (resume: claude-code, codex, bob, hermes; load only: copilot, pi-agent).
7. **`sessions.history`** (the tRPC tail read the UI draws while the load engages, `modules/sessions/router.ts` in `agent-runtime-api`): a cold session answers from `readTail` as well.

## Acceptance criteria

- [ ] After a restart, opening a session that has a file shows its newest messages, and no harness process starts until a prompt is sent; on codex, copilot, hermes, pi-agent and bob as on claude-code.
- [ ] The first prompt after such an open is answered in the same conversation (the harness has the context), and nothing is shown twice.
- [ ] "Load older" reaches the first message of a session larger than 2 MB, warm and after a restart; the "older conversation not loaded" floor no longer appears for a session with a file.
- [ ] A session created before this branch opens as today the first time, then from the file.
- [ ] A cursor from before a rebuild is refused and the client reloads.
- [ ] `mise run test` and `mise run check` pass; existing `session-transcript` / `session-bootstrap` / `acp-runtime-history-*` tests pass unchanged or with assertions updated only where the cursor shape changed.

## Smoke test

`mise run //packages/agent-runtime:test`, `mise run check`.
On a local cluster with this branch, on a codex agent: hold three turns, Sleep the agent, wake it, open the session; in the agent's terminal `ps -ef | grep codex` shows no process for it; send a prompt that refers to an earlier turn: the answer uses it.
On a claude-code session grown past 2 MB: scroll up until the first message shows.
