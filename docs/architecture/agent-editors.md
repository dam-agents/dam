# Agent editors

Last verified: 2026-12-07

An Agent has exactly one owner, who can name **Agent Editors**: other people who work on the Agent with them.
The Agent's **Editor List** holds them, and an Agent with at least one editor is a **Shared Agent**, shown as **Shared**.
An editor is not a second owner: the Agent keeps running on its owner's budget and connections.
A Channel Binding never makes an Agent shared; that is Shared Access ([channels](channels.md)).

## How it works

### What an editor may do

An editor changes the Agent's set-up much as its owner does.
That covers its settings, environment variables, Egress Rules, skills, schedules, chat forms, Environments and spend limits, and restarting, disabling, enabling and updating it.
An editor also uses its sessions as the owner does: they start and continue them, chat, and answer the approvals the Agent asks for in the chat.

What reaches the owner's credentials, or decides who can talk to the Agent, stays with the owner.
That covers its connections and providers, the credential injection switch, a Secret named by `secretRef`, its Channel Bindings and whispers, and its skill library.
Terminals and SSH stay with the owner too.
Only the owner changes the Editor List or deletes the Agent.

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

### Agent Permissions

What a person may do to an Agent is a fixed list of named **Agent Permissions**, such as `schedules`, `egressRules`, `connections` or `delete`.
One policy maps a role to its permissions: the owner holds every one, an editor a fixed set.
Every check, and every lock in the UI, asks for a permission rather than a role, so an owner could later choose the set.

Each agent-scoped procedure in the api-server declares the permission it needs.
An editor who holds it runs the procedure as if they were the Agent's owner, bound to that one Agent and named as the person acting.
The services then work as they do for the owner, on the owner's budget, connections and records.
An editor without the permission is refused as forbidden, never as not found.
The owner, an API key and a stranger keep their own context, so nothing changes for them.

Reading the Agent's set-up needs `view`, and so does reading the artifacts it published ([artifact library](artifact-library.md)).
Reading its connections gives an editor each granted connection's display fields, never a secret.
An approval adds the permission of what it lets through: `sessions` for a tool call, and `egressRules` for network access, a proposed rule or a web search ([web-search-control](web-search-control.md)).
A spend limit question stays with the owner, because continuing it raises the owner's own spending.

### Sessions

The agent proxies admit the owner, and an editor who holds the permission each socket needs.
The chat, the runtime's own calls and the browser stream need `sessions`; the terminal and SSH need `terminal`, which only the owner holds.
Every runtime call an editor may make maps to one permission, and a call not on the map stays with the owner.
A session is full access to the Agent's machine anyway, so the side panels give an editor nothing more.

Read state stays the owner's: an editor's view never marks a session seen ([home feed](home-feed.md)).
In Slack only the owner answers a request card, so editors answer in the web ([owner requests in Slack](slack-owner-requests.md)).

### Who did what

The owner and the editors work in the same Sessions, so a Session records who did what.
The chat relay writes the signed-in person into every prompt as its **Sender**, and into every answer to a tool call approval.
It replaces whatever the client wrote there, because only the relay knows who is signed in.
The runtime keeps each Sender, and the person who started the Session, in the Session's metadata ([sessions](sessions.md)).
A Sender keeps the email they had at the time, so a person removed later is still named.
Only a person is a Sender: a prompt the platform makes has none.

The chat marks a change of Sender with a divider that names the person, or "You".
A running turn, a queued prompt and a tool call's verdict name their person when it is not the viewer.
A Session that only one person wrote to looks as it always did.

When the Editor List changes or the Agent is deleted, every open socket of a removed editor is closed.
Live hints for the Agent reach its editors too, so it appears in or leaves their sidebar at once ([platform-topology](platform-topology.md)).

### In the web UI

The owner's sidebar marks a Shared Agent with a people icon, and the agent's **People** settings edit the list, under a warning of what an editor can see and do.
An editor finds the Agent under **Shared with me**, with a Shared badge and its owner's name.
In the sidebar's tree, a Shared Agent's group starts folded, and unfolding it wakes the Agent ([sidebar](sidebar.md#shared-agents-in-the-tree)).
Unfolded, it shows the editor's own pins and recent Sessions, with failed and working marks and no unread marks or counts.
Their page is the owner's, with every control they lack permission for hidden or disabled.
A section they hold no permission in, such as People, Connections or Channels, carries a lock and says whom to ask.

An editor's approval prompts name the owner and the Agent's other connections, since the platform cannot know which one a tool call will use.
Wherever the owner gives a Shared Agent a connection, they are reminded that its editors can use it with the owner's access.
When an editor loses access while the Agent is open, the page goes home and says so.

**Profiles** are the owner's, not the Agent's ([profiles](profiles.md)).
An editor may pick one of the owner's profiles for the Agent, but never saves, renames or deletes one, since the owner's other Agents use them too.

## Guarantees

- An Agent has one owner, and it always runs on that owner's budget and connections.
- Only a verified email from a sign-in matches an Editor List; no API key ever does.
- No access to an Agent reads exactly like an Agent that does not exist.
- An editor never sees a secret of the owner's connections.
- An editor reads only the artifacts the Shared Agent published, never the owner's other work.
- Only the owner changes the Editor List, deletes the Agent, opens a terminal or SSH, or continues a spend limit.
- Only the relay writes a Sender, and attribution never depends on the Agent being shared now.
- Every change of the list, every change an editor makes, every socket they open and every refusal is an audit record naming the editor and the owner ([logging](logging.md)).

## Known limits

- An expired connection stops the Agent until its owner fixes it.
- Editors have no CLI or API access to Shared Agents.
- An editor reads a Shared Agent's artifacts but does not change, share, upload or download them, and sees them outside the owner's folders.
- An editor's turns count toward the owner's own spend limits.
- An editor can delete any session of the Agent, the owner's included.
- Two people saving the whole Editor List at once: the last save wins.
- A new host an Environment asks for, and a spend limit that stops the Agent, file approvals on the owner's Home only.
- The owner is not told when an editor changes something; the audit trail names the editor.
- Matching depends on the identity provider marking emails verified.

## Related

- [channels](channels.md): Shared Access, which is not editing.
- [sessions](sessions.md): where a Session keeps its Senders.
- [home-feed](home-feed.md): why read state stays the owner's.
- [sidebar](sidebar.md): what an editor sees of a Shared Agent in the tree.
- [environments](environments.md): how an editor opens and shares Environments.
- [profiles](profiles.md): the owner's profiles an editor may pick.
- [logging](logging.md): the audit records.
