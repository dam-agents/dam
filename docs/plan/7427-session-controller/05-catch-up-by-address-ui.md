# 05 — Catch-up by address, UI

**Depends on:** 04-catch-up-by-address-runtime
**Part of:** Session Controller — see [README](./README.md)

## Context

The chat replaces what it shows on a reconnect and guesses a join on a return, so it can shrink.
This slice makes the chat remember the address of its last whole line and catch up by it, so what it shows only grows or updates.

## Implementation plan

Apply `/react-ui-engineering`.

1. `packages/ui/src/modules/sessions/lib/session-cache.ts`: keep the messages with the address of the last whole line and the epoch.

2. `hooks/use-acp-connection.ts` `runSessionLoad`: send `since` when the chat holds an address for the Session; on the answer, append and update by address; on `epochChanged`, replace.

3. `hooks/use-acp-session.ts`: a return draws the cache and catches up; the tRPC preview read (`fetchSessionHistory`) goes.
   A reconnect (`ensureInner`, `mergeLocalFailures`) catches up instead of replacing.

4. `lib/reconcile-ids.ts` `swapInFresh` goes, and with it the guessing join.

5. Pages back stay as today, from the oldest address the chat holds.

6. Decided while building it:
   - The browser's copy keeps the lines the runtime sent, with their addresses, not the projected messages: a reply streamed live never gets an address on the client, so a copy of messages could not say which ones are whole.
     A line with an address means every line before it is whole; what follows the last one comes again with the catch-up.
   - A return, a reconnect and a load project the copy's whole lines and the catch-up's together with one projection (`lib/project-lines.ts`), and an `epochChanged` or `gap` answer projects the tail alone.
   - The runtime sends a chat that asks (`ownEchoes` on its load) the echo of its own prompt, marked `ownEcho`, so the copy holds the person's own prompts too; the chat keeps that line without drawing the prompt twice.
     A chat that does not ask gets none, as before.
   - Local sends not yet confirmed stay below a catch-up until 06 makes them records.

## Acceptance criteria

- [ ] A return, a reconnect and a page reload never show fewer messages than before.
- [ ] The tRPC preview read and `swapInFresh` are gone.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

Rebuild `api-server` and `agents` on the cluster.
Run `~/work/smoke/open-swap-6876.mjs` and `held-send-7428.mjs`: no drop in the message count after a return.
Then the person's smoke test: switch between long Sessions while an agent works, and let a reconnect happen.
