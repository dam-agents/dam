# 04 — The page's operations

**Depends on:** 02-open-and-list, 03-the-follower
**Part of:** Page conversations — see [README](./README.md)

## Context

The server can name a page's conversation and the app can follow it.
This slice gives the page its calls on `window.platform`, lets the app serve them, and makes every place where a conversation cannot open answer with a reason.
It also adds the one new thing the owner sees outside the page: a notice when a reply waits for an approval.
And the runtime takes a prompt into a page's conversation only from the owner.
After this slice the feature works end to end.

## Implementation plan

Apply the `/typescript-engineering` skill for the shim, the share host and the runtime, and `/react-ui-engineering` for `packages/ui`.

1. **The messages.**
   In `packages/api-server-api/src/modules/artifact-library/conversation.ts`, add the `artifact.conversation` and `artifact.conversation.event` types and the zod schemas of the README's contract, beside the constants of `prompt.ts`.
2. **The shim.**
   In `packages/api-server/src/modules/artifact-library/viewer/bridge-shim.ts`, add to the owner shim:
   - `platform.conversation(name)`, which returns `{ open, send, history, stop, close, on, off }` and validates the name against the pattern before it posts;
   - `platform.conversations()`, which resolves to the list.
   Calls use `PAGE_CALL` with the `artifact.conversation` type, so they get ids, the timeout and the `.reason` on a refusal as `request` does.
   Events arrive as `artifact.conversation.event` from `window.parent` only, and go to the handlers of the conversation they name.
   A page that calls `on` before `open` misses nothing: `open` answers with the current messages, and events start after that answer.
3. **Where a conversation never opens.**
   - The snapshot shims (`snapshotShimBody`): both calls reject at once with `reason: "snapshot"`, as `request` does there.
   - The share link: `renderViewerRelay` in `viewer/renderer.ts` ignores a type it does not know, so a page would wait 180 seconds.
     Make it answer every `artifact.conversation` call with `reason: "share-link"`.
   - A past version: the app withholds its handlers today, so a call would time out.
     The host hook of step 4 is always mounted for an interactive page and answers `past-version` itself.
4. **The host.**
   Add `packages/ui/src/modules/artifacts/hooks/use-artifact-conversations.ts`, mounted in `components/deferred-frame.tsx` like `use-artifact-request.ts`, with the same check that the message comes from the frame's own window.
   - `open`: call `artifactLibrary.openConversation` without `create`.
     On a refusal answer with its reason.
     With a Session id, start a follower and answer with `pageEvents` of its first snapshot; with none, answer with an empty conversation in state `idle`.
   - `send`: when the conversation has no Session yet, call `openConversation` with `create`, start the follower, then send through it.
   - `history`, `stop`, `close`: pass to the follower.
   - `list`: call `artifactLibrary.listConversations`.
   - On every follower change, post `diffPageEvents` to the frame as events.
   - Close every follower when the frame unmounts or the artifact or its version changes.
   The sealed shell relays every message both ways already, so a push reaches the page; `artifact.snapshot-explore` is the existing push to compare with.
   Decide what to pass the hook in `components/artifact-panel.tsx` with a new `canUseArtifactConversations` beside the others in `lib/artifact-bridge.ts`; the server still makes the real decision.
5. **The notice for a waiting approval.**
   While a follower of the shown page reports `waitingApproval`, show one line above the page, outside the frame, with the design system's `Notice` as the blocked notice of sealed pages does: that the agent waits for the owner's approval, and an action that opens the Session (`useOpenSession`, as `use-artifact-session-prompt.ts` uses it).
   Page code cannot draw or hide it.
6. **Only the owner prompts a page's chat.**
   An Agent Editor of a Shared Agent can prompt any Session from the session list, a Page Conversation too, and the page would show that prompt as the owner's message.
   So the runtime takes a frame that names a Sender (`session/prompt`, `_session/steering`, `platform/updateQueued`) into a Session of type `page_conversation` only when its stamped Sender's `sub` is the owner that the Session's key names (`parsePageConversationKey(threadTs).ownerSub`).
   It answers every other such frame with an error and does not queue, steer or run it; a frame with no stamped Sender is refused too.
   The runtime knows the Session's type and the stamped Sender when the frame arrives (`stampedSenderOf` in `acp-runtime.ts`), so the check goes there, with the rule as a pure function in `modules/acp/domain/` beside `page-conversation-turn.ts`.
   The chat relay's check of sub-issue 01 makes sure that only the owner starts the Session, under a key that names the owner, so the key's owner is the Agent's owner.
   Test it in a topic file beside `acp-runtime-session-identity.test.ts`: the owner's prompt runs; an editor's prompt, steer and queue edit into the owner's Page Conversation are refused and never reach the harness; an editor's prompt into the owner's chat still runs.
7. **The shim's tests.**
   `packages/api-server/src/__tests__/unit/artifact-bridge-shim.test.ts` asserts the exact list of keys on `window.platform` for the owner and the snapshot shims; update both lists, and cover a call, a refusal and an event in the style of the tests there.
8. **The spec.**
   In `page-conversations.feature`, write the Examples that run on the web UI (`@ui`), with a fixture page that draws a minimal chat:
   - "A page chats with its agent in a conversation of its own": Ada sends "Hello" from the page and the agent's reply shows in the page; the chat open beside the page does not get the message.
   - "The owner finds a conversation again": Ada reopens the page and sees the earlier messages.
   - "The owner can stop a reply".
   - "A page reads what the agent writes and the title of each step, never a step's result".
   - The remaining Examples of "A page's conversation opens only for its owner, on a sealed page": Ben on the share link and a signed-out visitor on the public link are told that chat is not available.
   - "A reply that needs an approval waits for the owner", tagged `@skip` with the reason if the mock agent cannot ask.
   Remove the `@todo` tags of the Rules written.

## Acceptance criteria

- [ ] In the app, on a sealed page with both features on, a page's chat works in the side panel beside a chat, in the Artifacts library and on the artifact's own page.
- [ ] A message sent from the page never appears in the chat that is open beside the page.
- [ ] The reply grows in the page while the agent writes it, and each step shows with its title and status.
- [ ] Two conversations on one page run at the same time and never mix their events.
- [ ] After a reload, `open` returns the earlier messages, and `history` pages back to the first one.
- [ ] With sealing off, with the feature off, on a past version, on a share link and in a snapshot, `open` rejects within a second with the reason of that case, and the page's blind `sendPrompt` behaves as before.
- [ ] While an approval waits, the page's state is `waiting-approval`, the notice shows outside the frame, its action opens the Session, and the reply goes on after the answer there.
- [ ] Closing the page while a reply runs does not stop the reply, and the conversation shows it complete at the next open.
- [ ] A page cannot make the app follow a Session that is not one of its own conversations, whatever it posts.
- [ ] A prompt, a steer or a queue edit from anyone but the owner into a Page Conversation is refused and never reaches the agent, and the page never shows it.
- [ ] The shim's key-list tests pass with the new members, and the snapshot shim refuses both calls.

## Smoke test

Run `mise run //packages/api-server-api:check`, `mise run //packages/api-server:check`, `mise run //packages/api-server:test`, `mise run //packages/agent-runtime:check`, `mise run //packages/agent-runtime:test`, `mise run //packages/ui:check`, `mise run //packages/ui:test` and `mise run check:comment-types`.
Run the acceptance Examples of `page-conversations.feature` on the test cluster with `mise run e2e:loop`, per the `cluster-ops` skill.
Then run steps 1 to 10 of the README's whole-feature smoke test on the local cluster, with a hand-written test page in place of step 1.
Record the chat in the page and take a screenshot of the notice for the pull request.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
