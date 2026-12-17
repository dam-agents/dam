# Slack

Last verified: 2026-12-17

This page says how an Agent behaves in Slack beyond a single turn, and what the platform guarantees.
Bindings are on [channels](channels.md), and a message becoming a turn on [channel-turns](channel-turns.md).

## How it works

### Owned threads

A thread an Agent's Session starts with `start_thread` is **owned** by that Session, whether it runs in a web chat, a schedule or a channel turn.
The owner is kept in Postgres, so routing a reply wakes nothing and survives a restart.
Every message in an owned thread becomes a turn of the owning Session, from a person or another Agent, tagged or not.
No other road of that Agent takes it, and the Agent's own posts never come back to it.

The messages of all of a Session's owned threads share one queue, so two threads never prompt the Session at once.
A message that arrives mid-turn is steered into the running turn, a web chat turn included.
The prompt marks the text as channel content from the thread's members, not from the Session's own user.
No nudge runs for an owned thread, because nobody there summoned the Session.
Ownership ends when the Session calls `leave_thread`, or when a reply finds the Session gone.

### Slack rules

The **Slack rules** say how to answer with tools and what each turn's values mean.
They come once per Session in the platform MCP server's instructions, on every Agent of an install with Slack.
Where a harness's model does not see those, agent-runtime puts them before each Slack prompt instead.
Harnesses cut long instructions, so the rules skip what tool descriptions say, and a whisper's rules come with the whisper.

### Channel history

**Channel history** is a mode of one binding, beside ambient mode.
It lets that Agent read the conversation's older top-level messages, and the threads they open, with `read_channel_history`.
It is off on every connect path; the person connecting, or later the binder or the Agent's owner, turns it on.
Turning it on from the UI or CLI needs that person and the bot in the conversation, as a new connect does.

The bot can read every conversation it sits in, so the switch is the boundary.
Every read is checked against the switch, so turning it off stops reading at once.
A web chat or scheduled session may read any conversation where the switch is on, since that is the conversation's consent.
A turn in a messenger conversation reads only that conversation, because its people may not be in another.
Telegram has no such mode, because its bot cannot read history.

### Reading a limited set of channels

An owner may limit a grant of the Slack Account to some channels, by their ids ([connections](connections.md#channel-limit)).
A call that names another channel is refused, and so is every other tool, search included.
Only a person signed in changes the limit or gives the Slack Account again ([granting](granting.md#a-slack-connection)).

### Edits

Slack reports many changes that are not edits, so the platform passes on a change only when the text now reads differently.
An edit to a message no turn has taken yet only replaces its text.
After that, an edit starts a turn only when a **person** made it, so an Agent that keeps a post current costs nobody a turn.

A person's edit follows its message.
It is steered into a turn that carries the message, or starts a turn on the Session that answered it.
An edit to a read-along message starts one ambient round for the Agents reading along.
The turn carries only the new text, marked as replacing the earlier one, and the Agent corrects what it did or stays silent.
The binding is checked again when the edit arrives.
Every other Session that held the earlier text is shown the new one in its next turn.
What the platform remembers about a message is kept in memory for a limited time, so a late edit may start nothing.

An Agent changes its own post with `edit_post`, passing the whole new text and card.
The platform reads the post back and changes it only when its footer names the calling Agent, and the Agent made it with one of its own tools.
Edits are limited per workspace and, more tightly, per Agent, so one Agent cannot use up Slack's limit for the others.
In Telegram the platform remembers which Agent sent which message, so an Agent can change only its own.

### Commands

`/dam` is the app's one slash command, and commands run only from it.
With no text, it opens a private menu: the conversation's Agents, each with Whisper, Make default and more, and the person's own actions.
A button carries the command it stands for and runs through the same handler, under the same authorization.
An action the person may not take is left out, and the command checks again when it runs.
A [post-only](slack-outbound-reach.md#post-only-binding) Agent is left out of the menu.
The first answer of an Agent in a new thread under a person's message carries a hint in its footer that names `/dam`.

### The DM Bridge

The **DM Bridge** binds an owner's Agent to the owner's own 1:1 DM with the bot, so the Agent can reach them and be asked to act there.
It is off until an operator lists the Slack workspaces whose mailboxes they vouch for, as `apiServer.slackEmailPairingWorkspaces`.
It pairs the owner's verified mailbox, from the identity provider, with exactly one ordinary member of such a workspace.
Guests, Slack Connect people, bots, deleted accounts and people of another organization are refused.
An unknown answer from Slack never pairs.

A connect proves that the DM is a 1:1 with that person before it writes anything.
An email link only inserts: it never moves an existing link, and it carries no approval power.
The greeting says that questions about results are welcome there, and that changes to the Agent belong in the app.
The Bridge also pairs a person who writes first to an unbound DM, with the same proof, to their [assistant](assistant.md).
A revoke works from the Bridge's own record and runs as one transaction.
A closed DM admits nothing to or from that Agent, on every inbound and outbound path.

The app also has a **Home tab** ([slack-home](slack-home.md)).
**Disconnect** there closes the person's DM: it stops the mailbox from pairing them back, and their own later **Get started** makes that possible again.

### Token rotation

Where the Slack app has token rotation on, each token lives for hours and comes with a single-use refresh token.
The platform renews a token well before it expires, under a lock, re-reading the Secret inside it, so two replicas never spend one refresh token.
A failed renewal keeps the current token while it is valid.
A dead App-Level refresh token stops Slack until an operator sets a new one; a dead bot token marks its workspace's credential.

## Guarantees

### Guaranteed by the platform

- Only tool calls reach Slack; plain text is never posted.
- A bare mention reaches the default Agent; a mention opening with an Agent's name reaches that Agent.
- In a channel, an untagged reply reaches an Agent only on an ambient binding or in its owned thread.
- An addressed turn that fails gets a plain-language notice; an ambient turn fails silently.
- One reminder follows an addressed turn that ended without an answer.
- An Agent posts only into its bound conversations, answers in its turn's channel, and DMs only its owner, bound DM people and bound-channel members.
  A post elsewhere waits for the owner's approval ([slack-outbound-reach](slack-outbound-reach.md)).
- An Agent edits only its own posts, and only its owner deletes one.
- Channel history is read only from conversations whose binding turned it on.
- A whisper carries no more trust than an open message.
- A revoked bot token or an uninstalled app silences every conversation in that workspace, and nothing in Slack says why.

### The agent's judgement

- Whether to answer, react, stay silent or hand off, and whether to answer in a thread or top-level.
- In ambient mode, when to chime in.
- Naming people by name, never by raw id.
- Reading a thread before treating a request as still open.
- Keeping a whisper out of what others can read.
- A post through the owner's Slack Connection, which the platform cannot see, needs `no_reply_needed` to close the turn.

### Depends on setup

- **Harness and tool approval:** an asking mode refuses tool calls on a channel turn, unless the owner answers in Slack ([slack-owner-requests](slack-owner-requests.md)).
  Joining a running turn needs a harness that steers.
- **The owner's Slack Account Connection** lets channel members act through the owner's Slack access, as far as the Agent's tool access allows ([connections](connections.md)).
- **Ambient mode and channel history** per binding, and **whispers** per Agent.
- **Optional scopes:** a workspace that withholds one gets a smaller answer.
  Without the persona scope, posts go out as the app with the Agent's name in bold.
- **Trusted workspaces** for the DM Bridge, and **companion apps**, set by an operator.

## Related

- [channels](channels.md): bindings, shared access, ambient mode and whispers.
- [channel-turns](channel-turns.md): the turn, its tools and the Agent Footer.
- [channel-cards](channel-cards.md): Block Kit cards and interactions.
- [slack-owner-requests](slack-owner-requests.md): approvals answered in Slack and `/dam approvals`.
- [assistant](assistant.md): the assistant a new DM connects.
