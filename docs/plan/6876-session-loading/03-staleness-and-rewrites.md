# 03 — Staleness and rewrites

**Depends on:** 02-open-and-page-from-file
**Part of:** Session loading — see [README](./README.md)

## Context

**Scope decided with the operator:** this slice delivers the stale signals and Reload history.
A rewind keeps dropping the file and rebuilding it from the harness's history (in place since 02a), which is correct; cutting the file at the rewound message, so a compacted and then rewound session keeps what came before the compaction, goes to a follow-up issue (steps 4–6 below are deferred).
A terminal on the conversation is not a signal: a terminal session is a Session of its own with no Transcript File, and a chat Session continued by running the harness's CLI by hand is what Reload history is for.

The file must never show a conversation the harness no longer has, or miss one it has.
This slice marks a file stale from the events the runtime sees, rebuilds it once, and keeps it right through the runtime's own rewrites: a rewind cut in place cuts the file at the same message instead of resetting it, so the history above the cut (also from before a compaction) stays; a copy-rewind or a fork copies the file's prefix.
A person can also ask for a rebuild from the session menu.

## Implementation plan

Apply `/typescript-engineering` (runtime) and `/react-ui-engineering` (the menu item).

1. **Stale on boot after a mid-turn stop**: `interrupted-turn-recovery.ts` consumes the active-turns markers inherited at boot; for each, call `TranscriptFiles.invalidate(sessionId, "interrupted-turn")` before recovery resumes it.
2. **Stale when a terminal takes the conversation**: where agent-runtime starts a terminal session (`terminal-launch.ts`, `terminal-slots.ts`), invalidate the file of the conversation it runs: the terminal session's id, and the pinned harness id resolved through `terminalSessionPins` (`compose.ts`, `terminalSessionPinsOf`).
   Verify by reading those modules which ids a terminal resumes; record in the commit what is and is not covered.
3. **Rebuild on open**: an invalidated file is simply absent to slice 02's cold fill, which already rebuilds and writes a new file with a new epoch.
   Nothing more is needed beyond a test-free check that a live session's in-memory log, when invalidated, is also dropped (`transcript.forget`) so the next open rebuilds.
4. **Cut in place cuts the file** in `acp-runtime.ts` `resetSession` and the rewind path that calls the session-cut provider (`infrastructure/session-cut-provider.ts`): the runtime already knows the message the cut falls before (it looks it up through the history provider by id or text); find that message's first line in the file (by `_meta.platform.entry` / prompt id, or by the `user_message_chunk` text for a live message), truncate the file at that position, write a new header epoch (rewrite the header in place: same length, new epoch), and refill memory from the file's tail instead of `bootstrap.fill` from the provider.
   When the message cannot be found in the file, fall back to today's reset (drop the file; the provider refill writes a new one).
5. **Take-back** (rewind with no message): same as 4 at the last batch of user messages.
6. **Copy-rewind and fork**: the copy's file is the original's prefix up to the cut, copied to the copy's id with a new epoch, written before the copy's first frame; on a fork of the whole session, the whole file.
7. **Reload history**: an ACP extension method beside the existing platform ones (look at how `platform/` methods are declared in `packages/agent-runtime-api` and handled in `acp-runtime.ts`) that invalidates the file, drops the in-memory log, and answers when it is gone; the UI's session menu (where rename and delete live in `packages/ui/src/modules/sessions/components/`) gets **Reload history**, which calls it and then reloads the session as after a Session Reset.

## Acceptance criteria

- [ ] After the runtime is killed mid-turn (`kill -9` of agent-runtime), the next open of that session rebuilds once (provider or harness) and then serves from a new file.
- [ ] A conversation continued in a terminal shows the terminal's turns the next time it is opened in the chat.
- [ ] A rewind in a compacted Claude Code session keeps the messages above the cut, from before the compaction too; reloading the page shows the same.
- [ ] A copy-rewind's new session opens from its own file with the prefix.
- [ ] **Reload history** in the session menu rebuilds the session and the chat shows it again with no error.
- [ ] `mise run test` and `mise run check` pass.

## Smoke test

`mise run test`, `mise run check`.
On a local cluster: in a claude-code session of several turns, run `/compact`, then rewind the last message: earlier messages, from before the compaction, still show; `head -1` of its file shows a new epoch.
In a codex session, start a terminal on the same conversation, run one turn there, open the chat: the turn is there.
Use **Reload history** on any session: the chat reloads it.
