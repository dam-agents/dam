# 07 — The message box while a session opens

**Depends on:** 05-client-session-cache
**Part of:** Session loading — see [README](./README.md)

## Context

Opening a session must give a usable message box at once, as slice 05 gives its history at once.
Today the composer is disabled with "Connecting to this agent — your message stays in the draft."
until the agent's channel is live (#6176), and shows "Loading the conversation — your message sends once it opens."
while the conversation loads, even when slice 05 already shows the cached history.
#6617 already holds a message typed during a load and sends it when the load ends (`chat-input.tsx`, `heldSendFor`).
Decided with the operator: the box is always editable, and Enter holds the send until the conversation is open **and** the channel is live.
A channel that dropped and is reconnecting keeps the box editable, but Enter leaves the text in the draft (a held send is not carried across a reconnect).
Stop and permission answers keep waiting for a live channel: a cancel cannot reach the agent, and an answer must go through the socket that asked.

## Implementation plan

Apply `/react-ui-engineering`.

1. **The channel is no composer block.** In `packages/ui/src/modules/sessions/lib/composer-block.ts`, drop the `reconnect` and `connecting` kinds and the `channel` input; the providers, the provider grant and the form lock stay blocks.
2. **A send waits for what it needs.** `chat-view.tsx` passes `ChatInputArea` → `ChatInput` the reason a send waits: `"opening"` while `loadingSession` or the channel has not opened yet, `"reconnecting"` while it dropped (`channelLost`), else none (from the existing `channelBlocked` / `channelLost`).
3. **`chat-input.tsx`**: the textarea is never read-only or disabled for a waiting send.
   Enter while `"opening"` sets `heldSendFor` (as today for the load); the effect sends once nothing waits, and keeps its guards (another draft key, a failed load, a block).
   Enter while `"reconnecting"` leaves the draft as it is and the notice line says the message stays in the draft.
   The notice line under the draft says what a held send waits for: "Sending as soon as this conversation opens…".
4. **Placeholder.** The loading placeholder ("Loading the conversation — …") shows only on an empty chat; with messages on screen, the ordinary one.
5. **Stop and permissions** keep `stopBlockedReason` and `channelLive` as they are.
6. Existing tests that assert the composer is disabled while connecting (`composer-block.test.ts`, `chat-reconnect.test.ts`) get their expected values changed to the new behaviour; declare each in the pull request's **Gates you changed**.

## Acceptance criteria

- [ ] Opening a session on a sleeping or waking agent, the message box takes typing at once; Enter shows "Sending as soon as this conversation opens…" and the message goes out once it is open and connected.
- [ ] With cached history on screen during the load, the placeholder is the ordinary one.
- [ ] While a dropped channel reconnects, typing works, Enter keeps the text in the draft, and the notice says so; nothing is sent twice after the reconnect.
- [ ] Stop and permission answers are still refused while the channel is not live.
- [ ] `mise run //packages/ui:test` and `mise run check` pass.

## Smoke test

`mise run //packages/ui:test`, `mise run check`.
In the UI on a local cluster: Sleep an agent, open one of its sessions, type a message and press Enter at once: the box is editable, the held line shows, and the message is sent once the agent is up.
