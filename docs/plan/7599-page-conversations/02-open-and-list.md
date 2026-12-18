# 02 — Open and list

**Depends on:** 01-feature-and-session-kind
**Part of:** Page conversations — see [README](./README.md)

## Context

The app must learn which Session is a page's conversation, and only the server may decide that.
This slice adds two procedures to the artifact library: one finds, and on demand creates, the Page Conversation for a page, a name and the owner; the other lists a page's conversations.
Both refuse with a reason the page can show.
No message is sent here: the browser sends, in sub-issue 03.

Merge `main` first if the sealing change landed since this branch was cut; this slice needs the `sealed` dependency.

## Implementation plan

Apply the `/typescript-engineering` skill.

1. **The contract.**
   In `packages/api-server-api/src/modules/artifact-library/`, add `conversation.ts` with the refusal reasons of the README and the two results:
   `ArtifactOpenConversationResult` is `{ ok: true, agentId, sessionId: string | null }` or `{ ok: false, reason }`, and `ArtifactListConversationsResult` is `{ ok: true, agentId, conversations: { name, sessionId, updatedAt }[] }` or `{ ok: false, reason }`.
   Add `openConversation` (input: `artifactId`, `conversation`, `version` optional, `create` boolean) and `listConversations` (input: `artifactId`) to the router in `router.ts`, with the permission `sendPrompt` has.
2. **A Session without a prompt.**
   `AcpClient` in `packages/api-server/src/core/acp-client.ts` can only create a Session by sending a prompt.
   Add `newSession(platformMeta)` that sends `session/new` alone and returns the Session id.
   First check on the local cluster that the runtime accepts `session/new` with no prompt after it and that such a Session can be loaded and prompted by a browser; nothing in the protocol forbids it, and nobody has tried.
   If it does not work, drop this step and return the key, the title and the pair from `openConversation` so the follower of sub-issue 03 creates the Session with its first prompt; say so in the pull request.
3. **The service.**
   In `packages/api-server/src/modules/artifact-library/services/artifact-library-service.ts`, beside `sendPrompt`, add `openConversation` and `listConversations`.
   `openConversation`:
   1. loads the row and decides with `pageConversationAccess`, with the feature read for the row's owner the way `sealedArtifactsOnFor` reads sealing in `bootstrap.ts` (add `pageConversationsOnFor` there and pass it as a dependency);
   2. refuses with `spend-limit` when `spendHold` holds the agent, and with `profile-unavailable` when the page's profile cannot run, as `createViewerPromptDelivery` does;
   3. wakes the agent with `ensureReady`, and refuses with `agent-unreachable` when that fails;
   4. lists the agent's Sessions and finds the one of type `page_conversation` whose `platform.threadTs` is the key and whose `startedBy.sub` is the page's owner, as `runTurn` in `infrastructure/viewer-prompt-delivery.ts` finds by key;
   5. with `create` and no Session found, creates it with type `page_conversation`, the key, the title and the page's pair, inside the same per-key lock that file uses, so two quick calls never open two Sessions.
   `listConversations` runs steps 1 and 3, lists the Sessions, and keeps those of the new type whose key `conversationNameOf` reads for this page and owner and whose `startedBy.sub` is the owner.
   Put the ACP work in a new infrastructure file beside `viewer-prompt-delivery.ts`, behind a port the service owns.
   The `startedBy` filter is a second safety, after the chat relay's check of sub-issue 01.
   The relay refuses a `session/new` of type `page_conversation` from anyone but the owner, or under a key that does not name the owner.
   The runtime records `startedBy` from the Sender of the first prompt (`starter` in `session-metadata-store.ts`).
   So the filter also drops a Session that another person prompted first, before the owner did.
4. **The security log.**
   Log every `openConversation`, allowed or refused, as `artifact.conversation_open`, with the owner, the artifact, the agent, the conversation's name and the refusal reason, and never any message text.
   The entries `artifact.viewer_prompt` in `services/share-bridge-service.ts` are the model.
5. **The spec.**
   In `page-conversations.feature`, write the Examples of the Rule "A page's conversation opens only for its owner, on a sealed page" that the API can drive: Ada opens "main" on her sealed page and gets a conversation; with sealing off she is told that chat needs a sealed page; Ben is refused on Ada's page; a past version is refused.
   Add the API Driver calls in `packages/e2e/acceptance/src/drivers/`.

## Acceptance criteria

- [ ] `openConversation` without `create` on a page with no conversation answers `sessionId: null` and creates nothing.
- [ ] With `create`, two calls at the same moment for one page and name return the same Session id.
- [ ] The same name on another page, or for another owner, never returns that Session.
- [ ] A Session with the owner's key that another person started is never returned by `openConversation` or listed by `listConversations`.
- [ ] A blind `sendPrompt` with the same `conversation` name goes to a different Session, of type `artifact`.
- [ ] Each refusal reason of the README's contract that the server can know is returned in its case: `feature-off`, `not-sealed`, `past-version`, `agent-gone`, `agent-unreachable`, `spend-limit`, `profile-unavailable`, `invalid-request`.
- [ ] A sleeping agent wakes for `openConversation` and `listConversations`; an agent at a spend limit is not woken.
- [ ] `listConversations` returns only this page's conversations of this owner, newest first.
- [ ] Every call is in the security log without message text.

## Smoke test

Run `mise run //packages/api-server-api:check`, `mise run //packages/api-server:check`, `mise run //packages/api-server:test` and `mise run check:comment-types`.
On the local cluster, with both features on, call `artifactLibrary.openConversation` for an interactive page with `create: true` through the API, then open the returned Session in the app: it is an empty Session titled with the page's title and the conversation's name.
Call it again and get the same id.
Turn **Sealed artifacts** off and call it again: the answer is `not-sealed`.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
