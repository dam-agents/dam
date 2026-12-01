# 05 — Client-side session cache

**Part of:** Session loading — see [README](./README.md)

## Context

Returning to a session the browser showed shortly before must draw it at once, with no spinner, and then catch up (#4484, folded into #6876).
Today `use-acp-session.ts` clears the messages and shows the loading state on every open (`setMessages([])`, `setLoad`), and the history tail sits in TanStack Query for 5 s only (`SESSION_HISTORY_STALE_MS` in `api/queries.ts`).
Decided: memory only (a page reload is not covered), the newest tail per session, byte-capped LRU, and the catch-up refetches the whole tail and swaps it in, so the shown data is always eventually what the runtime has.
A swap must not remount the thread: today `session-projection.ts` mints every message id with `crypto.randomUUID()`, so every projection gives every message a new key.

## Implementation plan

Apply `/react-ui-engineering`.

1. **Stable message ids** in `packages/ui/src/modules/acp/session-projection.ts`: derive each projected message's id from the frames that make it, never `crypto.randomUUID()`: the ACP `messageId` when the frame has one, else `_meta.platform.entry` (with `block` for a user text block), else the prompt id, else the tool call id; fall back to a deterministic id from the session and the message's index in the projection only where none exists.
   The same frames must give the same ids in every projection (live, tail read, `session/load`, a page prepended).
2. **The cache** `packages/ui/src/modules/sessions/lib/session-cache.ts`: a module-level LRU keyed by `agentId:sessionId`, holding the projected `Message[]` of the newest tail and the side state an open restores (queued prompts are not cached; the load returns them); bounded by an approximate byte size (sum of text and tool output lengths; 20 MB) and evicting the least recently opened.
   Written when a session's history is set from a load and on leaving a session; cleared on sign-out (where the UI clears its query cache on logout).
3. **Open from the cache** in `use-acp-session.ts`'s open path: when the cache holds the session, `setMessages(cached)` instead of `setMessages([])` and do not set the loading state that shows the spinner; then run the load as today and swap in its result (`setMessages(fresh)`).
   Thanks to step 1, unchanged messages keep their keys and update in place.
4. **Keep the cache fresh while viewing**: update the entry when the thread changes (debounced), so a return after live messages shows them.
5. **Invalidate** on a Session Reset notice, on Reload history (slice 03), on delete, and when a load is refused for a stale cursor.

## Acceptance criteria

- [ ] Switching to another session and back within the app shows the conversation at once, with no spinner, then any newer message appears.
- [ ] After the swap, messages that did not change are not remounted (React DevTools "highlight updates" shows only changed messages, or a message's expanded tool output stays expanded).
- [ ] A page reload still loads from the runtime (not cached, by decision).
- [ ] Signing out empties the cache.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

`mise run //packages/ui:test`, `mise run check`.
In the UI on a local cluster: open session A, expand a tool call, open session B, return to A: A draws instantly with no "Loading session…", and the tool call is still expanded after the refresh lands.
