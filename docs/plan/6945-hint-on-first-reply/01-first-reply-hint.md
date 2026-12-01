# 01 — Show the hint only on an Agent's first answer in a new thread

**Part of:** Show the `/dam` hint only on an Agent's first reply in a thread — see [README](./README.md)

## Context

The whole feature is one slice: the footer builder stops deciding about the hint, and the `reply` tool gives it once per new thread, from facts the turn already has.
The README has the rule, the decisions and the smoke test.

## Implementation plan

Apply the `/typescript-engineering` skill.
All paths are under `packages/api-server/src/`.

1. `modules/channels/infrastructure/agent-footer.ts`: add `footerCarriesHint(message: SlackMessage, hint: string): boolean`, which reads the footer texts as `footerMarksAmbientRound()` does and is true when one ends with the hint.
2. `modules/channels/infrastructure/slack.ts`, `agentFooter()`: replace the `conversationId` and `privateAnswer` fields of its `post` argument with `hint?: boolean`, and add the hint only when it is true.
   Remove `seenByOthers`.
3. `TurnRef`: add `menuHintGiven?: boolean`.
4. Next to `noteEngaged()`, add `takeMenuHint(ref: TurnRef | undefined, conversationId: string): boolean`.
   It is false unless the ref exists, `ref.hasThread === false`, `ref.slackUserId` is set, `ref.whisper` is not set, `ref.menuHintGiven` is not set, and `isDirectMessageId(conversationId)` is false.
   When it is true, it sets `ref.menuHintGiven` first, with no `await` between the check and the write.
5. `reply()`: find `engaged` before the footer is built, and pass `hint: takeMenuHint(engaged, target.id)` to `agentFooter()`.
   The file-only share and the post with text use the same footer, so both paths get the hint.
6. `replyToWhisper()` and `post()`: call `agentFooter()` without `hint`.
   `startThread()` posts through `postMessage()`, the `post` path, so it gets no hint either.
7. `editPost()`: pass `hint: footerCarriesHint(written, commandMenuHint(brandShort))`.
8. Tests: the persona test's top-level `post` in `__tests__/unit/slack-agent-persona.test.ts` loses the hint suffix.
   The two reply-footer tests in `__tests__/unit/slack-turn.test.ts` answer a top-level mention, so they keep it.
   Run the suite and update only the expectations that the new rule breaks.
9. Docs: rewrite "How people find the menu" in `docs/architecture/slack-commands.md` for the new rule, and the footer line in `docs/architecture/slack-guarantees.md` (section 2, posts).
   Set "Last verified" on both pages.

## Acceptance criteria

- [ ] A `reply` in the thread of a turn that a person's top-level message started carries the hint on its first post only.
- [ ] A `reply` in a turn that a thread reply started carries no hint.
- [ ] `post`, `start_thread` and a private answer to a whisper carry no hint.
- [ ] An edit keeps the hint on a post that had it, and adds none to a post that had none.
- [ ] A 1:1 DM gets no hint.
- [ ] `mise run //packages/api-server:check`, `//packages/api-server:test`, `//docs:check` and `mise run check:comment-types` pass.

## Smoke test

Run `mise run //packages/api-server:test` and confirm that only the expectations named in step 8 changed.
Then run the README's whole-feature smoke test on a cluster with Slack wired.
