# Slack Home tab

Last verified: 2026-12-17

The app's **Home tab** is the platform's own page inside Slack, drawn for one person at a time.
It is never a conversation: no Agent writes it, and opening it starts no turn.
It shows who the person is in this workspace and where in the web app the rest is done.
The same page holds the web addresses a Slack answer links.

## How it works

### The page

Slack reports every open of the tab, with the direct message it was opened from, and the platform draws the page for that person then.
A person this workspace has no link for gets a welcome and a **Get started** button.
That is the same sign-in their DM offers ([assistant](assistant.md)), minted for their own DM, so the page adds no second way in.

A linked person gets their agents, each a line naming it and linking its page in the web app.
Below the list come the getting-started steps, then links to Settings and to Settings › Connections.
The list names at most twenty agents, and then a line that points at the agent list in the web app.
A linked person whose DM in this workspace has at least one Agent bound to it also gets **Disconnect**, behind Slack's own confirmation ([Disconnect](#disconnect)).

Which account the page shows is decided per workspace: the link that names this workspace, or a legacy link that recorded none only while the install serves exactly one workspace.
A link proven in another workspace is no evidence here, so it shows nobody's agents.
A read that cannot answer draws a page that claims nothing, because Slack keeps showing the last page it was given.
The one optional read is whether Disconnect may be offered: if that answer fails, the page loses the control and keeps the agent list.

Every name is escaped and every long row is cut, so an Agent's name can never become markup and a page never exceeds Slack's limits.
An install whose app has no Home tab answers the publish with `not_enabled`: the platform logs that once per workspace and draws nothing there.
So the Slack app's own setting is this page's off-switch, and the platform needs no feature flag of its own.

### Disconnect

**Disconnect** is the person's own undo of that DM, and the Home tab is the only place it exists.
It is offered only when the DM Slack named on the open holds at least one binding, so a client that names no conversation gets the page without it.
The click proves only which person pressed it in which workspace.
The account is the one this workspace's link names, and the DM is opened for that person.
It must be the 1:1 with them before anything is deleted.
Slack asks for confirmation first, in its own dialog.

One transaction then closes it, under the lock every writer of that person's Slack identity takes.
Every Agent's binding to that DM in this workspace is deleted, whatever owner made it.
So are the threads those Agents opened there, and this workspace's *active* records of that DM.
A record another command released stays, because that is an Agent's own veto and not the person's to undo here.
So the press closes this DM without refusing that Agent's whispers or its other conversations.
Only the clicker's link in this workspace goes, and in Enterprise Grid a DM the person also has in another workspace keeps that workspace's binding.
A small mark records that the person closed it, and no channel binding is touched.

The page is drawn again, as the welcome.
From then on the DM answers as a conversation nothing is connected to, which is the **Get started** reply a person gets there, within the limits below.
Every drawing that sits in that DM is redacted where it stands and forgotten as a destination, whoever its card belonged to, so it never gains new approval details afterwards.
The card stays open, so the request behind it still waits in the app and no later sweep reads the withdrawal as an unreachable owner.
An approval card or a `/dam` action from before lands nowhere, because the link it needs is gone.
Three paths could pair the person back by their mailbox: the silent pairing, the one-click proof and an explicit connect.
Each reads the mark, and each refuses while it stands.
A completed **Get started** bind of the assistant that was issued after the press deletes the mark, in the same transaction that writes its binding.
So the press stops the mailbox from pairing the person again, and their own later Get started is what makes that possible once more.
An explicit, authorized connect of an Agent to that DM afterwards is a separate decision, allowed by scope, and it leaves the mark as it is.

### Links into the web app

Slack cannot do everything the web app does, and some of it must never happen there.
A credential is entered, an API key is made, and the Terms of Use accepted, in the browser only.
So the Slack rules an Agent gets once per Session carry the web app's addresses, built by the server from the one base URL it knows ([slack](slack.md#slack-rules)).
The agent is guided with the pages for Connections, API keys and Settings, and with the shape of an Agent's own page.
It is told to link the page where a request is done, and never to ask for the secret.
That guidance is a rule of the skill; the platform enforces only that the addresses it hands out are its own, so an answer still names a page itself.
Nothing in that map is a credential, so an Agent needs no account of its own to send a person to the right page.
The `dam` skill says the same in its map of the web app, which is how an older Agent learns it.
The DM's hello links the same way: the Agent's own chat page, where its owner changes what it does.

## Guarantees

- The Home tab is drawn per person and never by an Agent, and opening it starts no turn; its one control makes the change below.
- The agents a linked person sees are the ones their own link in that workspace names.
- An app without a Home tab is refused, that refusal is logged once per workspace, and nothing is drawn there, so the Slack app's setting decides whether this page exists.
- A Slack answer is supplied the web app's own addresses, built by the server, so it never has to invent one.
- Disconnect deletes this workspace's bindings to that person's DM, its active records of that DM, the threads opened there, and the clicker's link in this workspace.
  Every channel binding, every other DM, another workspace's binding of the same DM and every record another command released stays, and a whisper thread keeps working.
- The destinations of the drawings in that DM are forgotten in the press's own transaction, and redacting Slack's own copy is best effort.
  The card rows stay open, so their requests keep waiting.

## Limits

- A turn already running when Disconnect is pressed may still post its answer once.
- A connect or a settings edit already running when Disconnect is pressed may still write its binding; pressing Disconnect again removes it.
  That repeat needs no link: the person's own mark is what it rests on.
- In Enterprise Grid, a DM that is also bound in another workspace keeps that binding, because the press clears only the workspace it was made in.
- An Agent bound to a channel the person is in may still send them a direct message, as a member of that channel.
  That does not reconnect their DM, and no message there reaches the DM's agents any more.
- A whisper belongs to the channel binding, so a whisper thread an Agent already opened keeps working.
- Disconnect stops automatic pairing by the mailbox; it does not forbid an explicit, authorized connect of an Agent to that DM afterwards.
- A person whose DM holds a binding but no link, and whose own press closed it, sees a cleanup control that repeats the press and never deletes a link.

## Related

- [slack](slack.md): the DM Bridge, and an Agent's behavior in Slack.
- [assistant](assistant.md): meeting the assistant in Slack.
- [channel-turns](channel-turns.md): what a turn is told.
