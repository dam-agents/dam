# Agent editors

Last verified: 2026-12-07

An Agent has exactly one owner, who can name **Agent Editors**: other people who help with the Agent.
The Agent's **Editor List** holds them, and an Agent with at least one editor is a **Shared Agent**, shown as **Shared**.
An editor is not a second owner: the Agent keeps running on its owner's budget and connections.
A Channel Binding never makes an Agent shared; that is Shared Access ([channels](channels.md)).

## How it works

### What an editor may do

An editor holds key scopes, as every other caller does ([grant-scopes](grant-scopes.md#the-dam-connection)).
Every editor of every Agent holds the same list: the scopes the Agent's own key holds on its Agent.
Today that is `agent:read` and `schedules:manage`.
So an editor sees the Agent and who works on it, and creates, changes, runs and deletes its schedules.
The list is the same value in the code as the key's, so it grows only when the key's does.
A person the owner lets help therefore never holds less than the Agent itself.
An owner cannot yet give one Agent's editors more.

A schedule makes the Agent work.
So an editor can make the Agent act, with its connections and on its owner's spend limits, by scheduling a prompt.

Everything else on the Agent stays with the owner.
That covers its sessions and chat, settings, environment variables, Egress Rules, skills, connections, Channel Bindings, spend limits and approvals.
Terminals and SSH stay with the owner too.
Only the owner changes the Editor List, or disables, restarts or deletes the Agent.

An editor also opens every Environment of the Agent in the browser ([environments](environments.md)).
That comes from the Environment's own rule for who may open it, not from a scope.

### The Editor List

The list holds email addresses, not user ids, because a listed person may never have signed in.
The owner replaces the whole list at once, and the owner's own email is refused.
The list is deleted with its Agent ([persistence](persistence.md)).

A person matches the list only by a **verified** email from their sign-in.
An unverified email, and every API key, matches nothing.
So editors reach a Shared Agent only in the web UI, never through the CLI or an API key.

One check decides how a person stands to an Agent: **owner**, **editor**, or no access.
No access reads exactly like an Agent that does not exist.
The web UI lists the caller's own agents and the ones shared with them, each with the caller's role and the owner's name.
For an editor the answer also carries the scopes they hold.

### How a call is answered

Each procedure in the api-server that acts on one Agent declares the one scope it needs there, such as `schedules:manage`.
The declaration also says which Agent the input names, and the checks are built from it and from nothing else.
An editor's list is compared with that scope by the same comparison as every other caller's.
An editor whose list holds the scope runs the procedure as if they were the Agent's owner, bound to that one Agent and named as the person acting.
The services then work as they do for the owner, on the owner's budget, connections and records.
An editor whose list lacks the scope is refused as forbidden, never as not found.
An Agent key is refused every Agent but its own and that Agent's sub-agents by the same check.
The owner and a stranger keep their own context, so nothing changes for them.

Reading the Agent itself is the one call an editor makes as themselves.
Its answer names their role, their list and the owner.

An approval also needs the scope of what it lets through.
A tool call needs `sessions:manage`.
Network access, a proposed rule, a web search and a tool of an MCP connection need `egressRules:manage` ([web-search-control](web-search-control.md)).
A Slack post needs `channels:manage`.
A spend limit question stays with the owner, because continuing it raises the owner's own spending.
The list holds none of these scopes today, so an editor answers no approval.

### Sessions

The agent proxies admit the owner, and an editor whose list holds the scope each socket needs.
The chat, the runtime's own calls and the browser stream need `sessions:manage`; the terminal and SSH need `terminal:manage`.
Every runtime call maps to one scope, and a call not on the map stays with the owner.
The list holds neither scope today, so an editor opens no chat, browser stream, terminal or SSH.

Read state stays the owner's: nothing an editor does marks a session seen ([home feed](home-feed.md)).
In Slack only the owner answers a request card ([owner requests in Slack](slack-owner-requests.md)).

### Who did what

A Session records who did what.
The chat relay writes the signed-in person into every prompt as its **Sender**, and into every answer to a tool call approval.
It replaces whatever the client wrote there, because only the relay knows who is signed in.
The runtime keeps each Sender, and the person who started the Session, in the Session's metadata ([sessions](sessions.md)).
A Sender keeps the email they had at the time, so a person who wrote in a Session earlier is still named.
Only a person is a Sender: a prompt the platform makes, such as a schedule's, has none.

The chat marks a change of Sender with a divider that names the person, or "You".
A running turn, a queued prompt and a tool call's verdict name their person when it is not the viewer.
A Session that only one person wrote to looks as it always did.

When the Editor List changes or the Agent is deleted, every open socket of a removed editor is closed.
Live hints for the Agent reach its editors too, so it appears in or leaves their sidebar at once ([platform-topology](platform-topology.md)).

### In the web UI

The owner's sidebar marks a Shared Agent with a people icon, and the agent's **People** settings edit the list.
People shows who can do what with the Agent in four rows, from most to least.
They are the owner, the editors, the Agent itself, and anyone who can put text in front of it.
An editor finds the Agent under **Shared with me**, with a Shared badge and its owner's name.
Their page shows only the sections their list lets them read: General, People and Schedules today.
A section they can read but not change carries a lock and says whom to ask.

Wherever the owner gives a Shared Agent a connection, they are reminded that its editors can make the Agent use it.
When an editor loses access while the Agent is open, the page goes home and says so.

**Profiles** are the owner's, not the Agent's ([profiles](profiles.md)).
An editor never saves, renames or deletes one, whatever their list holds, since the owner's other Agents use them too.

## Guarantees

- An Agent has one owner, and it always runs on that owner's budget and connections.
- Only a verified email from a sign-in matches an Editor List; no API key ever does.
- No access to an Agent reads exactly like an Agent that does not exist.
- An editor holds exactly the list the Agent's own key holds on its Agent.
- An editor never sees a secret of the owner's connections.
- Only the owner changes the Editor List.
- Only the relay writes a Sender, and attribution never depends on the Agent being shared now.
- Every change of the list, every change an editor makes, every socket they open and every refusal is an audit record naming the editor and the owner ([logging](logging.md)).

## Known limits

- An expired connection stops the Agent until its owner fixes it.
- Editors have no CLI or API access to Shared Agents.
- A schedule an editor makes runs the Agent with its connections, on the owner's own spend limits.
- An owner cannot give one Agent's editors more than the list, or less.
- Two people saving the whole Editor List at once: the last save wins.
- A new host an Environment asks for, and a spend limit that stops the Agent, file approvals on the owner's Home only.
- The owner is not told when an editor changes something; the audit trail names the editor.
- Matching depends on the identity provider marking emails verified.

## Related

- [channels](channels.md): Shared Access, which is not editing.
- [grant-scopes](grant-scopes.md): the key scopes and the Agent's own key.
- [sessions](sessions.md): where a Session keeps its Senders.
- [home-feed](home-feed.md): why read state stays the owner's.
- [environments](environments.md): who may open an Environment.
- [profiles](profiles.md): the owner's profiles.
- [logging](logging.md): the audit records.
