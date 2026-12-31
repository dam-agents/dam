# Restricted Agents

Last verified: 2026-12-31

A **Restricted Agent** is an Agent that carries the restricted mark.
The mark stands for a constraint on where the Agent's data can go.
Today the constraint is on its network, its models, its Connections, and the platform's own paths.
Nothing leaves it through the platform unless a person signed in did it by hand.

## How it works

### The mark

A create may mark the new Agent as restricted, from the create menu or from a starter kit ([agent-lifecycle](agent-lifecycle.md), [starter-kits](starter-kits.md)).
A starter kit whose network access is full web access cannot make one, and its apply is refused.
The person confirms a summary of what such an Agent does before it exists.
Only the create can set the mark.
No later call sets or clears it, and an Agent that exists cannot become restricted.

A sub-agent or an App of a Restricted Agent is restricted too ([sub-agents](sub-agents.md)).
Its create takes the mark from its parent, whether the parent's Agent or its owner makes it, so every limit that reads the mark holds on it.
The mark is inherited, not chosen: no create makes such a child unrestricted, and no feature of its maker decides it.
A create that marks a child of an Agent without the mark is refused, since that parent would read what the child holds.
A child made before its parent's mark passed on keeps no mark.

Everyone who can open the Agent sees the mark beside its name in its chat, in its settings and in the left nav.

### What it constrains

- Its network: nobody widens it, and a request to a host outside the organization waits for its owner ([restricted-agent-network](restricted-agent-network.md)).
- Its models: it runs only In-house Models, on the harnesses offered to it ([restricted-agent-models](restricted-agent-models.md)).
- Its Connections: it holds only those the operators allow, they open only the hosts named for them, and every write through a tool asks its owner ([restricted-agent-connections](restricted-agent-connections.md)).
- What it shows: its replies, chat forms, file previews and artifacts load nothing from outside, and a link out of the organization asks first ([restricted-agent-content](restricted-agent-content.md)).
- Who acts on it: only a person signed in, its own key, and its parent's key ([below](#who-acts-on-it)).

### Who acts on it

The [access](access.md) decision refuses every user's API key on a Restricted Agent, on its Apps and on its artifacts, the owner's own included.
An Agent that acts as its owner holds such a key, so it is refused too, and a call across Agents made with one leaves the Restricted Agent out.
The owner works with it in the web app, or with the CLI after `dam login`.

A Restricted Agent never acts as its owner ([grant-scopes](grant-scopes.md#the-dam-connection)).
Every write that would give it the platform Connection with the owner's key is refused, as for an Agent with Agent Editors.
Its own key acts on itself and its sub-agents only, which are restricted too.

Its machine reaches the platform only through its platform Connection, with that key.
The egress gate refuses every other request it sends to the api-server.
One request needs no Connection: the version question the CLI asks before every command, which carries no key and whose answer names nobody.
It refuses every request to the web app or the sign-in service too, also when the install lists them as inside hosts.
So a person's sign-in, typed in its browser or approved for its CLI, never works from its machine.

No other Agent opens its Apps, and it opens no App it did not start ([apps](apps.md)).
Its artifacts are shared with no Agent, and no artifact is shared with it ([shared-artifacts](shared-artifacts.md)).
A list of any App refuses a Restricted Agent's id.

### Its Apps

An App's page runs in the browser that opens it, and a person's own browser is outside every network rule of the Agent.
So a Restricted Agent's App answers no person at its address: no browser session, no token of a person's own client, no WebSocket.
The App's gate sends a page load to the web app, which opens the Agent's [browser panel](browser-panel.md) on that page.
There the page runs in the Agent's own browser, under the Agent's network rules, and the person sees the screen.

- The people who see its Apps are the ones who open its panel: its owner and its Agent Editors.
  Its member lists name nobody, and the web app says to share the Agent in place of an App.
- An Agent Editor sees those Apps in the web app's lists, to open in the panel and not to change, whether or not the editor's own Apps feature is on.
- The Agent reaches its Apps as before, with its Agent Key, for its tools and for the browser the panel shows.
- The web app opens the panel only on an address of one of that Agent's own Apps, whatever a link asks for.
- A link to such an App in a reply opens the panel too, with no question, since nothing leaves the organization.
- An Agent with no browser panel has no viewer for its Apps, and the web app says so.

### What only a person publishes

A permission marked `publishes` lets what an Agent holds leave it: publishing a skill and naming who opens its Apps.
On a Restricted Agent no key holds one, so only a person signed in uses it.
Nobody makes one of its artifacts public: a public link reaches anyone, and serves what the Agent writes later.
A person shares one with named people, who sign in, and no key changes who is named.

It is given no [Satellite](satellites.md): what it sent there would reach a machine outside the platform's network control.
Editors are people signed in, so they still work with it as the owner does, publishing included.

### Who is offered one

The internal `restricted-agents` [feature](features.md) decides whether the web UI offers a person a Restricted Agent.
It hides the offer and refuses nothing: a create through the API takes the mark with or without it.
The feature never decides whether an Agent is restricted: an Agent keeps its mark when its owner turns the feature off.

### Usage

A person's choice of a Restricted Agent in the create menu is recorded as the sandbox entry point with a restricted attribute ([usage-tracking](usage-tracking.md)).

## Guarantees

- Only the calls that make an Agent take the mark.
- The mark of an Agent never changes.
- Every sub-agent and App of a Restricted Agent carries the mark.
- No API key acts on a Restricted Agent but its own and its parent's, and no Agent acts as its owner.
- A Restricted Agent's machine reaches the platform with its own key only: no sign-in works from it.
- A Restricted Agent's parent is a Restricted Agent.
- Only a person signed in publishes what a Restricted Agent holds or shares its artifacts, and none of them is ever public.
- A Restricted Agent holds no Satellite, and no other Agent opens its Apps.
- No byte of a Restricted Agent's App reaches a person's own browser or tool.
- In Slack, a Restricted Agent talks only with its owner, in the owner's DM, and posts elsewhere only what its owner approved ([slack-outbound-reach](slack-outbound-reach.md#a-restricted-agent)).
- The web UI offers a Restricted Agent only to a person with the feature on.

## Known limits

- A sub-agent or App made before the mark passed on stays unmarked: its outside requests fail at the handshake, with no reason.
- A user's key still reads what names or counts a Restricted Agent across the account.
  That is live event hints, the list of Apps, shared knowledge bases, spend, metrics, budgets and profile usage.
  Its Sessions, files, artifacts, schedules, approvals and turns stay out of reach.

## Related

- [restricted-agent-network](restricted-agent-network.md): what its network reaches.
- [restricted-agent-models](restricted-agent-models.md): which models and harnesses it runs.
- [restricted-agent-connections](restricted-agent-connections.md): which Connections it holds, and its tool calls.
- [restricted-agent-content](restricted-agent-content.md): what its replies, chat forms, file previews and artifacts load.
- [access](access.md): roles and permissions, which the constraint builds on.
- [grant-scopes](grant-scopes.md): the scope of a grant.
- [features](features.md): internal features.
- [browser-panel](browser-panel.md): where people see a Restricted Agent's Apps.
