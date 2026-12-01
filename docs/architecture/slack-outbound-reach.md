# Slack outbound reach

Last verified: 2026-12-01

## Overview

Where an Agent may start a post in Slack, beyond answering the turn it is in.
An Agent posts into its bound conversations ([channels](channels.md)); this page owns the two ways the owner widens that, and the rule that keeps a failed post from landing somewhere else.
What an Agent may do inside a turn is on [channel turns](channel-turns.md), and which outcomes are guaranteed on [slack-guarantees](slack-guarantees.md).

The rule behind all of it: a post into a conversation needs the owner's consent for that conversation or for that one message.
A channel the owner or the bot is in is not consent, and an Agent never picks another conversation because its own could not be reached.

## Post-only binding

A Slack binding can be **post-only**: the Agent posts into the conversation, and nobody there can reach it.
It is the one binding that is not shared access, so it shares no Connection or Satellite and asks for no sharing confirmation.
The owner picks it when the Agent is connected (the bind page offers "Anyone can chat with it" or "It only posts here", the CLI takes `--post-only`) or switches it later in the Agent's Channels settings.

The Agent may `post` a new top-level message there and `edit_post` its posts.
`reply`, `react`, `start_thread`, and reading reactions, threads and files there are refused.
The binding is left out of the conversation's roster, so mentions, the default Agent, ambient reading, channel history, whispers, hand-offs, card clicks and threads the Agent started earlier never reach it.
The members of a post-only conversation are not people the Agent may message directly.
It is never the default target: a post that names no chat goes to the Agent's one other conversation, so the Agent posts there only when it names it.

The people in the conversation can still see and remove the Agent.
`/platform who` lists post-only Agents apart from the ones people can talk to, and `/platform unbind <agent>` removes one under the usual authorization.
A mention that opens with a post-only Agent's name goes to the default Agent, which is told why, and the sender gets an ephemeral note that the named Agent did not get the message.
A switch to or from post-only is announced in the conversation, because it changes what the people there were told.
A default Agent that turns post-only gives the default to the reachable Agent that was connected first, and the notice names it.

## One approved post outside the bound conversations

An Agent's `post` into a channel or group DM that is not bound, where the bot is a member, is never made by the Agent.
The post tool files it as a `slack_post` Approval that keeps the exact text and answers the Agent at once that the post waits.
No call is held for it: a call to the platform's own tools cannot wait for a person, and the run that asked may have ended.

The Approval stays open for 24 hours and shows on Home with the message as Slack will render it.
On approve once the platform posts that text as the Agent, with a line that says the Agent is not connected there and its owner approved this one post.
Deny once or the end of the window drops the message, and the text is removed from the Approval when it is answered or ends.
The Agent cannot edit, react to or reply under such a post, since the approval covers the one message as shown.

Only plain text can wait for approval: a post with a file or blocks is refused with that reason.
An Agent holds at most ten such Approvals, so an unattended run cannot fill its owner's list.
Answering one needs the `channels` Agent Permission.
A conversation the bot is not in is refused outright, because nothing could be posted there after an approval.

## A failed post never lands somewhere else

An unattended run once could not reach its own channel and posted its digest into another one.
Three things close that path.
The refusal the Agent gets tells it not to post elsewhere.
A message that waits for approval is not posted into any other conversation while it waits, and is free again once the Approval is answered or ends.
A message that Slack refused for one conversation is not posted into another for 30 minutes; the worker keeps that in memory, so a restart forgets it.
A message is told apart by its text, so a reworded one is a new message: this narrows the path, and the binding and approval rules are what bound it.
