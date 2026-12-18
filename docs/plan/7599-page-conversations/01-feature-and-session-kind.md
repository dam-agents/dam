# 01 — The feature and the Session kind

**Part of:** Page conversations — see [README](./README.md)

## Context

A Page Conversation must behave as an attended chat, and today's page Sessions cannot.
The runtime treats `SessionType.Artifact` as unattended: it drops the Session's tool approval setting and releases its transcript when idle.
This slice adds the internal feature, a Session type of its own for a Page Conversation, the key that names one, the rule for when one may open, and what the agent is told on each turn.
Nothing reaches a page yet.

## Implementation plan

Apply the `/typescript-engineering` skill, and `/react-ui-engineering` for the files under `packages/ui`.

1. **The feature.**
   Add the id `page-conversations` to `featureIdSchema` in `packages/api-server-api/src/modules/features/schemas.ts` and an entry to `FEATURES` in `modes.ts`: level `internal`, issue 7599, `since` the next release.
   Add the id to `platform.internalFeatures` in `helm/templates/_validators.tpl`.
   Add a row to `packages/ui/src/modules/features/lib/feature-rows.ts`, titled "Page conversations", with one sentence that says a page can chat with its agent and that it needs **Sealed artifacts**.
   Add the flag to the list in `packages/e2e/acceptance/src/fixtures.ts`.
   The entry for `sealed-artifacts` is the model in every one of these files.
2. **The Session type.**
   Add `PageConversation = "page_conversation"` to `SessionType` in `packages/api-server-api/src/modules/sessions/types.ts`.
   Do not add it to `UNATTENDED_TYPES` in `packages/agent-runtime/src/modules/acp/compose.ts`: the Session keeps its tool approval setting and asks as a chat does.
   Then follow the compiler and a search for `"artifact"` and `SessionType.Artifact` through every place that decides by type, and give the new type the same answer as `artifact` unless this list says otherwise:
   - `packages/agent-runtime-api/src/modules/sessions/session-query.ts`: the same category and channel type as `artifact`, so the session list and Home file it where page Sessions are.
   - `defaultKindOfType` in the runtime's lease router and `packages/ui/src/modules/sessions/lib/default-kind.ts`: the same default kind as `artifact`, so a page's **Set model** and the channel pair apply as today.
   - `packages/ui/src/lib/document-title.ts`, `packages/ui/src/modules/platform/lib/routes.ts`, `packages/ui/src/modules/sessions/lib/dock.ts`, `packages/ui/src/modules/home/lib/activity-filter.ts` and `packages/ui/src/modules/sessions/api/acp-session-ops.ts`: as `artifact`.
   - The rewrite refusal in the runtime (`rewriteRefusal`) already refuses every type but `regular`, so a Page Conversation cannot be rewound or forked. Keep that.
3. **The key and the title.**
   In `packages/api-server/src/modules/artifact-library/domain/`, add `page-conversation.ts` beside `viewer-bridge.ts`.
   `pageConversationKey(artifactId, name, ownerSub)` returns `page-conversation:<artifactId>:<name>:<ownerSub>`: a prefix of its own, the name with no colon by its pattern, and the sub last, as `viewerSessionKey` does and for the same reason.
   `pageConversationTitle(artifactTitle, name)` reuses the shortening of `ownerSessionTitle`.
   `conversationNameOf(key, artifactId, ownerSub)` reads the name back for the list of sub-issue 02, and returns null for a key of another page or person.
4. **The rule for opening.**
   In the same file, `pageConversationAccess(input)` takes the artifact row's kind, `interactive`, `agentId`, whether the version asked for is the latest, whether the caller is the owner, whether the feature is on for the owner, whether the owner is sealed, and the page state's agent.
   It returns `{ allowed: true, agentId }` or `{ allowed: false, reason }` with the reasons of the README's contract that a server can know: `feature-off`, `not-sealed`, `past-version`, `agent-gone`, and `invalid-request` for a page that is not an interactive, agent-published HTML artifact or a caller who is not its owner.
   The UNIT_BOUNDARY_DESCRIPTION says why sealing is required: an unsealed page can send what it reads to any server.
   The chat relay refuses a `session/new` of type `page_conversation` unless the person signed in is the Agent's owner and the key parses and names that person (`mayStartPageConversation`).
   The key is what the client sent, so without this an Agent Editor could plant a Session under the owner's key, with the editor's tool approval setting, and the page would find it.
5. **What the agent is told.**
   Today `ownerPromptText` in `viewer-bridge.ts` says that the owner sees the page and that nobody answers permission prompts.
   Both are false in a Page Conversation.
   The runtime already frames a `ui` prompt on a Session that a channel holds with a hidden block (`frameDirectTurn`, tag `how-to-respond`).
   Add the same kind of block for the new type, built in the runtime's domain beside `direct-turn.ts`: it names the page by the Session's custom title, says that the owner is chatting from that page and reads everything the agent writes there, and that to change what the page shows the agent changes the page's data or publishes a new version.
   Use a tag of its own and add it to `packages/ui/src/modules/acp/plumbing-tags.ts`, so the chat view hides it.
   Check what `frameDirectTurn` does to a `ui` prompt on a Session of the new type, and make sure the agent gets one block, not two.
6. **The glossary.**
   Add **Page Conversation** to the Artifact Library terms in `docs/ubiquitous-language.md`, with the definition from the README.
7. **The spec.**
   Create `packages/e2e/acceptance/features/artifacts/page-conversations.feature` with the feature's description and the Rules of this plan as headings tagged `@todo`.
   Add the Given step that turns the feature on, modelled on the one for sealed artifacts.

## Acceptance criteria

- [ ] The chart refuses `features.page-conversations=on`, as it does for every internal feature.
- [ ] **Page conversations** shows on the Internal features tab and can be turned on and off.
- [ ] A Session created with type `page_conversation` keeps its tool approval setting, and the runtime does not count it as unattended.
- [ ] The session list, Home, the document title and the session route treat the new type as they treat `artifact`.
- [ ] `pageConversationKey` never returns a key that another page, name or person could spell, and never one that `viewerSessionKey` returns.
- [ ] `pageConversationAccess` refuses with `not-sealed` when the owner's sealing is off, also with the feature on.
- [ ] A `ui` prompt into a Session of the new type reaches the harness with exactly one hidden block, and the chat view shows the prompt without it.
- [ ] A `session/new` of type `page_conversation` from anyone but the Agent's owner, or under a key that does not name the owner, gets an error and never reaches the runtime.

## Smoke test

Run `mise run //packages/api-server-api:check`, `mise run //packages/api-server:check`, `mise run //packages/api-server:test`, `mise run //packages/agent-runtime:check`, `mise run //packages/agent-runtime:test`, `mise run //packages/ui:check`, `mise run //packages/ui:test` and `mise run check:comment-types`.
Render the chart with `features.page-conversations=on` and see it refused.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
