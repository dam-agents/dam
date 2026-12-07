# Agent editors

Last verified: 2026-12-11

An Agent has exactly one owner, who can name **Agent Editors**: other people who work on the Agent with them.
The Agent's **Editor List** holds them, and an Agent with at least one editor is a **Shared Agent**, shown as **Shared**.
An editor is not a second owner: the Agent keeps running on its owner's budget and connections.
A Channel Binding never makes an Agent shared; that is Shared Access ([channels](channels.md)).

## How it works

### What an editor may do

An editor has the `editor` role on the Agent ([access](access.md)), and works with the Agent as its owner does.
They chat, start and continue its sessions, and answer the tool calls it asks to approve in the chat.
They change the files in its home, start, stop, restart and update it, and answer and stop its sub-agents.
They manage its schedules, skills, artifacts, chat forms and Apps, read the rest of it, and may take themselves off the Editor List.
They publish a skill it made as a pull request, as the Agent itself may.
They make, rename and delete its [sub-agents](sub-agents.md), and are editors of each.

What changes what the Agent holds, or who can reach it, stays with the owner.
That covers its name and deletion, its connections and credential injection, its network rules and network approvals, and its Channel Bindings.
Its Editor List, App members, settings, environment variables and spend limits stay with the owner too.
An editor who chats makes the Agent act with everything its owner gave it, so naming an editor trusts them with that.

### The Editor List

The list holds email addresses, not user ids, because a listed person may never have signed in.
The owner replaces the whole list at once, and the owner's own email is refused.
The list is deleted with its Agent ([persistence](persistence.md)).

A person matches the list only by a **verified** email from their sign-in.
An unverified email, and every API key, matches nothing.
So editors reach a Shared Agent only in the web UI, never through the CLI or an API key.

No role on an Agent reads exactly like an Agent that does not exist.
The web UI lists the caller's own agents and the ones shared with them, each with the caller's role, the owner's name and what the caller may do.

### An Agent that acts as its owner

An Agent that holds the [DAM Connection](grant-scopes.md#the-dam-connection) as its owner is never shared.
Every editor could make it act as the owner on everything the owner holds, far beyond this one Agent.
So the platform refuses an Editor List that names anyone for such an Agent; taking every editor off is always allowed.
It also refuses to make an Agent that has editors act as its owner, on every path that would.
Both writes hold the Agent's grant lock and read the other's state under it, so two changes at once cannot both pass.
The access decision is the second wall: a name on the Editor List of such an Agent gives no `editor` role ([access](access.md)).
An Agent that acts as itself is shared as before.

The release that brought this rule took the editors off every Agent that was both, and recorded each removal.
The Agent's People page names whom it took off and when.
It says why the Agent cannot be shared, and how to share it: make it act as itself first.

### What an editor's change runs on

An editor's change runs in the owner's account, bound to that one Agent, and names the editor as the person acting.
A schedule an editor makes then fires as the owner's schedules do, on the owner's budget and connections.

### Sessions

The agent proxies admit whoever holds the permission each socket needs ([access](access.md)).
The chat, the runtime's own calls and the browser stream need `sessions:manage`, which an editor holds.
`dam chat` is a chat too, so an editor may use it.
A runtime call the server does not list, such as a skill write, needs `terminal:manage`, which only the owner holds.
A session is full access to the Agent's machine anyway, so the side panels give an editor nothing more.
Read state stays the owner's: only the owner's view marks a session seen ([home feed](home-feed.md)).

### Who did what

A Session records who did what, for whenever more than one person may write to it.
The chat relay writes the signed-in person into every prompt as its **Sender**, and into every answer to a tool call approval.
It replaces whatever the client wrote there, because only the relay knows who is signed in.
The runtime keeps each Sender, and the person who started the Session, in the Session's metadata ([sessions](sessions.md)).
A Sender keeps the email they had at the time, so a person removed later is still named.
Only a person, or the parent of a [sub-agent](sub-agents.md#who-may-do-what), is a Sender: a prompt the platform makes has none.

The relay also records whom each Agent acts for right now in each of its Sessions, for the tool-access policy ([tool-access](tool-access.md#the-people-the-agent-acts-for)).
A prompt the relay stamps opens a turn for its Sender, a steer, queue edit or rewrite adds its Sender to the open turns of its Session, and the prompt's response closes the turn.
A turn whose end the relay never sees expires after 15 minutes.
Each person is recorded with their Keycloak username and the realm roles of the sign-in that opened the socket.
The record is kept per Session, so a tool call is decided for the people of the Session that made it, which the call names by the Session token the api-server signed for it, and per api-server replica, in memory.

The chat marks a change of Sender with a divider that names the person, or "You".
A parent is named by its name, or "An agent" to a viewer who does not list it.
A running turn, a queued prompt and a tool call's verdict name their person when it is not the viewer.
A Session that only one person wrote to looks as it always did.

When the Editor List changes or the Agent is deleted, every open socket to the Agent is decided again at once, and one no longer allowed is closed.
Live hints for the Agent reach its editors too, so it appears in or leaves their sidebar at once ([platform-topology](platform-topology.md)).

### In the web UI

The owner's sidebar marks a Shared Agent with a people icon.
The agent's **People** settings show who can do what with the Agent, as one ladder from most to least.
Its rows are the owner, the editors, the Agent itself, and anyone who can put text in front of it.
The owner edits the list in the editors' row, beside what an editor can read and do, environment variables included.
The owner's view names the connections a chat or a schedule works with, and warns when the Agent acts as its owner on this install.
Such an Agent offers no way to add an editor, and says why.
An editor reads the same ladder in general terms.
An editor finds the Agent under **Shared with me**, with a Shared badge and its owner's name.
In the sidebar's tree, a Shared Agent's group starts folded, and unfolding it wakes the Agent ([sidebar](sidebar.md#shared-agents-in-the-tree)).
Unfolded, it shows the editor's own pins and recent Sessions, with failed and working marks and no unread marks or counts.
Their page is the owner's, with every control they lack permission for hidden or disabled.
A section they hold no permission in, such as People, Connections or Channels, carries a lock and says whom to ask.
When an editor loses access while the Agent is open, the page goes home and says so.

## Guarantees

- An Agent has one owner, and it always runs on that owner's budget and connections.
- Only a verified email from a sign-in matches an Editor List; no API key ever does.
- No role on an Agent reads exactly like an Agent that does not exist.
- An editor never changes what the Agent holds or who can reach it, and never sees a secret of the owner's connections.
- Only the owner changes the Editor List, deletes the Agent, or changes its settings.
- An Agent that acts as its owner on this install has no editor, and no write makes an Agent both shared and acting as its owner.
- Only the relay writes a Sender, and attribution never depends on the Agent being shared now.
- Every change of the list, every change an editor makes and every refusal is an audit record naming the editor and the owner ([logging](logging.md)).

## Known limits

- Editors have no CLI or API access to Shared Agents.
- An editor's turns and schedules count toward the owner's own spend limits.
- An editor can delete any session of the Agent, the owner's included.
- A network approval, and a spend limit that stops the Agent, wait for the owner.
- Two people saving the whole Editor List at once: the last save wins.
- The owner is not told when an editor changes something; the audit trail names the editor.
- Matching depends on the identity provider marking emails verified.
- A Slack or Telegram channel where other people talk to an Agent that acts as its owner is not refused yet.

## Related

- [channels](channels.md): Shared Access, which is not editing.
- [sessions](sessions.md): where a Session keeps its Senders.
- [home-feed](home-feed.md): why read state stays the owner's.
- [sidebar](sidebar.md): what an editor sees of a Shared Agent in the tree.
- [access](access.md): roles, permissions and the one decision.
- [Apps](apps.md): how an editor opens the Agent's Apps.
- [logging](logging.md): the audit records.
