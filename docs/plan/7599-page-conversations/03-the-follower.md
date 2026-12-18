# 03 — The follower

**Depends on:** 01-feature-and-session-kind
**Part of:** Page conversations — see [README](./README.md)

## Context

The app's chat follows one Session at a time: `useAcpSession` is mounted once, in the chat view, and its state is one global store slot.
A page's conversation must be followed while another chat is open beside the page, so it needs a follower of its own.
This slice builds it from the chat's reusable parts, and adds the one function that decides what a page may read.
Nothing is wired to a page yet; sub-issue 04 does that.

## Implementation plan

Apply the `/react-ui-engineering` skill.

1. **The follower.**
   Add `packages/ui/src/modules/sessions/lib/session-follower.ts`: `followSession(agentId, sessionId, onChange)` returns `{ snapshot(), send(text), stop(), loadOlder(before), close() }`.
   It owns no React state and reads nothing from the global sessions store.
   Build it from these seams, and do not copy their logic:
   - `openInitializedConnection` in `packages/ui/src/modules/acp/acp.ts` for the socket, not passive, so the runtime counts the owner as watching and asks this channel for permissions;
   - `session/load` with the same `_meta.platform` the chat sends (`tail`, `loadToken`, `ownEchoes`, `since`), as `runSessionLoad` and `loadSessionHistory` in `packages/ui/src/modules/sessions/hooks/use-acp-connection.ts` do, with the address from `sessionCache` in `packages/ui/src/modules/sessions/lib/session-cache.ts`;
   - `applyUpdate` in `packages/ui/src/modules/acp/session-projection.ts` and `projectLines` in `packages/ui/src/modules/sessions/lib/project-lines.ts` to turn frames into `Message` values;
   - `platform_turn_started`, `platform_turn_ended`, `platform_queue_changed` and the prompt fate notifications for the turn state and the queue, as `useAcpUpdateHandler` reads them;
   - `session/prompt` with a `promptId` and `surface: "ui"`, tracked with `createPromptDelivery` in `packages/ui/src/modules/sessions/lib/prompt-delivery.ts`, as `sendPrompt` in `use-acp-prompt.ts` does;
   - `session/cancel` for `stop`, as `stopAgent` does, without the chat's step that moves queued prompts back into a draft;
   - `replayBefore` for `loadOlder`.
   Where a seam is tied to the global store, move the pure part out so both the chat and the follower call it; do not fork it.
   Reconnect with the chat's backoff, and after a reconnect load again from the last address.
   `send` goes out as the person signed in on the socket, and the relay stamps that person as the Sender.
   Only the owner's prompts reach a Page Conversation: the runtime refuses a prompt, a steer or a queue edit from anyone else (sub-issue 04).
   So the follower does not hide such a refusal or send the prompt again: it reports the send as failed, as the chat does for a refused prompt.
2. **Permissions.**
   `awaitPermission` in `acp.ts` puts every request into the global `pendingPermissions` store, keyed by Session.
   The follower's connection uses it unchanged, so a request of the followed Session is in that store, the chat's own prompt component ignores it by Session id, and the follower reports `waitingApproval` from it.
   The follower never answers a request.
   When the owner opens the Session in the chat view, that channel is asked again by the runtime, and the answer there ends the wait for both.
3. **One connection per page.**
   A page may open several conversations of one agent.
   Share one connection per page frame among its followers, and close it with the last one.
   Allow at most 8 open followers per page, the number `ARTIFACT_REQUEST_MAX_IN_FLIGHT` already uses for requests; the ninth `open` is refused with `too-many-open`.
4. **Page events.**
   Add `packages/ui/src/modules/artifacts/lib/page-events.ts`: `pageEvents(snapshot)` is pure and returns the `messages`, `steps`, `queue` and `state` of the README's contract, and `diffPageEvents(previous, next)` returns the events to push.
   It keeps:
   - a user message's text, with every tagged block of `plumbing-tags.ts` removed;
   - an agent message's text parts, joined in order;
   - of a tool part only `toolCallId` as the id, `title`, `toolKind` and the status.
   It drops thought parts, a tool's `content` and `description`, verdict parts, errors' internal detail and every field it does not name.
   Write it as an allow-list: a new part kind or a new field is dropped until someone adds it here.
   `state` is `waiting-approval` while a permission waits, else `working` while a turn runs, else `failed` or `stopped` from the last message, else `idle`.
5. **Tests.**
   This is the one place the plan asks for new tests.
   Unit-test `pageEvents` with the `Message` shapes the chat's own tests use: a thought is never in the output; a tool part gives title, kind and status and nothing else; a `how-to-respond` block and the new Page Conversation block are removed from a user message; an unknown part kind is dropped; each state is reached.
   Unit-test `diffPageEvents` for a growing agent message, which must give one `message` event per change with the same id.

## Acceptance criteria

- [ ] With a chat open on one Session of an agent, a follower on another Session of the same agent receives that Session's reply live, and the chat view shows nothing of it.
- [ ] `send` gives the prompt the same delivery guarantees as the chat: an id, a Send Record, and no second run after a reconnect.
- [ ] A message sent while a turn runs shows in the queue and then runs or is steered.
- [ ] `stop` cancels the running turn and leaves queued messages in the queue.
- [ ] `loadOlder` returns the page of history before the cursor, and `older` is null at the start of the conversation.
- [ ] A permission request of the followed Session sets `waitingApproval`, does not show in the open chat of another Session, and clears when it is answered in the Session's own chat view.
- [ ] After the socket drops and comes back, the follower catches up without duplicated text.
- [ ] A prompt that the runtime answers with an error is reported as failed and is not sent again.
- [ ] `pageEvents` never returns a thought, a tool's input, a tool's result or a tagged platform block, and its tests fail when the allow-list is replaced by a pass-through.
- [ ] The chat view behaves as before for every case its own tests cover.

## Smoke test

Run `mise run //packages/ui:check`, `mise run //packages/ui:test` and `mise run check:comment-types`.
On the local cluster, open a chat with an agent, and from the browser console of the app start a follower on a second Session of that agent with a temporary hook that this commit does not keep: a prompt sent through the follower runs, its reply arrives in the follower, and the open chat stays as it was.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
