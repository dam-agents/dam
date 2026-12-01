# Show the `/dam` hint only on an Agent's first reply in a thread

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6945

## Goal

The `/dam` hint stays in the Agent Footer, where everyone who reads the thread sees it, also people who only read.
It shows once in a new thread, on the Agent's first answer there, and no longer on every Agent post.

## Approach

Today `agentFooter()` in `packages/api-server/src/modules/channels/infrastructure/slack.ts` adds the hint (`commandMenuHint()` in `agent-footer.ts`) to every Agent post in a channel or group DM.
Only a 1:1 DM and a private answer to a whisper go without it ([slack-commands](../../architecture/slack-commands.md#how-people-find-the-menu)).

The change moves the decision out of the footer builder, to the one tool that answers in a turn's thread: `reply`.
A post carries the hint only when all of these hold:

- it goes out through `reply` into the thread of a running turn (its `TurnRef`);
- a person's top-level message started that turn: the `TurnRef` has `hasThread === false` and a `slackUserId`, which is empty for an Agent or app sender;
- the turn is not a whisper;
- the conversation is not a 1:1 DM;
- the turn has not given the hint yet.

A turn that a top-level message started opened its thread, so its first post is the Agent's first post in that thread.
A later turn in the same thread starts from a reply in it, so it never gives the hint.
A flag on the `TurnRef` records the hint at the moment a post takes it, before any `await`, so two posts at the same time cannot both carry it.

Every other post carries no hint: `post`, `start_thread` and a private answer to a whisper.
An edit keeps the hint only when the post it replaces had it, read from the post's footer in the same way as the session id and the ambient-round mark.

The change needs no storage, no Slack read and no migration.

## Decisions

From the issue's proposed solution:

- Posts that an Agent starts on its own (`post`, `start_thread`) get no hint, so a daily report does not show it every day.
- When two Agents answer one message, both first posts carry the hint.
  To prevent it, one Agent's footer would depend on what another Agent posted.
- An Agent tagged for the first time in a thread that already exists gives no hint there.

Added by this plan, where the issue says nothing:

- A first post that fails, because the platform refuses it or Slack returns an error, has used the turn's hint, and the Agent's retry goes without it.
  To give the hint back on every failure path adds code for a rare case.
- A turn that another Agent's top-level message started gives no hint, because the issue's rule starts from a person's message.

## Conventions & glossary

- **Hint** — the text from `commandMenuHint()`, "Run `/platform` to see every agent here or whisper to one", after the footer's link.
- **New thread** — the thread under a person's top-level message, which the turn that this message started opens.
- Never write the brand in code: the hint text uses `brandShort`.
- Apply `/typescript-engineering` for all server-side TypeScript.
- Comments follow [comment-guidelines](../../guidelines/comment-guidelines.md); run `mise run check:comment-types` after the change.
- No new tests.
  Update only the existing expectations that the change breaks.

## Whole-feature smoke test

On the local cluster with Slack wired, install the branch's api-server (see the `cluster-ops` skill), then in a test channel bound to an Agent:

1. Tag the Agent at the top level and ask for two posts.
   Its first post in the thread ends with the hint, and its second post does not.
2. Reply in that thread and tag the Agent again.
   Its answer has no hint.
3. Ask the Agent to post at the top level, and to open a thread with `start_thread`.
   Neither post has the hint.
4. Ask the Agent to edit its first post, then its second post.
   The first keeps the hint, and the second stays without it.
5. In a 1:1 DM, and in a private answer to a whisper, no post has the hint.

## Delivery

One sub-issue, one atomic commit, one pull request for #6945.
