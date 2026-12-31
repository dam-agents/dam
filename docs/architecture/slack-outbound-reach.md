# Slack outbound reach

Last verified: 2026-12-30

This page says where an Agent may start a post in Slack, beyond answering the turn it is in.
An Agent posts into its bound conversations ([channels](channels.md)).
The owner can widen that in two ways: a post-only binding, and one approved post outside the bound conversations.
The rule behind both: a post needs the owner's consent for that conversation or for that one message.

## How it works

### Post-only binding

A Slack binding can be **post-only**: the Agent posts into the conversation, and nobody there can reach it.
It is the one binding that is not shared access, so it shares no Connection or Satellite and asks for no sharing confirmation.
The owner picks it on the bind page or with `--post-only` in the CLI, or switches it later in the Agent's Channels settings.

The Agent may `post` new top-level messages there and `edit_post` its own posts.
Replies, reactions, threads, and reading anything there are refused.
The binding is left out of the conversation's roster, so no mention, ambient reading, hand-off or card click reaches the Agent.
Its members are not people the Agent may DM.
A post that names no chat never goes to a post-only conversation.

The people there can still see and remove the Agent: `/dam who` lists it apart, and `/dam unbind <agent>` removes it.
A mention that opens with its name goes to the default Agent, and the sender is told the named Agent did not get it.
A switch to or from post-only is announced in the conversation.
A default Agent that turns post-only hands the default to the first-connected Agent people can reach.

### One approved post outside the bound conversations

An Agent never posts by itself into a channel or group DM that is not bound to it.
When the bot is a member there, the post becomes a `slack_post` Approval that keeps the exact text.
The Agent is told at once that the post waits; no call is held, because the run that asked may end.

The Approval shows on [Home](home-feed.md) for 24 hours, with the message as Slack will render it.
An owner who gets [Slack cards](slack-owner-requests.md#cards) also gets it there, with the message as plain text.
On approve once, the platform posts the text as the Agent, with a line that says its owner approved this one post.
Deny once or the end of the window drops the message, and the text leaves the Approval.
The Agent cannot edit, react to or reply under such a post.

Only plain text can wait; a post with a file or blocks is refused.
An Agent holds at most ten such Approvals, and answering one needs `approvals:manage` on the Agent ([access](access.md)).
A conversation the bot is not in is refused outright.

### A Restricted Agent

A [Restricted Agent](restricted-agents.md) talks with people only in its owner's own Slack DM: a 1:1 DM with one of the owner's linked Slack accounts.
That DM is the only conversation it is bound to.
Other Agents bound to the DM read what it writes there, whether or not they are restricted; the web app and the DM say so.
A bind anywhere else is refused, post-only too, in the API, the CLI, the bind page and starter kits; the bind page shows such agents apart, with the reason.
A post-only binding would add nothing: outside that DM every post is a `slack_post` Approval, and only plain text can wait.
It can ask for such a post while it is bound to nothing: its owner's DM is for talking with it, and the approval is what a post needs.
The channel is then looked for in the workspaces its owner has a linked Slack account in.
It posts into no group DM, approved or not, since every member would read it.
Outside that DM it never replies, reacts, edits or starts a thread, and it opens a DM with nobody but its owner.

When the api-server starts, it releases a Restricted Agent's other Slack bindings, made before this rule; a DM bound so people talk to it stays.
It takes no whispers, hands a turn only to another Restricted Agent, and is bound to no Telegram chat.
Slack previews no link or image in its posts, since that fetch would leave through Slack, past its network rules.
Its posts, replies and edits are plain text: Slack shows them exactly as written, so a link cannot carry a label that hides its address.
A post with blocks is refused with the reason, since a card, an image or a button names an address that Slack would load; a file can still be attached.
A notice that its turn failed leaves out the words of the error, which come from the Agent's own machine, and points at the Agent's page.
The lines the platform itself writes about an Agent preview nothing either, since they carry its name.

### A failed post never lands somewhere else

An Agent never picks another conversation because its own could not be reached.
The refusal tells it not to post elsewhere.
A message that waits for approval is not posted into any other conversation while it waits.
A message Slack refused for one conversation is not posted into another for 30 minutes.
The worker keeps that in memory, so a restart forgets it.
A reworded message counts as a new one, so the binding and approval rules are what bound the reach.

### Companion apps

Two installs of the platform can share one workspace, each with its own Slack app.
An operator lists the other install's Slack app id as `apiServer.slackCompanionAppIds`.
A footer on a companion app's post marks the post as an agent's words from another install.
That Agent id is never looked up here, so the post is never matched to a local Agent.
Every other app's footer is ignored, so an integration cannot pass for an Agent.
A companion post may do no more than any app's post: the ignore command, the rate limit and the DM rules all apply.

## Guarantees

### Guaranteed by the platform

- Outside its bound conversations, an Agent posts only a message its owner approved, once, as shown.
- A post-only binding lets nobody in the conversation reach the Agent.
- A message waiting for approval is posted nowhere else meanwhile.
- A Restricted Agent's words reach someone other than its owner only in a post its owner approved.

### The agent's judgement

- Not posting a refused message somewhere else.

### Depends on setup

- An outside post needs the bot to be a member of that conversation.
- The 30-minute memory of refused posts is lost when the worker restarts.

## Related

- [channels](channels.md): bindings, shared access and the default Agent.
- [channel-turns](channel-turns.md): the tools an Agent posts with.
- [slack](slack.md): the rest of Slack's behaviour and guarantees.
- [home-feed](home-feed.md): where the owner answers approvals.
