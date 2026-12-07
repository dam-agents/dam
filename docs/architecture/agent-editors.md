# Agent editors

Last verified: 2026-12-07

An Agent has exactly one owner, who can name **Agent Editors**: other people who work on the Agent with them.
The Agent's **Editor List** holds them, and an Agent with at least one editor is a **Shared Agent**, shown as **Shared**.
An editor is not a second owner: the Agent keeps running on its owner's budget and connections.
A Channel Binding never makes an Agent shared; that is Shared Access ([channels](channels.md)).

## How it works

### What an editor may do

An editor has the `editor` role on the Agent ([access](access.md)).
It lets them read the Agent's page, manage its schedules, and take themselves off the Editor List.
Everything else stays with the owner: the Agent's set-up, its sessions and chat, its approvals, connections, Channel Bindings, terminals and SSH.
Only the owner changes the Editor List or deletes the Agent.

### The Editor List

The list holds email addresses, not user ids, because a listed person may never have signed in.
The owner replaces the whole list at once, and the owner's own email is refused.
The list is deleted with its Agent ([persistence](persistence.md)).

A person matches the list only by a **verified** email from their sign-in.
An unverified email, and every API key, matches nothing.
So editors reach a Shared Agent only in the web UI, never through the CLI or an API key.

No role on an Agent reads exactly like an Agent that does not exist.
The web UI lists the caller's own agents and the ones shared with them, each with the caller's role, the owner's name and what the caller may do.

### Schedules

An editor's schedule change runs in the owner's account, bound to that one Agent, and names the editor as the person acting.
The schedule then fires as the owner's schedules do, on the owner's budget and connections.

### Who did what

A Session records who did what, for whenever more than one person may write to it.
The chat relay writes the signed-in person into every prompt as its **Sender**, and into every answer to a tool call approval.
It replaces whatever the client wrote there, because only the relay knows who is signed in.
The runtime keeps each Sender, and the person who started the Session, in the Session's metadata ([sessions](sessions.md)).
A Sender keeps the email they had at the time, so a person removed later is still named.
Only a person is a Sender: a prompt the platform makes has none.

The chat marks a change of Sender with a divider that names the person, or "You".
A running turn, a queued prompt and a tool call's verdict name their person when it is not the viewer.
A Session that only one person wrote to looks as it always did.

Live hints for the Agent reach its editors too, so it appears in or leaves their sidebar at once ([platform-topology](platform-topology.md)).

### In the web UI

The owner's sidebar marks a Shared Agent with a people icon, and the agent's **People** settings edit the list, under a warning of what an editor can see and do.
An editor finds the Agent under **Shared with me**, with a Shared badge and its owner's name.
Their page is the owner's, with every control they lack permission for hidden or disabled.
Every section but Schedules carries a lock and says whom to ask.
When an editor loses access while the Agent is open, the page goes home and says so.

## Guarantees

- An Agent has one owner, and it always runs on that owner's budget and connections.
- Only a verified email from a sign-in matches an Editor List; no API key ever does.
- No role on an Agent reads exactly like an Agent that does not exist.
- An editor never changes the Agent's set-up, uses its sessions, or sees a secret of the owner's connections.
- Only the owner changes the Editor List or deletes the Agent.
- Only the relay writes a Sender, and attribution never depends on the Agent being shared now.
- Every change of the list, every change an editor makes and every refusal is an audit record naming the editor and the owner ([logging](logging.md)).

## Known limits

- Editors have no CLI or API access to Shared Agents.
- A schedule an editor makes runs on the owner's spend limits.
- Two people saving the whole Editor List at once: the last save wins.
- The owner is not told when an editor changes something; the audit trail names the editor.
- Matching depends on the identity provider marking emails verified.

## Related

- [channels](channels.md): Shared Access, which is not editing.
- [sessions](sessions.md): where a Session keeps its Senders.
- [home-feed](home-feed.md): why read state stays the owner's.
- [access](access.md): roles, permissions and the one decision.
- [environments](environments.md): how an editor opens the Agent's Environments.
- [logging](logging.md): the audit records.
