# Show the `/dam` hint only to people who don't know it yet

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6945

## Goal

A person who starts to talk to Agents in a Slack channel or group DM learns that the slash command exists, from a private tip that only they can see.
Agent posts no longer end with the hint, so people who already know the command stop seeing it on every post.

## Approach

Today the Agent Footer of every Agent post in a channel or group DM ends with "Run `/dam` to see every agent here or whisper to one" ([slack-commands](../../architecture/slack-commands.md#how-people-find-the-menu)).
The footer is built in `agentFooter()` in `packages/api-server/src/modules/channels/infrastructure/slack.ts`, and the hint text comes from `commandMenuHint()` in `agent-footer.ts`.

The change has three parts.

- **Footer.** The hint goes away.
  The footer is again only the emoji and the "Sent by <Agent>" link.
- **Menu tip.** When a channel turn ends, the person who started it gets a private message in the same thread: "Run `/dam` to see every agent here or whisper to one.
  Only you can see this tip."
  It goes out only when the Agent posted a message in that turn, the turn is not a whisper, and the conversation is not a 1:1 DM.
- **Who gets it.** The tip follows the rule of the existing note about an untagged reply (`noticeUntaggedReply`): only a person who first used the platform in Slack less than three weeks ago, at most once a week.
  It stops for good once the person runs the slash command, by typing it or through a menu control.
  So a new person gets it at most three times.

### Why the end of the turn

`endTurn()` is the one place that every channel turn passes through: addressed, owned-thread, ambient, steered and the undelivered-turn nudge.
Each `TurnRef` already carries what the tip needs: `slackUserId` (empty for an Agent or app sender), `messaged` (the Agent posted a message, not only a reaction), `whisper`, `channel`, `threadTs` and `teamId`.
At that moment the Agent's answer is already in the thread, so the tip arrives right after it.

### Storage

The per-person record of the untagged-reply note (`slack_untagged_reply_notes`, [persistence](../../architecture/persistence.md)) already holds when a person first used the platform in Slack.
Its backfill gave everyone from before the note's rules their earliest Slack turn as their first use, so long-time users fall outside the three-week window with no new backfill.
The tip adds two nullable columns to that record: when the person last got the tip, and when they first ran the slash command.
The table name stays, and its description in the schema and on the persistence page grows to cover the tip.
A claim is one conditional `UPDATE … RETURNING`, as the note's `claim` is, so two replicas cannot both send the tip to one person.

## Where this plan differs from the issue

| The issue says                                                                                 | The plan does                                                                          | Why                                                                                                                                       |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Send the tip "after a quiet moment, so the agent's answer doesn't bury it"                     | Send it when the Agent's turn ends, with no timer                                      | The end of the turn is when the answer is in the thread. A timer that starts at the person's message can put the tip above a slow answer. |
| Open question: should current users get the tip once?                                          | Only people who first used the platform in Slack less than three weeks ago             | It matches the untagged-reply note, and current users mostly know the command already.                                                    |
| Open question: is "at most once a week, until used" enough when Slack loses a private message? | Yes: at most once a week, at most three times, never after the person runs the command | Same limits as the untagged-reply note, which the team already accepted.                                                                  |
| Open question: people who only read never get the tip                                          | Accepted                                                                               | Slack does not tell an app who read a post. A person needs the command only once they talk to an Agent, and then they get the tip.        |

## Conventions & glossary

- **Menu tip** — the new private message about the slash command.
  "Menu" because the bare command opens the command menu.
  Do not call it "command tip": `tipSlashCommand()` already exists and answers a mention that looks like a command.
- **Untagged-reply note** — the existing private note about a thread reply that does not tag the bot.
- **Graduated** — the person no longer needs a lesson: for the tip, they ran the slash command.
- Never write the brand in code: the tip text uses `brandShort`, as `commandMenuHint()` does today.
- Apply `/typescript-engineering` for all server-side TypeScript.
- Comments follow [comment-guidelines](../../guidelines/comment-guidelines.md); run `mise run check:comment-types` after the change.
- No new tests.
  Update only the existing expectations that contain the old footer hint.

## Whole-feature smoke test

On the local cluster with Slack wired, install the branch's api-server (see the `cluster-ops` skill), then in a test channel bound to an Agent:

1. Tag the Agent as a person whose first Slack use is recent.
   After the answer, that person sees the tip in the thread, marked as visible only to them.
   A second account in the channel does not see it.
2. The Agent's posts end with "Sent by <Agent>" and no hint, in the channel, in a group DM and in a 1:1 DM.
3. Tag the Agent again.
   No second tip (the one-week gap).
4. Move that person's `menu_tip_noted_at` back by eight days in the database and tag again.
   The tip comes again.
5. Run `/dam`, move `menu_tip_noted_at` back again and tag.
   No tip (graduated).
6. A whisper, a 1:1 DM and a turn where the Agent only reacts get no tip.
7. A person whose `first_used_at` is more than three weeks ago gets no tip.

## Delivery

One sub-issue, one atomic commit, one pull request for #6945.
The pull request stays a draft until the issue's requester agrees with the direction.
