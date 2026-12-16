# Platform topology

Last verified: 2026-12-09

DAM runs as a few long-lived parts on Kubernetes.
The `controller` turns the fleet's record into running parts.
The `api-server` serves people, its own web app and the agents, and relays every conversation.
Each owner's **VM runner** pod boots one machine per agent, where `agent-runtime` runs the harness.
Each agent's `gateway` is that machine's only way out.
The controller and the api-server never call each other: they meet in the Agent Store.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/overview.dark.svg">
  <img src="../diagrams/overview.light.svg" alt="The api-server, the controller, the gateway pod and the agent machine on its VM runner, and the calls between them">
</picture>

## How it works

### controller

The `controller` is a stateless Go reconciler: it reads the Agent rows, wakes on the store's change feed and on the pods it renders, and rechecks on a timer.
Workers take the owners hashed to them, so a hung runner delays only its worker's owners.

It writes readiness, from the machine and the gateway, into the observations.
It hibernates an idle agent: the machine stops and the gateway scales to zero.
It evicts a gateway pod stuck on a configuration it replaced ([credential-gateway](credential-gateway.md)).

One replica leads, on a Kubernetes Lease it keeps through a 20-second control-plane stall.
It opens its store before it campaigns.
Its liveness probe fails a leader with no progress for three minutes, in a startup stage or a Postgres store feed.
A Postgres leader fails after two minutes without a ping.
Restarts follow a minute and a half later: three minutes after a silent ping, four and a half after a silent stage or store.
The startup probe reads readiness, which waits for no list or sweep; a worker wedged after startup is not detected.

### api-server

The `api-server` is a TypeScript server; among its listeners:

- The **public port** serves the web app's static files, user-authenticated tRPC over HTTP and WebSocket, OAuth callbacks, and the relays to agents.
- The **harness port** is reachable only inside the cluster and carries no user authentication.
  Agents call it for their MCP tools, the runtime channel's `hello` and trigger hand-off.
- The **Sentry port** (Helm `apiServer.sentry.port`) serves the Sentry API inside the cluster, when Sentry is on ([company-security-policy](company-security-policy.md)).

The router enforces Terms of Use on every procedure except the terms procedures themselves.
Two public reads need no sign-in: the version, for the CLI, and `/api/public/*` for the [public agent page](public-agent-page.md).
An error the caller did not cause leaves as an internal error whose message and stack stay on the server.

Every relay and proxy to an agent checks first a Keycloak token or an API key, the caller's ownership of the Agent, the operate scope, and key bindings.
It also wakes a hibernated agent before forwarding a session's first message.

Several replicas share state through Redis and Postgres.
**Probes.** A replica that cannot reach its siblings while siblings on two other nodes report well leaves its Services in two minutes, and restarts after eleven.
Fewer than three replicas, a mesh-wide fault or an inbound-only fault trigger nothing.
Recurring sweeps run once per period across all replicas ([schedules](schedules.md)).
The MCP endpoint is stateless, so any replica serves any harness call.
The channel workers need one holder per install, on a Kubernetes Lease ([channels](channels.md)).

**Live updates.** A service emits a domain event in its own process after its write commits.
Sagas consume them, such as the audit trail, and one turns them into thin per-owner hints carried across replicas over Redis.
A hint names a topic and ids, never entity state, and means "re-read this" to each browser tab's one live subscription.
A subscription starts with a hint to re-read everything, so a reconnect heals by refetch, not replay.

### agent-runtime

`agent-runtime` is the platform's process inside each machine.
It:

- serves ACP chat sessions to several clients at once, with the harness as its subprocess;
- runs the [browser panel](browser-panel.md)'s display and browser;
- holds the agent side of the [runtime channel](runtime-delivery.md): `hello` on boot and wake, then the state the api-server delivers;
- serves a tRPC surface for files, the session list and the live panels' watches, and streams file imports and uploads to disk;
- answers the health check that makes the Agent Ready;
- under memory pressure, kills the largest tool process so the agent survives ([agent-lifecycle](agent-lifecycle.md)).

Its egress allowlist names its gateway's address and nothing else ([vm-runner](vm-runner.md)).

### VM runner

Every agent runs on a **VM runner**: one pod per owner, which the controller creates and removes.
Each Agent is a persistent machine on it, published through the agent's own Service.
The runner is the trust boundary between agents, per owner and not per Agent.
A local cluster on a Mac runs one [host runner](vm-host-runner.md) outside the cluster instead.

### gateway

The `gateway` is an Envoy pod paired with one agent's machine.
It mounts the owner's credential Secrets that the Agent is granted, its TLS leaf certificate and its Envoy configuration.
It ends the agent's TLS, asks the api-server whether each request may go, and adds the credential on the way out.
Its NetworkPolicy admits traffic only from the owner's VM runner.
With `virtualization.gateway.perOwner` on, one gateway pod serves all of an owner's agents instead ([credential-gateway](credential-gateway.md#owner-gateway)).

### ui

The web app is a React single-page app, built into the api-server's image and served from the API's origin.
It uses tRPC over one authenticated WebSocket, and live hints replace list polling.
Chat, permission prompts and streaming output flow over relayed ACP WebSockets.
The URL names the session on screen, and following it stays owner-scoped.

## Protocols

The install has two doors.
People and tools reach the api-server, and an agent reaches the internet only through its gateway.
Nothing outside calls in: the api-server opens its own connections to Slack and Telegram, and satellites poll it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/integrations.dark.svg">
  <img src="../diagrams/integrations.light.svg" alt="The two doors: the browser, the CLI and satellites call the api-server, which opens its own connections to Slack, Telegram and token endpoints; the agent machine reaches model providers, GitHub, MCP servers and S3 storage only through its gateway">
</picture>

The edges inside, by who calls:

- **Web app and CLI to api-server:** tRPC, and ACP over WebSocket for chat (JSON-RPC 2.0).
- **api-server to agent-runtime:** the same streams relayed one hop, the runtime's tRPC surface, file imports and runtime state deliveries.
- **agent-runtime to api-server:** MCP tool calls, `hello` and knowledge-base publishing, on the harness port through the gateway and the mesh waypoint.
- **gateway to api-server:** the egress check and the [spend meter](spend-limits.md)'s record of each model call, over gRPC.
- **controller and api-server to the Agent Store and the Kubernetes API:** each writes its own half of the record; the api-server also writes the owners' credential Secrets.

## Resource model

The Agent Store is the platform's record of the fleet ([persistence](persistence.md#postgres)).
The Kubernetes API holds what is rendered from it.
The record splits by writer:

- **Definition and signals** are the user's intent and the changes that need no definition, such as activity, a stop request or a restart.
  The api-server writes them, except the reclaim mark, which is the controller's ([budgets](budgets.md)).
- **Observations** are what the controller saw: the conditions `Ready`, `AgentPodReady`, `GatewayPodReady` and `Reconciled`, and the machine's restart count and its cause.

The api-server routes on `Ready` and cannot read pods: anything a reader needs to know about a machine or a gateway is the controller's to observe and publish.
The one shortcut is a relay waiting out a wake, which also opens once the agent answers its health check ([agent-lifecycle](agent-lifecycle.md#wake)).
The restart count exists because a revived guest looks healthy again, so only the count shows that it crashed.

For each Agent the controller renders a machine and a gateway, both stopped while it hibernates.
It renders their Services, the gateway's ServiceAccount, the Istio policies and NetworkPolicies, and the gateway's configuration and certificate.
An install whose fleet is not yet in Postgres keeps Agents and budgets as custom resources instead ([persistence](persistence.md)).

## Tenancy

An install assumes its cluster has no other tenant.
The chart renders its CAs as cluster-scoped issuers.
One signs the leaves a machine accepts for the hosts its gateway intercepts; the other signs a runner's serving certificate, which the controller accepts.

## Guarantees

- The controller never writes a definition, and the api-server never writes an observation.
- The controller's database login reaches only the tables and columns it renders and observes.
- The api-server never reads pods.
- All ACP traffic goes through the api-server; no client dials an agent.
- `agent-runtime` authenticates nobody; the runner's NetworkPolicy admits only the api-server and the controller.
- The public port authenticates every user call; the harness port has no user authentication and shares no route with it.
- A relay strips the caller's credential; nothing is forwarded in its place.
- Every array and body in a request from outside is size-limited before any schema parses it.
- A machine holds no real credential, and its only route is its gateway.
- Each hop after the gateway carries the gateway's mesh identity; no application header admits a hop.
- Data crossing between api-server replicas is schema-checked on receipt and dropped on a mismatch.
- A domain event is advisory; a domain whose events matter has a reconciliation that bounds a loss.
- A schedule fire is a durable row, delivered only while the agent is Ready, and survives restarts ([runtime-delivery](runtime-delivery.md)).

## Related

- [security-and-credentials](security-and-credentials.md): the trust boundaries, identities and credential rules.
- [credential-gateway](credential-gateway.md): how the gateway intercepts, checks and adds credentials.
- [persistence](persistence.md): the Agent Store and what lives where.
- [vm-runner](vm-runner.md): the runner, its machine API and its guest; [vm-runner-upgrades](vm-runner-upgrades.md): its rolls.
- [agent-lifecycle](agent-lifecycle.md): create, wake, hibernate and restart.
- [runtime-delivery](runtime-delivery.md): the runtime channel between the api-server and `agent-runtime`.
- [channels](channels.md): Slack and Telegram, and the channel workers.
