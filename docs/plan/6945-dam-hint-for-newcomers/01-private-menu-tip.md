# 01 — Replace the footer hint with a private menu tip

**Part of:** Show the `/dam` hint only to people who don't know it yet — see [README](./README.md)

## Context

This slice is the whole feature.
It removes the hint from the Agent Footer and sends a private menu tip to a person new to the platform in Slack, at the end of a channel turn they started.
The tip reuses the rule and the per-person record of the untagged-reply note.

## Implementation plan

Apply the `/typescript-engineering` skill throughout.

1. **Schema.** In `packages/db/src/schema.ts`, add two nullable `timestamp(…, { withTimezone: true })` columns to `slackUntaggedReplyNotes`: `menuTipNotedAt` (`menu_tip_noted_at`) and `commandUsedAt` (`command_used_at`).
   Extend the table's description comment so it also covers the menu tip.
   Run `mise run //packages/db:generate`, never hand-write the migration, and put a short top comment in the generated `.sql` that says why.
   Before the commit, make sure the migration number does not collide with a newer one on `main`.
2. **Due rule.** In `packages/api-server/src/modules/channels/domain/untagged-reply-note.ts`, make the due rule serve both lessons.
   One function takes `{ firstUsedAt, lastNotedAt, graduatedAt }` and `now`, with the existing three-week window and one-week gap.
   The tip calls it with `menuTipNotedAt` as `lastNotedAt` and `commandUsedAt` as `graduatedAt`.
   Rename the function and its type only if the old names become misleading, and update its description comment.
3. **Store.** In `packages/api-server/src/modules/channels/infrastructure/slack-untagged-reply-notes-repository.ts`, add two methods to `SlackUntaggedReplyNotes`, in both the Postgres store and `createMemorySlackUntaggedReplyNotes`:
   - `usedCommand(slackUserId)` — upsert that sets `command_used_at = now()` when it is still null, and creates the row (first use now) when the person has none.
   - `claimMenuTip(slackUserId)` — make sure the row exists, as `due` does, then one conditional `UPDATE … SET menu_tip_noted_at = now() WHERE <due> RETURNING`, as `claim` does.
     The test helper `packages/api-server/src/__tests__/helpers/slack-worker.ts` builds the memory store, so it must still compile.
4. **Footer.** In `packages/api-server/src/modules/channels/infrastructure/agent-footer.ts`, remove `hint` from `AgentFooter`, its rendering in `agentFooterMrkdwn()`, and `commandMenuHint()`.
   In `slack.ts`, `agentFooter()` loses `seenByOthers` and the hint; its `privateAnswer` option then has no use, so remove it and the one caller that passes it (the whisper's private answer).
5. **Menu tip.** In `slack.ts`, next to `noticeUntaggedReply()`:
   - Add `offerMenuTip(ref: TurnRef)`.
     It returns at once unless `ref.messaged`, `ref.slackUserId` is not empty, `ref.whisper` is unset and `isDirectMessageId(ref.channel)` is false.
     It marks the ref so the same ref never offers twice, because a steered ref can reach `endTurn()` more than once.
     It calls `untaggedReplyNotes.claimMenuTip(ref.slackUserId)` and, when claimed, `ephemeral(ref.channel, ref.slackUserId, ref.threadTs, text, ref.teamId)`.
     The text is `` `Run \`/${brandShort}\` to see every agent here or whisper to one. Only you can see this tip.` ``.
     It logs `slack.menu_tip.sent` on success and warns on failure.
     It never throws into the turn.
   - Call `void offerMenuTip(ref)` from `endTurn()`, the one place every channel turn ends.
   - At the start of `handleCommand()`, call `void untaggedReplyNotes.usedCommand(command.userId)` with a logged `catch`, so a typed command and a menu control both graduate the person.
6. **Docs.**
   - `docs/architecture/slack-commands.md`, "How people find the menu": replace the footer-hint paragraph with the menu tip — who gets it, when, where it shows, when it stops, and why people who only read do not get it.
   - `docs/architecture/slack-guarantees.md`: the posts section no longer says the footer names the command; add the tip where the note about an untagged reply is listed.
   - `docs/architecture/persistence.md`: the `slack_untagged_reply_notes` line also covers the menu tip.
   - Update `Last verified:` on each page you change, and run `mise run fix:markdown`.
7. **Existing tests.** Remove the ` · Run \`/dam\` …` suffix from the expected footers in `packages/api-server/src/**tests**/unit/slack-agent-persona.test.ts` and `slack-turn.test.ts\`.
   Delete any existing case that only pins the removed hint.
   Write no new tests.

## Acceptance criteria

- [ ] No Agent post carries the hint in its footer, in any kind of conversation.
- [ ] After a channel or group-DM turn in which the Agent posted a message, the person who started it gets the tip in the same thread, and nobody else sees it.
- [ ] No tip in a 1:1 DM, in a whisper, after a turn in which the Agent posted no message, or for an Agent or app sender.
- [ ] The tip goes only to a person who first used the platform in Slack less than three weeks ago, at most once a week, and never after they ran the slash command.
- [ ] Two replicas cannot both send the tip to one person.
- [ ] The tip and the footer contain no hardcoded brand.
- [ ] `mise run //packages/db:check:generated`, `mise run //packages/api-server:check`, `mise run //packages/api-server:test` and `mise run check:comment-types` pass.
- [ ] The three architecture pages describe the new behavior.

## Smoke test

Run `mise run //packages/api-server:check` and `mise run //packages/api-server:test`.
Then follow the README's whole-feature smoke test on the local cluster.

The implementing agent runs this itself, then prints a short manual smoke-test guide so the user can confirm it by hand.
