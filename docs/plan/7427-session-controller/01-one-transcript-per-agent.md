# 01 — One transcript per agent

**Part of:** Session Controller — see [README](./README.md)

## Context

Every lease builds its own Session Transcript over one shared Replay Log store, so a Session that moves lease has two logs and two writers, and one lease's teardown closes another's file.
This slice makes the transcript and the Replay Log one per agent runtime, written by one writer, and keeps it in memory under a budget instead of forgetting it 3 s after the last viewer leaves.

## Implementation plan

Apply `/typescript-engineering`.

1. `packages/agent-runtime/src/modules/acp/compose.ts`: create the Session Transcript once, beside `replayLogs` (around the store's creation), and pass it to every `createAcpRuntime` the lease router builds, instead of each runtime creating its own (`acp-runtime.ts`, where `createSessionTranscript` is called).
2. `packages/agent-runtime/src/modules/acp/services/acp-runtime/session-transcript.ts`: drop the per-transcript `owner` and the `persist: "none"` mode; one transcript writes every line it logs.
   Remove `forget` from the idle path: a transcript keeps a Session until eviction.
3. Add eviction by a memory budget across Sessions: `totalBytes` per log already exists; keep an LRU of Sessions by last use (load, page, prompt, frame) and evict whole Sessions past 128 MB.
   Make the budget a dep with that default.
4. `packages/agent-runtime/src/modules/acp/infrastructure/replay-log-store.ts`: assign a line's file position when `writeLines` queues it (the planned size), not in the write's callback, so every entry knows its position at once; drop the `owner` parameter of `start`, `resume` and `close`.
5. `acp-runtime.ts` `tearDownSession`: still close the harness session and clear per-turn bookkeeping, but no longer call `transcript.forget`; the lease's `teardownRuntime` no longer calls `transcript.clear`.
6. Keep `discard` for reset, Reload history and delete.
7. Decided while building it:
   - A Session is cold in a lease when the transcript holds it and that lease's harness has not opened it (kept after an idle close, or run by another lease); a load is served from memory and the next prompt opens it in the harness first.
   - Eviction also never drops a Session still loading.
   - A Session nobody used for a day leaves memory too, budget or not; a sweep every 10 minutes drops it.
   - An unattended Session (Slack, Telegram, artifact, cron, once) leaves memory when its harness closes it as idle, as today, unless a channel shows it, so the hundreds of them a day never push a person's chats out.
   - The `persist: "none"` mode stays until 02, which stops frames for a Session with no log.

## Acceptance criteria

- [ ] There is one Session Transcript per agent runtime; every lease runtime uses it.
- [ ] An idle close leaves the Session's transcript in memory; a later load is served from memory (`history.source: memory`).
- [ ] Past the budget, the least recently used Session is evicted, and its next load reads the file.
- [ ] Every log entry has its file position as soon as it is logged.
- [ ] The tests in `__tests__/session-transcript-replay-leases.test.ts` still pass, rewritten to one shared transcript where they built two.
- [ ] `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

`mise run //packages/agent-runtime:test`.
Then on the cluster: open a Session, switch away for 10 s, switch back; the load answer's `_meta.platform.history.source` is `memory`.
