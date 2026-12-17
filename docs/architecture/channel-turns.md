# Channel turns

Last verified: 2026-12-17

A **channel turn** is a message in a bound Slack or Telegram conversation becoming a turn of one of the Agent's Sessions.
The channel worker relays the message over ACP, and the agent answers by calling a tool, never with plain text.
This page covers the relay, the tools an agent answers with, and how the platform rescues an answer the agent never sent.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/channel-turns-inbound.dark.svg">
  <img src="../diagrams/channel-turns-inbound.light.svg" alt="The messenger delivers a message to the channel worker, which checks the binding, resumes or opens a session over ACP, and the agent answers with a tool call that the worker posts">
</picture>

## How it works

### From message to turn

1. The worker checks the binding and its gates.
   The binding owner must have accepted the Terms of Use, and an Agent at a [spend limit or the Spend Ceiling](spend-limits.md#unattended-work) starts no turn and is not woken.
   No sender identity is resolved.
2. The worker lists the Agent's sessions over ACP and resumes the one that holds this conversation.
   A resume that fails falls back to a fresh session with the conversation's history.
3. A fresh session runs on the profile the binding names, else the Agent's channel default ([harness-config](harness-config.md)).
   A resumed session keeps the settings it already runs on.
4. Sending the prompt wakes a sleeping Agent, on the same path the web UI uses ([agent-lifecycle](agent-lifecycle.md)).
   A failed wake answers in plain words, never with an internal error.
5. The prompt carries a **turn contract** with this turn's values, such as the thread to answer in and the Agent's owner.
   Slack's rules for them come once per Session ([slack](slack.md#slack-rules)), Telegram's with a fresh session's contract.
6. The agent calls `reply` or another tool, and the worker posts it.
   Text the agent writes outside a tool call is discarded.

A Slack session key pairs the conversation with the thread, because a thread id is unique only inside its conversation.
A Telegram session key is the chat, with its forum topic where there is one.
A picture becomes prompt content where the harness can read it; any other file lands in the agent's workspace.

### Bursts, queues and steering

Messages for one conversation gather behind a short quiet period, and one turn carries them all.
A message that arrives while a turn runs is **steered** into that turn where the harness can take one ([sessions](sessions.md#prompt-delivery)).
Otherwise it becomes the next turn, never a second turn racing the first.
Messages with attachments, and read-along messages, are never steered.

On Slack a conversation is a thread.
A top-level mention opens a thread of its own, so a second top-level mention is a second conversation.
A tagged reply in a thread joins the turn answering there; an untagged reply reaches the Agent only on an ambient binding or in an owned thread.
A reply in a thread supersedes the Agent's turn on the thread's opening message in another session, such as the channel's read-along session.
In a 1:1 DM, top-level messages from one sender merge into one turn.

### What the agent is shown

A session first sees a conversation's history on its first turn there.
A thread's history is its opening message and its newest replies.
A channel's history is the stream outside threads, framed as background to read rather than answer.
That stream leaves out thread replies, so a line that opened a thread carries its reply count and a handle to read it.

On Slack a resumed session is also caught up on what arrived since its own last turn, marked as unseen.
The boundary moves only with a delivered turn, so a failed turn's messages come back in the next one.

History names each author.
One bot posts for every Agent, so the worker reads the Agent from each post's Agent Footer, and names it by its current name.

### Permission prompts

A harness that stops to ask before a tool call asks somebody who is not there.
So the relay answers no, and the turn goes on with that one call denied.
On an addressed Slack turn of an owner who gets [owner requests in Slack](slack-owner-requests.md#harness-prompts), the prompt waits for the owner instead.
A question about the platform's own MCP tools is answered allow-once, so the reply tool survives a mode that asks.
The relay goes by the tool's canonical name, never its display title, which a prompt injection could fake.
What an Agent may do on a channel turn is otherwise what its [tool approval](tool-approval.md) allows without asking.

### Working status and Stop

On a mention or DM turn, Slack shows a working status: thinking, the current tool, or waking.
The status carries Slack's Stop button, which cancels the turn the same way the web UI does.
Only a person whose message the turn carries, or the Agent's owner, may stop it.
Ambient turns show no status, because nobody summoned the Agent.

### The turn watch

A relayed turn has no time limit.
The relay watches for life, not length: when frames go quiet, it asks `agent-runtime` whether the turn still runs.
It abandons the relay only when the connection is lost or the runtime reports the turn gone.
The harness runs on, and its late reply still lands.

An abandoned turn goes to the **recovery watch**, which waits for a positive sign that the work is over.
A turn that ended having posted, reacted, declined or handed off nothing has left its answer undelivered.
On an addressed Slack turn, the platform then **nudges** the session once, and the agent posts its own answer or declines.
The nudge never writes the answer itself, and an agent still silent after it is left alone.
Ambient turns are never nudged, and Telegram turns get the failure notice alone.
A failed addressed turn is answered in plain words keyed to its cause, such as a provider outage or a spend limit.

Every relayed turn is announced on the event bus, with a failure reason when it failed ([usage-tracking](usage-tracking.md)).

### Tools the agent answers with

The harness calls tools on the api-server's per-Agent MCP endpoint, which hands each post to the right worker.
The mesh admits each Agent's identity to its own path alone, so one Agent cannot post as another.

- **Disposing of a turn:** `reply`, `react`, `hand_off_to_agent`, and `no_reply_needed` for a deliberate silence.
  A hand-off gives the message to another Agent in the same conversation, and a handed-on message cannot be handed on again.
- **Posting from any session:** `post` for a new top-level post, and `start_thread`, whose replies come back to the Session that started it ([slack](slack.md#owned-threads)).
- **Reading:** `describe_channel`, `describe_channel_users`, `read_thread`, `fetch_message_attachment`, `describe_message_reactions` and `get_message_link`, on Slack only.
  `read_thread` reads only threads the Agent's recent turns ran in or were shown.

Every session of a connected Agent can post, interactive and scheduled alike.
When a call does not name its thread and two turns run at once, the worker refuses rather than guess.
An in-app artifact link in a post becomes the artifact's share URL, and a private artifact's link is refused.

On Slack an Agent posts only into conversations bound to it, and answers the turn in front of it in its own channel.
Elsewhere, a post waits for the owner's approval ([slack-outbound-reach](slack-outbound-reach.md)).
It may open a DM only with its owner, the person in a bound 1:1 DM, or a member of a bound channel.
On Telegram it posts only to the chats bound to it.

### The Agent Footer

Every post the bot makes ends with an **Agent Footer**: a link to the Agent's [Public Agent Page](public-agent-page.md), carrying the Agent id and, on a reply, the session.
The URL is the wire format: the platform reads the Agent and session back from it.
Nothing parses the label, so a reworded label never unnames an Agent in history.

An Agent's owner deletes one of its posts with `/dam delete <message link>`, confirmed in a Slack dialog.
The platform reads the footer back to check the post is the Agent's, deletes the text and its files, and tells the reply's session.

### Threading model

A plain `post` is one-way.
A reply to it is routed by that conversation's own bindings, so it may reach another Agent, or nobody.
A thread started with `start_thread` is **owned** instead, and its replies return to its Session.
On Telegram an Agent posts into the chat or forum topic the message came from.

## Guarantees

- Only a tool call reaches a messenger; the platform never posts the agent's plain text or writes its answers.
- A channel turn resolves no sender identity, and the owner's messages carry no extra authority.
- One conversation runs one turn at a time; a message is steered or queued, never run twice.
- A relayed turn has no time limit; it is abandoned only on a lost connection or a turn the runtime reports gone.
- An addressed Slack turn left undelivered is nudged at most once.
- The relay never picks an approval for the harness, apart from allow-once on the platform's own tools.
- The worker never guesses a reply's target; an ambiguous call is refused.
- Attribution in history reads the footer's URL, never its label.
- Only the Agent's owner can delete its post.

## Related

- [channels](channels.md): bindings, shared access and ambient mode.
- [channel-cards](channel-cards.md): Block Kit cards on the posts these tools make.
- [slack](slack.md): owned threads, edits, channel history and the Slack guarantees.
- [slack-owner-requests](slack-owner-requests.md): held requests and harness prompts answered in Slack.
- [sessions](sessions.md): prompt delivery and steering inside the machine.
