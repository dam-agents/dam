# Sidebar

Last verified: 2026-12-07

The **sidebar** is the web UI's left nav: the destinations, then the user's Agents and their Sessions.
It shows one of two navs.
Today's nav lists Agents and Sessions in separate sections.
The **tree**, behind an Internal Feature, shows each Agent as a group of its own Sessions.
Both read the [attention record](home-feed.md#the-attention-record), so they show a sleeping Agent's Sessions without waking it.

## How it works

### One switch, two navs

The `nav-tree` [Internal Feature](features.md) decides which nav the sidebar shows, for each user.
Off, the default, the sidebar shows today's nav.
On, the tree takes the place of the Agents, Shared with me and Sessions sections.
The collapsed sidebar's flyout and the mobile drawer follow the same switch.
Until the switch is read on a page load, the browser uses the last value it read for the same user, so a user with the tree on sees no flash of today's nav.
The server's value wins once it arrives.

### Today's nav

The sidebar has one list of Sessions and two views of it.
In **All agents**, the default, the Agents section lists every Agent and the Sessions section lists the record's rows for every Agent the user owns.
A click on an Agent opens its **agent view**: the Sessions section lists only that Agent's own list, and opening the view wakes a sleeping Agent.

The Agents are in one manual order the user sets, kept per user on the server.
**Shared with me** lists the Shared Agents of an [Agent Editor](agent-editors.md), whose Sessions show only in their agent view.

Sessions are listed by last activity, newest first.
A row shows its title in bold while it is unread, and a dot while an approval waits on the user.

### Pins

A user can **pin** a Session to keep it in reach.
Pins are kept per user on the server, up to a fixed number for each user.
A pinned row comes from the record, so it needs no call to a sleeping Agent.

Each pin has a place among the user's pins of the same Agent.
A new pin goes last, and the user can change the order inside one Agent.
Today's nav shows the pins in a Pinned section above the list.
The tree shows each Agent's pins at the top of its group, in the user's order.

### The tree

The tree has one **group** for each Agent the user owns, in the user's manual order of Agents.
Above the groups, the **Agents** label offers Create agent.
A group's header holds the Agent's avatar and name, a + that starts a new Session, and the Agent's actions.
An owned Agent with editors also shows the people icon, which opens its People settings; a Shared Agent's header has none, as in today's nav.
A click on the name folds or unfolds the group.

An unfolded group shows three parts:

1. The pinned Sessions, in the user's order.
   The user drags a pinned row, or moves it with Alt+Up and Alt+Down, only among the pins of the same Agent.
2. The **recent rows**: the Sessions where the user sent a prompt, newest prompt first, at most three, pinned ones left out.
   The type does not matter: a Slack or scheduled Session shows once the user replies in it, and never before.
   The open Session shows as an extra row when it is neither pinned nor recent.
3. The **"N more" line**: how many of the Agent's other Sessions the group does not show, and how many of those are unread or failed.
   It shows dots while any of them works and the Agent runs, and it shows also at "0 more", since it opens the rest.

While the tree reads its rows, placeholders hold their place.
When the read fails, each group says so in place of its rows and offers a retry, so a group that failed never looks like a group with no Sessions.

A row is one line: its mark, its title and a ⋯ menu.
The state and the time show on hover, to the right of the row, so they never cover the row's ⋯ menu.
The menu offers Pin or Unpin, Rename, Export telemetry where the install has telemetry, and Delete.

### Marks and counts

A row has one of four states, shown in this order: **failed**, working, unread and read.
Failed means the Session's last turn ended with an error ([sessions](sessions.md#failed-turns)).
The mark stays when the user opens the Session, and clears when the next turn starts.
Working shows only while the Agent runs, and the open Session is never unread.
A read row shows no mark.

The counts on the "N more" line count unread and failed only for Sessions the user wrote in.
A failed Session stops counting once the user has seen it since it failed, while its mark stays.
Working counts every Session, whatever its type.

A folded group shows one line instead of its rows: the pinned count, then how many are unread, failed or working.
The line adds up the marks of the pinned and recent rows, and the unread and failed behind the "N more" line.
The Agent's avatar looks the same folded and unfolded.
When an alert is scrolled out of sight, a pill at that edge says how many there are and scrolls to the nearest.
An alert is an owned Agent's pinned or recent row that a folded group would count as unread or failed, or a folded group with unread or failed Sessions.
A failed Session the user has seen since it failed is no alert, and neither is any row of a Shared Agent.

Which groups are folded is a browser preference, kept for each user and each Agent.
A group with no rows has nothing to fold.
In the collapsed sidebar, one **Agents** flyout holds the whole tree.
Its dot shows while any owned Agent has unread or failed Sessions, counted as for a folded group.

### Nothing moves by itself

The order of the rows follows only what the user does: the pins and their order, and the user's own prompts.
An Agent's turn changes a mark or a count, never the order.
The api-server computes each owned Agent's recent rows and counts from the user's whole record in one read.
It uses the record's two facts for this: whether a Session failed, and when its owner last sent a prompt in it.

### The "more" list

The "N more" line opens the Agent's **"more" list** beside the sidebar, one list at a time.
It reads the Agent's own session list, so the Agent wakes while it is open.
The list shows the Sessions the group does not show: the working ones first, then the rest by newest activity.
That order is fixed when the list opens, so a change of state moves no row.
Sessions that arrive later wait behind an "N new" button.
The runs of one Schedule fold into one row when the list holds two or more of them.

A search by name asks the Agent for the Sessions whose title contains the text, in any case.
The results are one list, newest first, and include the pinned and recent Sessions.

### Shared Agents in the tree

The tree's **Shared with me** section has one group for each Shared Agent, sorted by name.
A Shared Agent's group starts folded, with no counts.
Unfolding it reads the Agent's own session list, which wakes the Agent.

Unfolded, it shows the Agent Editor's own pins, which they reorder as on their own Agents.
A pin whose Session is not in the part of the Agent's list read so far stays hidden until that part is read, as in today's nav.
Then it shows the editor's own recent rows, by the editor's last prompt, and a "More" line with no counts.
Its rows show failed and working marks, and never unread, since an Agent Editor has no read state on a Shared Agent ([home feed](home-feed.md#seen-unread-and-dismissed)).

Which Shared Agents are unfolded is kept in the page's memory only.
A reload folds them all again, so a reload never wakes a Shared Agent.
A disabled Agent, or one the editor may not use Sessions on, does not unfold: its name opens its chat or its settings.

### What wakes an Agent

Showing the tree wakes no Agent.
The open Session's extra row reads the Agent's own list only while the Agent is awake.
Opening a "more" list and unfolding a Shared Agent wake the Agent.
A row's Rename and Delete wake a sleeping Agent and run once it answers, as they do in today's nav.
Opening or starting a Session wakes its Agent, as it does anywhere.

## Guarantees

- With the tree off, the sidebar shows today's nav.
- Showing the tree wakes no Agent; only an open "more" list, an unfolded Shared Agent, a row's Rename or Delete, or opening a Session does.
- An Agent's turn changes a mark or a count in the tree, never the order of its rows.
- Recent rows follow the user's own last prompt, never anyone else's activity.
- Pins keep the user's order inside each Agent, and a new pin goes last.
- An Agent Editor sees no unread mark or count for a Shared Agent.
- A reload never wakes a Shared Agent.
- The Agent decides which Sessions exist; the record, the order and the pins never do.

## Related

- [home-feed](home-feed.md): the attention record, and how unread is derived.
- [sessions](sessions.md): when a Session is failed, and each person's last prompt.
- [agent-editors](agent-editors.md): Shared Agents and what an editor may do.
- [features](features.md): how an Internal Feature is turned on.
- [agent-lifecycle](agent-lifecycle.md): what waking an Agent costs.
