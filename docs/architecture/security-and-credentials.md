# Security and credentials

Last verified: 2026-12-09

Three rules carry DAM's security model.
An agent never holds an upstream credential: the gateway adds it on the wire.
Every person's identity comes from Keycloak, and the owner it names is stamped on everything they create.
The machine, which runs untrusted code, is held by its network allowlist and the runner's kernel, and the gateway by the mesh.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/trust-and-identities.dark.svg">
  <img src="../diagrams/trust-and-identities.light.svg" alt="The trust zones: people outside, the trusted platform, the gateway pod holding one owner's Secrets, the runner pod holding none, and the identity each call carries">
</picture>

## Trust boundaries

The credential boundary is the gateway pod: credential Secrets are mounted there and nowhere else.
A machine is a guest, not a pod.
It has no service account token, no Kubernetes identity and no mesh identity, and shares no network or process namespace with the platform.
So what it reaches is decided by its allowlist and the runner's policy, never by a destination it names.

Each hop has its own gate:

- **Machine to gateway** is the machine's only hop.
  Its egress allowlist names its gateway's address and nothing else, and the gateway's resolver answers every name with that address.
- **Runner to gateway**: the [runner](vm-runner.md)'s NetworkPolicy reaches only its owner's gateways, and the gateway's ingress policy admits only that runner.
  The runner runs as a ServiceAccount with no API roles, no token and no mesh identity.
- **api-server and controller to machine** pass the runner's ingress policy, which admits nobody else.
  agent-runtime asks for no token on that hop, so the policy is the whole gate.
- **People to machine** go only through the api-server: its relays (chat, the owner's terminal, the browser stream, runtime calls), its file proxies, and an Environment's endpoints behind its gate.
  No SSH reaches a machine from outside its runner.
  The only SSH into a machine is the [Environment Link](environments.md#the-environment-link) from the agent that launched it.
- **Gateway to the internet** passes the [egress gate](#the-egress-gate) and the gateway's egress NetworkPolicy.
- **Gateway to harness** passes the api-server's waypoint.
  A mesh policy there admits the gateway's identity to that Agent's own `/api/agents/<id>/` paths alone.
  Each gateway runs as a ServiceAccount named after its Agent, with no mounted token, and holds a mesh workload certificate.
- **Gateway to egress check** is not pinned by the mesh: any mesh caller in the agent namespace could name any Agent there, and today only gateways do.
- **A pod-level deny policy** on the api-server closes a direct bypass of the waypoint.
- **api-server to the internet** goes out directly, through no gateway.
  It refreshes OAuth tokens, checks provider keys, calls Slack and Telegram, lists MCP tools, runs [platform web searches](web-search-control.md#platform-search) and reads public GitHub data.

Workspace contents are outside the trust boundary ([persistence](persistence.md#security)).

## Identity

**Keycloak** is the only identity authority.
A browser signs in and gets a token for the `platform-api` audience.
The api-server checks that token against Keycloak's keys on every call, and its subject becomes the owner of everything the user creates.
When the keys cannot be fetched, verification fails closed as unavailable and retryable, not as a rejected credential.

Anyone the realm admits can start, unless the chart's `signUps` value is `closed`.

An **API key** serves headless and CI use.
It acts as its owner, or as one Agent of the owner, and holds a list of permissions ([access](access.md#api-keys)).
A request authenticated by a key cannot create or revoke keys, so a leaked key cannot escalate.
The api-server asks the identity provider whether a key's owner may still act, and every long-lived stream re-checks its key while it runs.

**Operators** run the install for all its users, marked by the realm role `keycloak.operatorRole`.
Only an interactive sign-in acts as an operator, never an API key, and each operator action checks the role on every call.

The [artifact share host](artifact-library.md) and [Environment](environments.md#addresses-and-the-gate) addresses get tokens of other audiences, which the api-server rejects.

## Resource ownership

Tenancy is soft: one namespace, and an owner label carrying the user's subject on everything owned.
The api-server writes every Agent's definition and stamps the label on the Secrets and objects it creates, and every read filters by it.

Roles and permissions decide who may do what ([access](access.md)).
An owner's [Agent Editors](agent-editors.md) work with a Shared Agent as its owner does.
Its connections, network rules, Channel Bindings, settings, environment variables and terminals stay the owner's alone.

The controller mounts on a gateway only Secrets that carry its owner's label and the api-server's management label, and only those the Agent is granted.
A Secret with no owner label belongs to no owner and is never mounted.
An Agent's own `secretRef`, whose keys become the machine's environment, is honoured only for a Secret with the owner's label that the platform does not manage.

## Credential storage

Each Connection is one Kubernetes Secret per owner and Connection, written by the api-server ([connections](connections.md)).
It holds a token pair, a pasted key, a client secret, a GitHub App key or an S3 key pair.
The api-server refreshes tokens before they expire, and the agent never sees a refresh token.
A client secret or App key stays at rest: only the short-lived tokens minted from it reach the gateway.
An install's search key sits in the api-server's own credentials Secret and reaches no gateway.
The gateway re-signs each S3 request with its key pair ([credential-gateway](credential-gateway.md#request-signing)).

A GitHub App Connection narrows its token to chosen repositories, permissions or both, and every renewal mints against that subset.
Full access must be chosen by name, and the installation itself is never granted to an agent.

A Secret's host list also drives the egress allowlist, so there is no second source of truth.
A rotated client secret, App key or S3 key pair is proven against its service before it is stored.

**Image-pull credentials** are a separate class.
An Agent's own Secret is scoped to that Agent alone; the install's default pull secrets serve every owner's pull.
The runner hands them to the node [image cache](vm-image-cache.md) for one fetch, so they never reach Envoy or the agent.

## The egress gate

Every request the gateway forwards for an agent passes an egress check at the api-server.
The gateway calls a Service of that Agent's own, which tells the api-server which Agent asks.
The api-server finds the matching egress rule and allows the request, denies it, or holds it while the owner decides on Home.
Platform-internal hops pass without a person: the harness, and the artifact store, whose links the api-server signs per object.

An Agent can also propose a rule before it needs one, but only the owner's verdict writes a rule.

The rules work like this:

- At most three rules speak for a host: the host itself, its `*.parent` wildcard and `*`, the most specific first.
- Host names match in any letter case, as DNS does.
- A path with `.` or `..` segments is denied before any rule, because an upstream may resolve them past an allowed prefix.
- A rule without a port speaks only for the default port, so a host-wide allow never opens the host's other services.
- A request no rule decides is held.
  It is refused at once only in the cases [slack-owner-requests](slack-owner-requests.md#the-shared-decision) lists, such as a scheduled web search.

The same check passes a granted model provider's own hosts, enforces [spend limits](spend-limits.md) and [web search control](web-search-control.md), and holds MCP tool calls set to ask.

The check decides on the name, and Envoy then dials whatever the name resolves to.
So the gateway's egress NetworkPolicy admits only public addresses, the DNS pods and the platform pods the gateway needs.
An install can open more with `controller.gatewayEgress`, but never a metadata endpoint.
For NAT64, the policy closes private IPv4 and metadata addresses only under the well-known prefix `64:ff9b::/96`.
An install using a network-specific NAT64 prefix must enforce those exclusions at its translator.

An Invocation target without egress of its own is judged under its driver's rules, up the chain to the first agent that is not a target ([invocations](invocations.md)).
It gains its driver's reach, never its driver's credentials, and fails closed once its driver is gone.

## Channel turns

Binding a Slack or Telegram conversation lends the Agent, credentials included, to everyone the messenger admits there ([channels](channels.md)).
Every turn runs under the Agent's credentials and the owner's egress rules, whoever speaks, and is gated by the owner's Terms acceptance.

## Owner gateway identity

With owner gateways on, an owner's agents share one gateway pod and its mesh identity ([credential-gateway](credential-gateway.md#owner-gateway)).
Each agent keeps its own Service and listener, which stamps the agent's name for the harness policy.
The boundary between one owner's agents then rests on the gateway's configuration.

## Guarantees

- A machine never holds an upstream credential, a service account token or a mesh identity.
- A credential Secret is mounted only on its owner's gateway, and only when the Agent is granted it.
- A credentialed host is pinned to its upstream, so a credential never goes to a host the agent chose.
- Only the owner's verdict writes an egress rule.
- The egress check fails closed.
- No application header admits a hop; the attribution header the gateway stamps is for [observability](observability.md) only.
- An API key never acts as an operator and never manages keys.
- A token for the share host or an Environment is never valid at the api-server.

## Dev cluster

A local cluster's no-mesh mode enforces no mesh policy, so any pod can call the harness as any agent.
The chart allows that mode only on a cluster that mode set up, never in CI.

## Related

- [credential-gateway](credential-gateway.md): how the gateway intercepts, adds and signs credentials.
- [connections](connections.md): Connections, grants and how an agent addresses one.
- [persistence](persistence.md): where state lives, and the database logins.
