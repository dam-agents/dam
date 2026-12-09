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
