# Credential gateway

Last verified: 2026-12-10

The **credential gateway** is the Envoy proxy in each Agent's gateway pod.
Every request the agent makes leaves through it.
For the hosts the agent's Connections cover, it adds the real credential on the wire, from Secrets mounted on the gateway pod only.
It injects a header or a query parameter, or signs an S3 request with keys the agent never holds.
This page owns that path; the trust model it enforces is on [security-and-credentials](security-and-credentials.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/credential-injection.dark.svg">
  <img src="../diagrams/credential-injection.light.svg" alt="A request leaves the machine with a placeholder; the gateway ends its TLS, asks the api-server whether it may go, adds the real credential from the Secret mounted on the gateway pod, and forwards it">
</picture>

## How it works

The controller renders each gateway's Envoy configuration and a TLS leaf certificate for the hosts it intercepts.

A request goes through these steps:

1. The agent reaches its gateway through the proxy setting a harness honours, or as raw TLS from a client that keeps none.
   So a request arrives as a CONNECT, as TLS with a server name, or as plain HTTP.
2. The outer listener stamps a trusted attribution header on every request it forwards, replacing any the agent sent ([observability](observability.md)).
3. A host with a credential has a chain of its own.
   It ends TLS with the leaf, asks the api-server's egress check whether the request may go, adds the credential, and forwards to an upstream pinned to that host.
   The pinned upstream checks the host's certificate, so the agent's `Host` cannot move it, and the chain serves only that host.
   Every TLS connection the gateway dials offers TLS 1.3, because Envoy's TLS 1.2 default refuses a site whose certificate has a P-384 key.
4. A host that only an egress rule names, with no credential, gets a chain that checks and forwards and adds nothing.
5. Any other server name passes through as plain TCP, checked on its name alone.
   The gateway dials the site only after the check allows it, so a denied request never reaches the site.

Whatever chain forwards it, the gateway pod's NetworkPolicy bounds where the dial may land ([security-and-credentials](security-and-credentials.md#the-egress-gate)).

### How long a held request waits

On a gateway of the agent's own, a [held](slack-owner-requests.md#how-long-a-request-waits) plain-TCP request waits for the whole hold.
That gateway keeps the CONNECT tunnel for the hold, and the site's address for one hold after its last connection.
So a late answer fails for a site reached shortly before.
Other chains keep the gateway's idle limit, so a held plain-HTTP, path-rule or MCP request can end first.

### Promoting a host for rules

The catch-all sees only a server name.
So a host that an egress rule narrows by path, method or a port other than 443 must move onto a chain that ends TLS.
The api-server projects each Agent's list of such hosts from its rules after every rule change.
A changed bootstrap or list restarts only that agent's gateway.
Each host must be a DNS name, so a rule cannot inject configuration into the gateway.

### What a chain can do

- **Several credentials on one host**, in headers or in the URL.
- **Two Connections on one header.** When two Connections claim one header on overlapping paths, the request's [Connection address](connections.md#addressing-a-connection) picks one.
- **Path scopes.** A credential scoped to a path matches whole path segments.
  Its chain resolves dot segments and doubled slashes before routing and refuses an escaped slash, so a request cannot step out of its scope.
- **Other upstreams.** A chain can dial another port, use HTTP/2 for gRPC, or tunnel upgrades, as `kubectl exec` needs.
  It trusts the system's CAs and any the install names, or only the Connection's own CA when it carries one.
- **The spend meter.** A chain whose credential is a model provider's records each call for [spend-limits](spend-limits.md), under an id the agent cannot set.
- **The request body.** An MCP Connection's chain sends each whole request body with its egress check, so the [tool access step](connections.md#tool-access) sees every tool call.
  It refuses a body too long to send whole, since a part could hide a tool call.

### When a Secret is bad

A missing file in a mounted Secret would stop Envoy from booting.
So the controller checks each credential against its Secret when it renders the gateway, and a host that fails gets a chain that adds nothing.
Its requests then fail upstream authentication, while every other host keeps working.

A failed gateway leaves the machine running, so the web app shows the failure as a warning beside the agent's state.

### Rotation

A credential rewritten in place, such as a refreshed OAuth token, needs no restart.
Envoy watches its mounted files and swaps the new value in.

## The Agent Key chain

An Agent opens an [Environment](environments.md#agents-at-the-gate) as itself because its gateway sends the Agent's key there.
The agent never holds the key.
The api-server writes the key's Secret while the Agent carries the platform's Environments rule, and only that Agent's gateway mounts it.

The key's chain owns the environments domain, so no Connection's credential reaches it.
The egress check still decides, under the owner's rule for the domain.
The chain sends every request to the api-server's public Service inside the cluster, never to an address the name resolves to.
A `Host` outside the domain is refused before the check.

## The chain to the install's own Service

The [Connection that drives the install](connection-presets.md#platform-preset-this-install-itself) points at the api-server's own public Service.
Its chain's upstream is pinned to that Service by name and port, so neither a `Host` header nor a name the agent made resolve can send that key elsewhere.
Only API paths are routed, and no other Connection can join that chain.
The chain removes forwarded-address headers, because the api-server's audit log reads the caller's address from them.
The mesh encrypts the hop inside the cluster.

## Request signing

S3-compatible storage authenticates with SigV4: the client signs each request with its secret key, and the key never travels.
So for a Connection holding an S3 key pair, the gateway re-signs the request instead of injecting a value.
The agent holds a placeholder pair, whose key id names the Connection ([connections](connections.md#addressing-a-connection)).
The real pair exists only in the Connection's Secret, mounted on the gateway pod.

A signing step on the host's chain runs only for a request that names its Connection.
It signs the request as the upstream sees it, with the body declared unsigned, so the body passes through unread.
A request naming another key passes untouched.

A guard ahead of each signing step bounds it to its Connection's buckets.
A request naming the Connection on another path is refused and left unsigned.
The guard also refuses a streamed `aws-chunked` upload, which the gateway cannot re-sign, and names the client setting that turns streaming off.

## Owner gateway

With `virtualization.gateway.perOwner` on, one gateway pod per owner serves every Agent of that owner; it is off by default.
Everything above holds for each Agent; the trust model is on [security-and-credentials](security-and-credentials.md#owner-gateway-identity).

Each Agent keeps its own gateway Service and address, which maps only onto that agent's slot on the owner gateway.
A slot belongs to its Service until the Service is deleted, so a machine never reaches the next agent to take the slot.

The owner gateway runs one Envoy with one listener per agent.
Each listener carries exactly that agent's chains, credentials, egress checks and spend meter.
A listener accepts only connections from outside the pod, so no agent can enter a sibling's listener through the pod's own addresses.
A change to one agent replaces only its listener.
An owner whose set grows too large is refused, and its agents go back to gateways of their own.

The mesh sees one identity for all the owner's agents.
So each listener sends harness calls through a guard that admits only that agent's own paths and stamps its name.
The harness policy admits the owner gateway only with that name, so a call by another route is refused at the waypoint.

The controller copies the credentials of every Secret granted to any of the owner's Agents into one owner Secret.
A Secret not granted, or another owner's, never enters it.
The gateway's files and credentials reach the pod as one volume, so a listener and the credential it names arrive together.
Only a template change, such as a new image, restarts the owner gateway, paced across owners like runner rolls.

An owner gateway keeps Envoy's default address cache, fixed at start, so a held plain-TCP request there fails when the owner answers late.

An owner gateway runs only while one of its agents is up, and a wake scales it up before the machine starts.
A new pod reads every file as it starts, so a gateway at zero owes no credential repair.

## Guarantees

- A credential is added only on a chain pinned to its host; the agent's `Host` header never moves it.
- The machine holds only the platform CA's public certificate, never a private key.
- A bad Secret degrades one host, never the whole gateway.
- A request that names no Connection where two claim it carries neither.
- The Agent Key reaches only the Environment gate, and the install's own key only the api-server's API paths.
- A real S3 key pair never reaches the machine.
- An owner gateway holds only credentials granted to that owner's Agents.

## Related

- [security-and-credentials](security-and-credentials.md): the trust model, the egress gate and its rules.
- [connections](connections.md): Connections, grants, placeholders and addresses.
- [grant-scopes](grant-scopes.md): which Secret a scoped grant sends.
- [spend-limits](spend-limits.md): the spend meter on model-provider chains.
- [harness-config](harness-config.md#the-model-router): the Model Router, which sends model calls here with a placeholder.
