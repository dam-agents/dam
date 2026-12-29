# Apps

Last verified: 2026-12-29

An **App** is a sandbox an Agent creates and controls to run software for other people and agents to open, typically one pull request's build.
It is a [sub-agent](sub-agents.md) of the Agent that creates it, its **parent**.
People never see an App as an agent: no agent list, picker or count shows it.
Apps are behind the `apps` [feature](features.md), an experimental one.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/apps-parts.dark.svg">
  <img src="../diagrams/apps-parts.light.svg" alt="The parent reaches its App over the App Link through their VM runner; visitors and other agents reach an endpoint only through the api-server's gate">
</picture>

## How it works

### What an App is

An App is an ordinary Agent record that names its parent, and is recorded as its sub-agent.
The cluster refuses to change that name after create.
So an App runs on its owner's [VM runner](vm-runner.md), and the rest of the platform treats it as an Agent: its gateway, wake and sleep, budget and storage.

It is created with nothing that would let it act as its parent:

- **No harness.** Its runtime starts no chat harness and refuses chat connections.
- **No connections**, no default model provider and no network rules.
  The parent grants each later as it holds it, with `dam connection grant` through the [grant check](granting.md#a-connection), and `dam network copy`.
- **The platform's default image**, with Docker, k3s and openrc.
  The software it runs goes inside, as containers or processes.

### Lifecycle

- **Create.** Only an Agent that is no sub-agent makes Apps, each name once.
  Its Apps and sub-agents count together against the one [sub-agent limit](sub-agents.md#limits-spend-and-deletion).
- **Start.** The parent gives a start command, which becomes a [Startup Item](agent-processes.md) that runs at every boot.
- **Sleep.** An idle App sleeps and keeps its disk, after an idle timeout of its own, since Docker and k3s are slow to come back.
  The parent sets the timeout, up to an install maximum, or `never` for a server people rely on.
  The owner can keep one awake.
- **Expiry.** An App is deleted when its **App Expiry** passes: a week by default, at most an install maximum ahead.
  With one it is a **Preview**; with `never` it is **Published**.
  The parent and the owner both set it; the last change wins.
- **Rename.** The parent and the owner rename it; addresses stay.
- **Delete.** The parent or the owner deletes it.
  Deleting the parent deletes its Apps.

### The App Link

The parent reaches each of its Apps over SSH, as `ssh app-<name>`.
Their VM runner joins the two machines directly, never through the api-server or the pod network.
This is the **App Link**.

It opens as a link into a [sub-agent](sub-agents.md#entering-a-sub-agents-machine) does, on a one-time ticket given to the parent's own key.
A parent that does not hold the platform's own Connection as itself has no key, and enters no App.

The link is one-way: an App has no key and no role on its parent, so it gets no ticket back.
The App's own init serves SSH on any image, so `scp`, port forwards and streaming an image in work.
The SSH helper wakes a sleeping App first, and an open link keeps both machines awake.

### Network access

Its own network rules decide an App's requests at the [egress gate](security-and-credentials.md#the-egress-gate), within its parent's, as any sub-agent's.
It starts with none, besides those its Connections bring.
The parent copies its rules for one host to it with `dam network copy` ([granting](granting.md#a-copy-of-network-rules)).

A request no App rule decides files the App's own approval, which names it.
The verdict becomes the App's rule, and an allow its parent's too where the parent was not allowed the request either.
Its web searches are its own too, and its parent's [web search control](web-search-control.md) and rule hold on them.
An App of a [Restricted Agent](restricted-agents.md) is restricted.

### Addresses and the gate

Each endpoint an App declares gets an **App Address** of its own under the install's `environments.domain`.
So each endpoint is its own origin, and no App can read another's cookies or storage.
Without `environments.domain`, Apps have no addresses.
One wildcard Ingress sends every address to the api-server.

The api-server's **gate** reads the App and endpoint from the host name, before any other route.
It relays HTTP and WebSocket to the App's runtime, which forwards to that endpoint's declared port on its own loopback and nowhere else.

Who may open an App, as the [access decision](access.md) answers for `appAddresses:read` on it:

- its owner and the parent's [Agent Editors](agent-editors.md), by their role on the parent;
- the agent's **Agent App Members**, who open all its Apps;
- the App's own **App Members**, who open that one.

Members are people by verified email, or Agents of any owner by id, never a [Restricted Agent](restricted-agents.md#who-acts-on-it), each a `viewer` of what it opens.
Only the owner sets them, and each only adds people.
A [Restricted Agent's](restricted-agents.md#its-apps) App answers no person at its address.
The parent neither sets nor reads them, so a prompt it reads cannot share the owner's App with a stranger.

### Signing in

A browser without a session goes to the [share host](artifact-library.md), which signs the visitor in once for Apps and restricted artifacts.
The share host checks the lists and hands the address a code that works once, for that address and that browser.
The address trades it for a session cookie scoped to its own origin.
In an App with several endpoints, one sign-in passes through each, so software whose pages call its own API finds a session.
The address checks the lists again on every request, so a person taken off a list is refused at their next request.

A person's own OAuth client, such as an MCP client in an IDE, signs in with their platform account through the MCP authorization standard.
Its token names one endpoint's address as its only audience, so it opens no other App and never the platform's API.

The address refuses a script's call, form post or WebSocket whose origin is not one of its own App's endpoints.
So a page on another address cannot act in the visitor's name.
The relay never passes the platform's own cookies or credentials on to its software.

### Agents at the gate

An Agent opens an App as itself, with any tool such as `curl`, a test suite or its browser.
Every ordinary Agent on an install with an Apps domain has an **Agent Key**, which only its gateway holds.
The gateway adds the key to every request for the Apps domain, and the gate strips it before its software.
A request that carries the key is the Agent's, whatever cookie it also carries.

The parent is always let in.
Any other Agent, the owner's own included, gets in only from a list.
The key is sent only while the Agent carries the platform's visible Apps egress rule.
Its owner can remove that rule, which deletes the key; restoring it issues a new one.

### Waking and starting

A request to a sleeping App starts its wake.
While it wakes, a loading page waits for its software to answer, or for its declared readiness path to succeed.
Other requests get a plain failure response until the machine runs.
Once the software answers, every response is its own.
[App address lifetime](app-address-lifetime.md) describes startup failures and the explanation kept at a deleted or expired App's address.

### An install inside an App

An agent can install the platform itself in an App, for reviewing a change (see the `cluster-ops` skill).
Apps made in that install open only in the installing agent's [browser](browser-panel.md), over the App Link.
An optional **backchannel** opens the install itself there too.
The [end-to-end suite](e2e.md) can run against it.

### Surfaces

The parent creates, lists, updates, wakes and deletes its Apps with `dam app`, and the image's `platform-link` helper serves `ssh app-<name>`.
They act on the caller's own Apps alone.
The list also shows the Apps other Agents share with the caller, never who else may open them.

The owner manages Apps in the web app:

- The **Artifacts list** has an **Apps** group, with each one's state, addresses, lifetime and menu, which publishes a Preview.
- An App's **Share dialog** edits its own members.
- An agent's settings have an **Apps** section with its Agent App Members.

The security log records each create, delete, change of members, new session and refusal.

## Guarantees

- An App never holds a harness, and holds a credential only when a Connection was granted to it.
- An App's parent never changes, and is no sub-agent.
- An App never reaches a host through its parent's rules, only through its own.
- Through its parent, an App never gets a rule or a Connection its parent does not hold.
- The App Link is one-way: nothing in an App can open a connection to its parent.
- An App is never public, and only its owner sets who may open it.
- A visitor matches a list only by an email their identity provider verified.
- A token for one App opens no other, and none opens the platform's API.
- An endpoint's port is reachable only if the App declared it.
- An Agent never holds its Agent Key, and the app behind an App never receives it.
- Deleting an Agent deletes its key and takes it off every list, so a later Agent never inherits an entry.

## Related

- [vm-runner](vm-runner.md): the runner that hosts both machines and joins the link.
- [credential-gateway](credential-gateway.md): the chain that adds the Agent Key.
- [artifact-library](artifact-library.md): the share host and the Artifacts list.
- [agent-processes](agent-processes.md): the Startup Items that run an App's software.
