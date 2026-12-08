# Channels

Last verified: 2026-12-07

A **channel** is a messenger, Slack or Telegram, where people drive an Agent from outside the web UI.
A **channel binding** connects one Agent to one conversation there, and the binding is the authorization: anyone the messenger admits to that conversation can drive the Agent.
Every Agent offers channels; the install decides which messengers exist.
How a message becomes a turn is on [channel-turns](channel-turns.md), and how an Agent behaves in Slack is on [slack](slack.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/channels-parts.dark.svg">
  <img src="../diagrams/channels-parts.light.svg" alt="Slack and Telegram reach the channel workers in the api-server; the workers relay a message to the agent's machine, and the agent answers through its MCP endpoint">
</picture>

## How it works

### Workers in the api-server

Each messenger has a **channel worker** inside the `api-server` process, with no separate deployment and nothing on the agent's machine.
A worker owns the messenger's socket, its outbound API and its turn bookkeeping.
Slack and Telegram each admit one consumer per install, so one replica runs the workers, elected on a Kubernetes Lease.
The api-server opens both connections itself, so nothing outside calls into the install.

Traffic in and out takes different paths.
Inbound, the messenger pushes a message to the worker, which relays it to the agent over ACP ([channel-turns](channel-turns.md)).
Outbound, the agent calls a tool on its per-Agent MCP endpoint, and the api-server hands the post to the right worker.
A replica that is not the leader passes an outbound post to the leader.

### Bindings

On Slack, bindings are many-to-many.
One Agent can serve many conversations with the same workspace, memory and skills, and one conversation can hold several Agents.
An Agent connects to one conversation only once.
A binding is the Agent, the Slack workspace and the conversation together, and it never moves: to reach the Agent elsewhere, connect it there and release it here.
A Slack conversation is a channel, a group DM or a 1:1 DM; all three bind the same way.
A binding also names the **profile** its turns run on, chosen when it is made ([harness-config](harness-config.md)).
Deleting an Agent releases all its bindings; a disconnect releases one.
A Slack binding can also be **post-only**: nobody there reaches the Agent ([slack-outbound-reach](slack-outbound-reach.md)).

A Telegram chat binds to exactly one Agent, forum topics included.

Routing goes by conversation in both directions, so a thread stays inside the channel it happened in.

### Shared access

Anyone the messenger admits to a bound conversation drives the Agent under the Agent's own credentials.
There is no per-person access mode, no allow-list, and no identity link needed to drive a turn.
The binding owner's acceptance of the Terms of Use gates each turn, because their credentials run it.
The security log records each turn with the sender's messenger id, and the prompt labels each speaker.
Members use every Connection and Satellite granted to the Agent; the UI and the CLI warn about this, but do not block it.

### The default Agent

One bot serves every Agent in a Slack workspace, so a bare mention of the bot cannot say which Agent is meant.
A conversation has at most one **default Agent**: the first one connected, until another Agent's owner takes the default for it in the chat.
A mention that opens with an Agent's name reaches that Agent; any other mention reaches the default.
A name that matches nobody, or several Agents, is plain text and goes to the default.
Releasing the default leaves the conversation with none, because promoting another would load an owner who never agreed.
Unnamed mentions are then refused with a list of the connected Agents.

### Ambient mode

A binding can run in **ambient mode**: its Agent reads every message and decides for itself when to speak.
Ambient mode is a property of the binding, so one Agent can read along where another answers only mentions.
It is off on every connect path, and the binding owner turns it on deliberately.
Every change is in the security log; on Slack it is not announced in the channel.
Where several Agents read along, they take each message one at a time: the default first, the rest in a fresh random order.
A later reader is shown what earlier ones said, so it can build on it or stay silent.
An ambient turn posts no acknowledgement, no wake notice and no failure, because nobody summoned the Agent.

A Slack binding can also turn on **channel history**, which lets its Agent read older messages ([slack](slack.md#channel-history)).

### Posts by Agents and apps

A post by another Agent, an app or an incoming webhook starts turns the same way a person's post does.
Every Agent posts as the one bot, and the worker tells an Agent's post from the platform's own by its [Agent Footer](channel-turns.md#the-agent-footer).
An Agent's own post never starts a turn for that Agent.
A channel can ignore a noisy app with an in-chat command; other Agents are never ignored.
Bot posts can wake each other in a loop, so a **bot-post rate limit** per thread pauses bot posts there for a while.
The pause posts one notice, and a person's post still starts turns.

### Slack workspaces and identity

One Slack app serves the whole install.
Its App-Level Token comes from Helm values and opens one socket for every workspace.
Each **Slack workspace** gets its own bot token through Slack's install handshake, kept in a Kubernetes Secret.
Neither token belongs to an Agent; rotation is on [slack](slack.md#token-rotation).

Connecting a workspace is an operator act behind the realm role `platform-slack-installer`.
The operator issues a one-time invitation, and an admin of the workspace consents.
An install may name the one Slack organization it serves, and then refuses and revokes a workspace outside it.
A binding learns its workspace from Slack: the workspace whose bot is a member of the conversation wins.

An **identity link** ties a Slack user to a platform user, made by `/dam login` or an in-chat bind.
It authorizes the in-chat management commands and reaches a person with platform notices, such as an outage alert or an owner request card.
It never decides who may drive a turn.
A connect from the UI or the CLI binds only a conversation that one of the person's linked identities shares with the bot.

### Connecting in Slack

Anyone can run `/dam bind`, sign in, and pick one of their own Agents.
Changing the default works only in the chat, and only for the owner of the Agent that takes it.
Every connect posts one notice that tags the Agent's owner, so members know whom to ask, and `/dam who` lists the conversation's Agents and their owners.

A bound 1:1 DM relays every message, because each one is addressed to the bot.
A group DM is driven by mentions, like a channel.
A message to an unbound 1:1 DM first goes to the DM Bridge ([slack](slack.md#the-dm-bridge)); anyone else gets a **Get started** button that connects their [assistant](assistant.md).

### Whispers

`/dam whisper` lets anyone in a connected conversation reach one of its Agents privately, in a thread in their DM with the bot.
A whisper is private from the conversation, never from the owner, who can open every whisper session.
It carries no more trust than the same message sent openly.
Whispers are a per-Agent switch, on by default, that only the owner flips.
The switch belongs to the Agent because a whisper can ask the Agent to change itself everywhere it is connected.

### Telegram

The operator creates one bot and sets its token in Helm values.
In a group, only a chat admin can run `/bind`; the person then signs in and picks one of their own Agents.
`/unbind` releases the chat.
A group message reaches the Agent when it mentions the bot or replies to one of its posts; in a direct chat every message does.
`/ambient on` and `/ambient off`, for chat admins, turn ambient mode on and off.
A platform notice that reaches nobody in Slack goes to each private chat the owner bound to one of their Agents.

## Guarantees

- Anyone the messenger admits to a bound conversation can drive its Agent; the binding is the consent.
- No turn resolves a sender's platform identity, and an identity link never admits a turn.
- An Agent posts in Slack only to conversations bound to it, apart from answering the turn in front of it and a post its owner approved ([slack-outbound-reach](slack-outbound-reach.md)).
- A conversation holds an Agent at most once, and a Telegram chat holds one Agent.
- Releasing the default never promotes another Agent.
- An Agent's own post never starts a turn for that Agent.
- Ambient mode and channel history are off until someone turns them on, and every change is security-logged.
- A Slack call always acts for a named workspace, never a guessed one.
- A UI or CLI connect binds only a conversation the person shares with the bot.
- A whisper carries no more trust than an open message, and its session is open to the owner.
- A log line, a security event and a page say fixed text and a recognized code, never the messenger's words.

## Related

- [channel-turns](channel-turns.md): a message becoming a turn, and the tools an agent answers with.
- [channel-cards](channel-cards.md): Block Kit cards on an Agent's posts.
- [slack](slack.md): owned threads, history, edits, commands, the DM Bridge and Slack guarantees.
- [slack-owner-requests](slack-owner-requests.md): an owner answering held requests in Slack.
- [connections](connections.md): Slack as a Connection, which a channel does not need.
- [persistence](persistence.md): where bindings and links are stored.
