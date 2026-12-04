# Home feed

Last verified: 2026-12-04

Home answers one question: what has happened since you last looked, and what still needs you.
It is the first surface a user sees, and the only one that spans every Agent they own, including the ones that are asleep.
Two surfaces read it.
The sidebar's **Sessions** section lists the newest Sessions of every Agent.
The **approvals bell** lists what waits on the user's decision, and opens Approvals as a drawer over the page.

## How it works

### What Home reads

Three sources sit behind the feed, and they are deliberately different kinds of thing.

- **Approvals** live in a table of their own, because a decision is pending until someone makes it.
  The api-server owns them outright.
- **Live agent state** says which Agents are awake right now, from the same view of the fleet that feeds every other surface.
- **Sessions** come from the **attention record**: a per-owner, server-side account of the Sessions that have asked for attention.

An approval may be a tool approval, a network rule an Agent proposes, a held web search, a held MCP tool call, or a spend-limit question.
A tool approval's card offers only the choices the harness offered for that request.
The agent-runtime reports a request even when nobody has its Session open, so it is on Home as soon as the Agent asks.
When the request ends, the verdict the harness actually got settles the approval, and a request nobody answered in time expires it.

### The attention record

The record exists because an Agent cannot answer for itself while it sleeps.
Session state belongs to the Agent ([persistence](persistence.md#the-machine-disk)), so a hibernated Agent has nobody to ask.
Waking every Agent to render a list would defeat hibernation for the one surface a user opens most.

The record holds one row per Session, filed under the owner who should see it.
A row carries enough to render a card and to decide whether it is unread, such as when the Session was last active and last seen.

**The Agent remains the only source of truth for which Sessions exist.**
The record is a notification ledger, not a session store, and nothing reads it to decide whether a Session is real.
A missing row means only that nobody was told about that Session.
So the record is safe to rebuild or drop: dropping it costs a user their feed history, and the next capture refills it.

While an Agent is asleep or still waking, its own session list shows the record's rows as a **provisional** list.
It is replaced by the Agent's own list the moment the Agent answers.
Opening, renaming or deleting a provisional row asks the Agent, which still decides.

### The producer

One lease-elected watcher writes the record.
It watches the Sessions of every awake Agent in the install, not only the ones whose owner has a tab open.

A notice from an Agent carries no state: it means "this Agent's session list changed, re-read it" ([platform-topology](platform-topology.md)).
The watcher pulls the list, compares it with what it last wrote, and writes only the rows that differ.
The comparison runs both ways, so a Session the Agent no longer lists has its row removed.
A backstop reconcile bounds the loss when a notice is missed.
A watch that ends is held again after a growing delay, so an Agent that stopped sending notices is watched again.
A watch whose socket fails to open also ends, and its connection is closed.
The client library keeps every failed reconnect in memory until a connect succeeds, so an unreachable runtime would grow the lease holder without bound.
A capture that loses its watch writes nothing more, so a released watcher cannot overwrite the one that replaced it.
When it writes, it sends the owner's open tabs an invalidation hint, and they re-read.

### The sidebar

The sidebar has one list of Sessions and two views of it.
In **All agents**, the default, the Agents section lists every Agent and the Sessions section lists the record's rows for every Agent the user owns.
A click on an Agent opens its **agent view**: the Sessions section lists only that Agent's own list, and opening the view wakes a sleeping Agent.

The Agents are in one manual order the user sets, kept per user on the server.
**Shared with me** lists the Shared Agents of an [Agent Editor](agent-editors.md), whose Sessions show only in their agent view.

Sessions are listed by last activity, newest first.
A row shows its title in bold while it is unread, and a dot while an approval waits on the user.

A user can **pin** a Session to keep it in reach, in a Pinned section above the list.
Pins are kept per user on the server.
A pinned row comes from the record, so it needs no call to a sleeping Agent.

### The bell's other cards

Beside approvals, the bell shows cards the api-server computes on every read, so none of them wakes a sleeping Agent.
A dismissal hides a card for that owner on every device, and is dropped once the card's cause is gone.

#### Default-model notices

The bell lists an unattended Agent on the Model Router whose saved default stops or moves its runs ([harness configuration](harness-config.md)).
That is an Agent with no model provider to run on, or one whose default names a provider it no longer holds.
Only an Agent with an enabled Schedule or a bound Slack or Telegram channel is listed, since only unattended work fails without anyone seeing it.
Setting a default clears the notice with no write of its own.

#### Outage alerts

The bell lists the owner's [outage alerts](provider-status.md#outage-alerts): a provider outage that failed their unattended work, with each Agent, what failed, and a way to switch provider.
An outage that touched none of the owner's work shows no card.

#### Sub-agent questions

The bell lists the questions the owner's sub-agents [wait on](invocations.md#asking-the-owner), one card per Agent they work for.
The card does not take an answer: each question opens the Session that started the sub-agent, whose input takes it.

#### Cost review offer

The bell offers a cost review of the owner's Agents that run on their own and spend enough to be worth a look.
An Agent that costs its owner nothing is never offered.
Accepting opens a cost review Session on the Agent, which recommends and changes nothing.
Only the owner sees the card.

#### Security check alert

The bell shows what the assistant's last [security check](assistant.md#the-security-check) found, while that report names a problem.
The card opens the Session of the check's latest run, where the assistant already described each problem and offers to fix it.
Nothing is fixed from the card.

### Seen, unread and dismissed

Unread is derived, never stored as a flag.
A Session is unread when its last activity is newer than the point it was last seen.
Both are watermarks, so nothing has to be marked read as a side effect of looking at a list.

The seen watermark is the Agent's.
The agent-runtime stamps it while a viewer is attached to a Session, and machine-driven channels do not count as viewers.
The watcher copies it into the record, so a sleeping Agent can still answer.
Dismissal is the user's own watermark, stored per user.

A terminal Session admits one viewer at a time, so either a client is attached or none is.
Output a terminal prints while it is torn down, such as a repaint after the viewer leaves, counts as no activity.
Otherwise closing a terminal would mark it unread.

### Lifetime

Rows follow their Agent: deleting an Agent removes them through the same cleanup list every agent-scoped record uses ([persistence](persistence.md#lifetime)).
A periodic job trims old rows, so the feed's cost tracks recent activity, and it keeps the row of a pinned Session.
The owner is stored as their real identity, not a pseudonym, because the feed names a person's own Sessions back to them.

## Guarantees

- The Agent decides which Sessions exist; the record, the order and the pins never do.
- Home's cards never wake a sleeping Agent.
- Dismissing an approval hides it from the bell without resolving it, marking anything read, or touching running work.
- Read state is per Session and the owner's: an Agent Editor reading a Session leaves it unread for the owner.
- An Agent Editor gets no Home feed items or unread marks for a Shared Agent.
- Dropping the attention record loses feed history and nothing else.
- The record has one writer at a time.

## Limits

The producer is a single lease holder, so its ceiling is the number of Agents awake at once, not the number of Agents.
Hibernation keeps that far below the install's size.
Two ways out exist if the ceiling is reached, and neither has been needed.
Sharding the lease keeps one writer per row and stays within the design.
Turning the Agent's session report into a push would make cost track events, but changes what the Agent is responsible for.

## Related

- [sessions](sessions.md): what a Session is, inside the machine.
- [tool-approval](tool-approval.md): where tool approvals come from.
- [security-and-credentials](security-and-credentials.md): network approvals.
- [agent-editors](agent-editors.md): Shared Agents and Agent Permissions.
- [getting-started](getting-started.md): the checklist in the sidebar footer.
