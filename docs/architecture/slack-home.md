# Slack Home tab

Last verified: 2026-12-07

The app's **Home tab** is the platform's own page inside Slack, drawn for one person at a time.
It is never a conversation: no Agent writes it, and nothing there starts a turn.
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

Which account the page shows is decided per workspace: the link that names this workspace, or a legacy link that recorded none only while the install serves exactly one workspace.
A link proven in another workspace is no evidence here, so it shows nobody's agents.
A read that cannot answer draws a page that claims nothing, because Slack keeps showing the last page it was given.

Every name is escaped and every long row is cut, so an Agent's name can never become markup and a page never exceeds Slack's limits.
An install whose app has no Home tab answers the publish with `not_enabled`: the platform logs that once per workspace and draws nothing there.
So the Slack app's own setting is this page's off-switch, and the platform needs no feature flag of its own.

### Links into the web app

Slack cannot do everything the web app does, and some of it must never happen there.
A credential is entered, an API key is made, and the Terms of Use accepted, in the browser only.
So every Slack turn carries the web app's addresses, built by the server from the one base URL it knows ([channel-turns](channel-turns.md)).
The agent is guided with the pages for Connections, API keys and Settings, and with the shape of an Agent's own page.
It is told to link the page where a request is done, and never to ask for the secret.
That guidance is a rule of the skill; the platform enforces only that the addresses it hands out are its own, so an answer still names a page itself.
Nothing in that map is a credential, so an Agent needs no account of its own to send a person to the right page.
The `dam` skill says the same in its map of the web app, which is how an older Agent learns it.
The DM's hello links the same way: the Agent's own chat page, where its owner changes what it does.

## Not built yet

**Disconnect**, the control that would close a person's DM from this page, is not built.
This page draws no control that changes anything, and no click on it acts.

## Guarantees

- The Home tab is drawn per person and never by an Agent, and nothing in it starts a turn.
- The agents a linked person sees are the ones their own link in that workspace names.
- An app without a Home tab is refused, that refusal is logged once per workspace, and nothing is drawn there, so the Slack app's setting decides whether this page exists.
- A Slack answer is supplied the web app's own addresses, built by the server, so it never has to invent one.

## Related

- [slack](slack.md): the DM Bridge, and an Agent's behavior in Slack.
- [assistant](assistant.md): meeting the assistant in Slack.
- [channel-turns](channel-turns.md): what a turn is told.
