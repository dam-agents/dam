# 06 — Sends as records

**Depends on:** 05-catch-up-by-address-ui
**Part of:** Session Controller — see [README](./README.md)

## Context

A held send is component state that a switch, a reconnect or a failed load drops, and undelivered prompts are kept in two separate stores and shown at the end of the chat.
This slice makes a send a record bound to its Session until the controller confirms it, shown in place.

## Implementation plan

Apply `/react-ui-engineering` for the UI and `/typescript-engineering` for the runtime part.

1. UI: a send record (prompt id, Session id, parts, state) in the store, persisted like drafts; `hooks/use-acp-prompt.ts` sends it at once in any connection state and keeps it until the queued-prompt line with its id arrives.

2. After a page reload, unconfirmed records are resent by prompt id; the controller ignores a prompt id it already logged (runtime: `acp-runtime.ts`, the `session/prompt` case).

3. The record shows at the bottom with its state, sending, queued or undelivered with Retry and Remove, until its started or steered line arrives; the message then shows at the place it entered.

4. Remove the held send (`components/chat-input.tsx` `heldSendFor`, `sendWaits`), the browser's undelivered records (`lib/undelivered-store.ts`, `appendUndelivered`, `heldStillUndelivered`, `handOverUndelivered`), and the Reload history menu item (`components/session-row.tsx`, `hooks/use-session-row-actions.ts`); the runtime's `platform/reloadHistory` stays.

5. Update the QA profile under `.quality-inspector/qi-profile-dam/` if a journey uses the removed parts.

6. Decided while building it:
   - The browser's undelivered store becomes the store of send records: every send is recorded at once under its prompt id, marked still sending, and the record goes when the runtime confirms the prompt (`platform/promptAccepted` or `platform/promptStarted`) on any connection, when its turn ends, or when a load shows it in the history or the queue.
   - After a reload, a record still sending is sent again with its prompt id; the runtime answers a prompt id it already holds as a duplicate, and the chat then drops the resend's bubbles.
     A record of a send that failed keeps its reason and shows at the bottom with Retry, as before; the hand-over of such records to the runtime goes.
   - The composer no longer holds a send while the session opens; it still keeps the draft while the channel is reconnecting, since a send held across a reconnect could go out after a Stop.
   - The runtime's own undelivered store and the `undelivered` load meta stay: an undelivered prompt already has its queue record since 03 and shows at the bottom, and removing that store touches the restart recovery and unstored Sessions, which this slice leaves alone.

## Acceptance criteria

- [ ] A send made while a Session opens goes out at once and shows as queued.
- [ ] A switch, a reconnect or a reload never drops a send, never shows it twice, and never sends it to another Session.
- [ ] An undelivered prompt stays at the bottom, marked, with Retry and Remove.
- [ ] The Reload history item is gone from the menu.
- [ ] `mise run //packages/ui:test`, `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

Rebuild on the cluster.
Send while the agent sleeps, reload the page, come back: the send shows once and is confirmed.
Then the person's smoke test.
