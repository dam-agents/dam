# Environments

Last verified: 2026-12-10

An **Environment** is a sandbox an Agent creates and controls to run software for other people and agents to open, typically one pull request's build.
It is a [sub-agent](sub-agents.md) of the Agent that creates it, its **parent**.
People never see an Environment as an agent: no agent list, picker or count shows it.
Environments are behind the per-user `environments` [feature](features.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/environments-parts.dark.svg">
  <img src="../diagrams/environments-parts.light.svg" alt="The parent reaches its Environment over the Environment Link through their VM runner; visitors and other agents reach an endpoint only through the api-server's gate">
</picture>

## How it works

### What an Environment is

An Environment is an ordinary Agent record that names its parent, and is recorded as its sub-agent.
The cluster refuses to change that name after create.
So an Environment runs on its owner's [VM runner](vm-runner.md), and the rest of the platform treats it as an Agent: its gateway, wake and sleep, budget and storage.

It is created with nothing that would let it act as its parent:

- **No harness.** Its runtime starts no chat harness and refuses chat connections.
- **No connections** and no default model provider, unless the parent names some it holds.
  Each, at create or later with `dam connection grant`, is granted as the parent holds it, through the [grant check](granting.md#a-connection).
- **The platform's default image**, with Docker, k3s and openrc.
  The software it runs goes inside, as containers or processes.

### Lifecycle

- **Create.** Only an Agent that is no sub-agent makes Environments, each name once.
  Its Environments and sub-agents count together against the one [sub-agent limit](sub-agents.md#limits-spend-and-deletion).
- **Start.** The parent gives a start command, which becomes a [Startup Item](agent-processes.md) that runs at every boot.
- **Sleep.** An idle Environment sleeps and keeps its disk, after an idle timeout of its own, since Docker, k3s and an app take long to come back.
  The parent sets the timeout, up to an install maximum, or `never` for a server people rely on.
  The owner can also keep one awake from its menu.
- **Expiry.** An Environment is deleted when its **Environment Expiry** passes: a week by default, at most an install maximum ahead.
  It can also be `never`.
  The parent and the owner both set it, and the last change wins.
- **Delete.** The parent or the owner deletes it at any time.
  Deleting the parent deletes its Environments.

### The Environment Link

The parent reaches each of its Environments over SSH, as `ssh env-<name>`.
Their VM runner joins the two machines directly, never through the api-server or the pod network.
This is the **Environment Link**.

It opens as a link into a [sub-agent](sub-agents.md#entering-a-sub-agents-machine) does, on a one-time ticket given to the parent's own key.
A parent that does not hold the platform's own Connection as itself has no key, and enters no Environment.

The link is one-way: an Environment has no key and no role on its parent, so it gets no ticket back.
The Environment's own init serves SSH on any image, so `scp`, port forwards and streaming an image in work.
The SSH helper wakes a sleeping Environment first, and an open link keeps both machines awake.

### Network access

Its own network rules alone decide an Environment's requests at the [egress gate](security-and-credentials.md#the-egress-gate), as for any sub-agent.
It starts with none, besides those its Connections bring.
The parent copies its own rules for one host to it with `dam network copy` ([granting](granting.md#a-copy-of-network-rules)).
Only the owner gives it more than the parent holds.

A host no rule decides files an approval of the Environment's own, which names it.
The verdict becomes the Environment's rule, and no other Agent's.
Its web searches are its own too, under the [web search control](web-search-control.md) copied from its parent.

### Addresses and the gate

Each endpoint an Environment declares gets an **Environment Address** of its own under the install's `environments.domain`.
So each endpoint is its own origin, and no Environment can read another's cookies or storage.
Without `environments.domain`, Environments have no addresses.
One wildcard Ingress sends every address to the api-server.

The api-server's **gate** reads the Environment and endpoint from the host name, before any other route.
It relays HTTP and WebSocket to the Environment's runtime, which forwards to that endpoint's declared port on its own loopback and nowhere else.

Who may open an Environment, as the [access decision](access.md) answers for `environmentAddresses:read` on it:

- its owner and the parent's [Agent Editors](agent-editors.md), by their role on the parent;
- the agent's **Agent Environment Members**, who open every Environment of that agent;
- the Environment's own **Environment Members**, who open that one alone.

Members are people by verified email, or Agents of any owner by id, each a `viewer` of what it opens.
Only the owner sets them, and each only adds people.
The parent neither sets nor reads them, so a prompt the agent reads cannot share the owner's app with a stranger.
An Environment is never public.

### Signing in

A browser without a session goes to the [share host](artifact-library.md), which signs the visitor in once for Environments and restricted artifacts.
The share host checks the lists and hands the address a code that works once, for that address and that browser.
The address trades it for a session cookie scoped to its own origin.
In an Environment with several endpoints, one sign-in passes through each of them, so an app whose pages call its own API finds a session there.
The address checks the lists again on every request, so a person taken off a list is refused at their next request.

A person's own OAuth client, such as an MCP client in an IDE, signs in with their platform account through the MCP authorization standard.
Its token names one endpoint's address as its only audience, so it opens no other Environment and never the platform's API.

The address refuses a script's call, form post or WebSocket whose origin is not one of its own Environment's endpoints.
So a page on another address cannot act in the visitor's name.
The relay never passes the platform's own cookies or credentials on to the app.

### Agents at the gate

An Agent opens an Environment as itself, with any tool such as `curl`, a test suite or its browser.
Every ordinary Agent on an install with an environments domain has an **Agent Key**, which only its gateway holds.
The gateway adds the key to every request for the environments domain, and the gate strips it before the app.
A request that carries the key is the Agent's, whatever cookie it also carries.

The parent is always let in.
Any other Agent, the owner's own included, gets in only from a list.
The key is sent only while the Agent carries the platform's visible Environments egress rule.
Its owner can remove that rule, which deletes the key; restoring it issues a new one.

### Waking and starting

A request to a sleeping Environment starts its wake.
While it wakes, or while nothing behind the endpoint can answer yet, a page load gets a loading page that reloads into the app once it is ready.
Any other request gets a plain "try again" answer, so a monitor never reads it as up.
An endpoint may declare a readiness path, for an app that answers before it can serve.
Once the app answers, every response is its own.

### An install inside an Environment

An agent can install the platform itself in an Environment, so a reviewer tries a change of the platform at its addresses.
The `cluster-ops` skill has the steps.
An optional **backchannel** gives the installing agent its own addresses, reached only over the Environment Link.
The [end-to-end suite](e2e.md) can run against such an install.

### Surfaces

The parent uses five platform tools to create, list, update, wake and delete its Environments, and the `platform-env` helper in the image.
They act on the calling Agent's own Environments alone.
The list also shows the Environments other Agents share with the caller, never who else may open them.

The owner manages Environments in the app:

- The **Artifacts list** has an **Environments** group, with each one's state, addresses, expiry and menu.
- An Environment's **Share dialog** edits its own members.
- An agent's settings have an **Environments** section with its Agent Environment Members.

The security log records each create, delete, change of members, new session and refusal.

## Guarantees

- An Environment never holds a harness, and holds a credential only when a Connection was granted to it.
- An Environment's parent never changes, and is no sub-agent.
- An Environment never reaches a host through its parent's rules, only through its own.
- Through its parent, an Environment never gets a rule or a Connection its parent does not hold.
- The Environment Link is one-way: nothing in an Environment can open a connection to its parent.
- An Environment is never public, and only its owner sets who may open it.
- A visitor matches a list only by an email their identity provider verified.
- A token for one Environment opens no other, and none opens the platform's API.
- An endpoint's port is reachable only if the Environment declared it.
- An Agent never holds its Agent Key, and the app behind an Environment never receives it.
- Deleting an Agent deletes its key and takes it off every list, so a later Agent never inherits an entry.

## Related

- [vm-runner](vm-runner.md): the runner that hosts both machines and joins the link.
- [credential-gateway](credential-gateway.md): the chain that adds the Agent Key.
- [artifact-library](artifact-library.md): the share host and the Artifacts list.
- [agent-processes](agent-processes.md): the Startup Items that run an Environment's software.
