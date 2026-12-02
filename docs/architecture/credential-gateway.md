# Credential gateway

Last verified: 2026-12-02

## Overview

The credential gateway is the Envoy proxy in each Agent's gateway pod, or, for an install that turns it on, in the owner's one gateway pod ([owner gateway](#owner-gateway)): every HTTPS request the agent makes exits through it, and for the hosts the agent's Connections cover it adds the real credential on the wire — injected into a header or query parameter, or, for S3-compatible storage, by signing the request with keys the agent never holds — from Secrets mounted on the gateway pod only.
This page owns the mechanics of that path — how a host gets an intercepting chain, how credentials are injected, how requests are signed, and what keeps the gateway bootable when a Secret goes bad.
The trust model it enforces — who holds credentials, the machine and mesh boundaries, and the ext_authz HITL gate every forwarded request passes — lives on [security-and-credentials](security-and-credentials.md).
Model calls reach it through the agent-side [Model Router](harness-config.md#the-model-router), which sends each call with the target Connection's placeholder in the header the Connection claims here and holds no credential.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/credential-injection.dark.svg">
  <img src="../diagrams/credential-injection.light.svg" alt="A request leaves the machine with a placeholder; the gateway ends its TLS, asks the api-server whether it may go, adds the real credential from the Secret mounted on the gateway pod, and forwards it">
</picture>

## Envoy credential injection

The controller renders a per-Agent `Envoy bootstrap ConfigMap` and a cert-manager `Certificate` whose Secret holds the leaf TLS material the gateway uses to terminate agent egress TLS.
The leaf is issued by a chart-managed MITM CA whose certificate is mounted into the agent — public half only, the key never leaves the gateway pod — so the agent's TLS clients trust Envoy's intercept cert.
Envoy reads the leaf through an SDS file that watches its directory, as the owner gateway does, because cert-manager rewrites it whenever the intercepted hosts change — at create, when the grants land a moment after the Agent, and at every promotion — and a leaf named by plain filenames is read only when the pod starts.

On the wire:

1. The agent reaches its gateway as `http://<agent>-gateway:<envoyPort>` — through the proxy setting a harness honours, or as raw TLS from a client that keeps none — and the per-Agent gateway Service routes that to its gateway pod.
   TLS egress therefore arrives as a CONNECT or as a handshake carrying SNI, plain HTTP in absolute form or addressed by its `Host`, and each lands in a chain that inspects it the same way.
   With a telemetry backend, plain HTTP to the gateway's own address on a reserved OTLP path goes to the collector instead, with no egress check, since it reaches nothing else (see [observability](observability.md#agent-export)).
2. Envoy's outer listener (reach gated by NetworkPolicy) stamps the trusted attribution header on every request it forwards, or strips it where no telemetry backend is configured; either way the agent cannot supply its own (see [observability](observability.md)).
   CONNECT it terminates, routing the inner stream into an internal listener that reads SNI.
3. Per-host filter chains terminate TLS with the leaf cert, run the credential injector(s) to add the configured header(s) (or rewrite `?<param>=<value>` into the URL — see below), then forward to a per-chain cluster pinned to the host (explicit upstream SNI, SAN-bound TLS validation).
   The agent's inner `Host` header has no influence on the upstream destination — the route-confusion exfiltration path is structurally closed.
   Allow-only chains (path-rule promoted, no credential) keep using the dynamic forward proxy — they have no credential to misroute.
4. The default chain (SNI miss) does TCP passthrough — the request reaches the upstream unchanged.

Whatever chain forwards it, the gateway pod's own egress NetworkPolicy bounds where the dial may land — public addresses plus the platform pods and private ranges it names — so no approved name can resolve into the cluster or the metadata endpoint ([security-and-credentials](security-and-credentials.md#hitl-ext_authz)).

**L7 promotion.** An egress rule that narrows a host by path, method, or a port other than 443 is invisible to the L4 catch-all (it sees only SNI), so the rule's host must be *promoted* onto a TLS-terminating chain to be enforceable over HTTPS.
A rule that names port 443 and nothing else narrows nothing the catch-all cannot check — it dials 443, and its Check reads the request as TLS on 443 — so its host stays on passthrough, exactly as with no port.
The promotion signal is the Agent's L7 host list — per-agent intent, exactly like connection grants: promoting a host on one agent rolls only that agent's gateway, never a sibling's; an [Environment](environments.md#network-access) is the one exception, and carries its Owning Agent's list.
Promoted hosts get an uncredentialed L7 chain (gate sees method/path; nothing is injected) and extend the leaf certificate's SAN list.

That list is a pure projection of the agent's active rules: the api-server recomputes it from the rule set after every create, edit, and revoke and writes it wholesale, so a host is demoted (dropped from interception) as soon as its last narrowing rule is gone.
An Environment's list is projected from its Owning Agent's rules by the five-minute reconcile only, so a new Environment, or a rule its Owning Agent just narrowed, is inspected there within five minutes.
A roll follows any change to that set and nothing else, so the projection ships in the contract package: clients predict an interruption with the server's own rule, not the rule's shape.
Connection-derived rules are excluded — their host is already TLS-terminated by the connection's own credential chain.
Because each entry is interpolated into the gateway's Envoy bootstrap and cert SANs, the store's schema constrains each host to a DNS name, so a rule host cannot inject config into the owner's gateway.
That projection is a second write, in its own table, that does not share the rule's transaction — and cannot, on an install still on the custom resources — so a per-agent periodic reconcile re-derives it from the rules — converging a host whose write failed, or whose api-server died between the rule commit and the projection, without operator action.

A chain whose host is the telemetry collector's is dropped, logged as a warning — the collector's own stamping chain claims that server name, and two claiming one is a fatal Envoy config.
That host keeps neither credential injection nor L7 gating (see [observability](observability.md)).

A referenced SDS file missing from the mounted Secret is a fatal Envoy boot error, so the controller verifies each credential's SDS key against the Secret's data at render time and degrades that host to an allow-only chain (logged as a warning) rather than emit an unbootable bootstrap.
Requests to the host then go out uncredentialed — failing upstream auth for that host only — instead of crash-looping the whole gateway.
Stale Secrets written by since-replaced code paths are the known trigger.
The same render-time check covers the two connection inputs Envoy itself validates.
A host that is not a DNS name or a leading `*.` wildcard (a bare `*`, a partial wildcard, a space) gets no chain at all, since Envoy rejects it as a server name.
A header name that is not an RFC 7230 token degrades its host to allow-only.
Both are logged as warnings.
The Connections API refuses these inputs, and a value format without `{value}`, at create time; the render-time check covers Secrets that got past it.

That check covers a credential already known to be bad when the gateway is rendered.
A credential can also be revoked *after* it — disconnecting a connection deletes its Secret, and a gateway roll already in flight can carry the reference past the deletion.
A Secret mount is mandatory, so that pod never starts, and Kubernetes will not replace a pod that is not ready with the corrected configuration that follows seconds later: the gateway would keep its Service and lose all egress until an operator deleted the pod.
The controller therefore evicts gateway pods left running a configuration it has already superseded, whatever wedged them, and names that state on the gateway's readiness condition so it reads as a failure being repaired rather than a slow start.
Recovery costs a normal gateway restart.
The race itself is not closed — deletion is not atomic with the roll — so the eviction, not the ordering, is what bounds the harm.

A gateway that fails anyway — crash-looping, or wedged on a superseded configuration — leaves the machine side ready, so the agent still reads as running and chat works while its egress is down.
The agent view therefore carries the gateway's failure message apart from the agent's state, and the UI shows it as a warning next to that state.
Only hard failures count: a gateway that is starting, rolling, hibernated or parked over budget shows no warning.

**Rotation.** A credential rewritten in place — a rotation, or a refreshed OAuth token — needs no roll: Envoy watches the mounted SDS and credentials files and swaps the new value in.
The kubelet, though, rewrites a mounted Secret only when it syncs the pod, which on its own happens about once a minute.
So the controller watches the credential Secrets the api-server writes, keeping their metadata only, and on a change reconciles that owner's Agents.
The reconcile stamps the gateway pod with an annotation derived from the resource versions of the credential Secrets it mounts; a changed annotation makes the kubelet sync the pod at once.
That sync can come before the kubelet's own copy of the Secret has the new version, so the reconcile comes back about five seconds later and stamps a second annotation with the same revision, which syncs the pod once more.
The new value is therefore in use within about ten seconds.
The annotations carry no credential, the pod's spec and its StatefulSet's template stay unchanged so nothing restarts, and the gateway gains no access to the API.
If both stamps fail, the periodic sync still delivers the value within about a minute and a half, the upper bound of the pickup time.

A host's L7 chain can opt into HTTP/2 so credential injection also covers gRPC request streams (e.g. Modal); hosts default to HTTP/1.1 unchanged.

**Non-443 upstreams and streaming.** Per-host injection descriptors can carry three more chain-level attributes, for upstreams such as external Kubernetes clusters:

- **Upstream port** — the pinned cluster dials the declared port (default 443).
  Only L7 chains honor ports: the SNI-miss L4 catch-all always dials 443, since SNI carries no port, and allow-only chains forward via the dynamic forward proxy, which honors the inner request's own `Host:port`.
- **Upgrade tunneling** — chains that opt in tunnel HTTP Upgrade flows (WebSocket, and SPDY/3.1 for older Kubernetes clients), so `kubectl exec` / `port-forward` / `logs -f` work through the credential-injecting path.
  The credential rides the upgrade request and ext_authz gates it once; after the 101 the gateway splices bytes under a long tunnel idle timeout.
  Upgrade chains stay HTTP/1.1 — upgrades don't survive an HTTP/2 upstream leg.
- **Upstream trust** — chains validate the upstream against the system trust store, plus any CA the install names for a TLS-intercepting egress path (a corporate proxy, or the platform's own gateway when it runs in an agent).
  A connection carrying its upstream's own CA in its Secret (self-signed cluster CAs) is validated against that alone.
  SAN pinning is unchanged; the agent always trusts the platform MITM CA, never an upstream's.

**Path rewriting.** An injection descriptor can declare path prefix rewrites for its host: the chain matches those prefixes ahead of its catch-all route and swaps the prefix on the way upstream, after the ext_authz Check, so egress rules describe the paths the agent requests.
Both ends of a rewrite are whole path segments and the gateway drops any that are not, so a rewrite cannot reach past what the host's chain admits.
One prefix carries one replacement: conflicting Secrets keep the first and log the loser.

**Multiple injection steps per host.** A single host can carry more than one credential — either two different credentials (e.g. an API key and a tenant ID on distinct headers) or the same credential injected into both a header and a URL query parameter, for upstreams that authenticate off the URL.
The controller groups Secrets by host into one L7 chain with an ordered list of credential injectors; a step that targets a query parameter has its value moved into the URL instead, percent-encoded, and the carrier header never reaches the upstream.

**Two connections claiming one header.** Where two Connections inject one header on one host over paths that overlap, the header alone no longer says which account to act as.
Chains are cut by path scope as well as host: a route per scope carries only the injectors whose own scope covers it.
Where a scope is claimed twice, the [per-Connection address](connections.md#addressing-a-connection) picks one, by either carrier.
A Lua step ahead of every other filter on a Connection chain reads the address — the path prefix, the token placeholder in a claimed header or query parameter, or the access key ID of a SigV4 credential (below) — and marks the request with its Connection.
An injector skips when the marker names a rival on its header over an overlapping scope; on an Agent requiring addresses, unless it names its own Connection, so the request keeps its credential.
The prefix and marker are dropped on the way upstream.
A request naming no Connection on a contested scope is refused by that same step, not served from whichever credential sorted first; on an Agent requiring addresses every injector skips it already, so it goes upstream with no credential added and nothing is refused.
The gate reads the path with the prefix removed, so egress rules and approvals keep naming real paths.

**Path-scoped chains and the request path.** A route carrying a path-scoped credential matches whole path segments, so a scope of `/v1/messages` admits `/v1/messages/count_tokens` and not `/v1/messagesX`.
A scope that already ends in a separator matches as a plain path prefix, which ends at a boundary anyway — Envoy refuses a segment prefix whose last character is a separator.
Such a chain also normalizes the request path before it routes: dot segments and doubled slashes are resolved, and a path carrying an escaped slash is refused with a 400, so `/v1/messages/../../key/generate` cannot step out of the scope it matched.
A chain whose credentials are host-wide keeps the raw path, since an API that addresses objects with encoded slashes holds them at any path, and so does a signer's path scope.
A rewrite route keeps its plain prefix: it adds only the rewrite.

**Model-provider chains.** A chain whose credential comes from a model-provider Connection also carries the spend meter, directly after the address step and before the gate.
On such a chain the gateway gives each call an id the agent cannot set, sends that id to a LiteLLM proxy as `x-litellm-call-id`, removes the request's compression offer so that the reply stays readable, reads the usage in the reply without changing it, records the session and harness that the Model Router stamped, and sends a spend record per call to the api-server.
On every chain, the gateway removes that stamp before the request leaves.
A model call on such a chain may send nothing for 10 minutes before the gateway ends it, and so may every CONNECT tunnel of a gateway that has such a chain, unless a chain with upgrades gives the tunnels its 4 hours; other chains keep Envoy's 5 minutes.
The depth is on [spend-limits](spend-limits.md).
For an agent with web search control on, such a chain also sends each request's whole body with its check, and refuses a body too long to send whole ([web-search-control](web-search-control.md#the-gateway)).

**Checking a request body.** A Connection's Secret can ask for the body: its host's chain then sends each request's whole body with its ext_authz check, up to 4 MiB, far above one MCP tool call, and answers a longer body with a 413, since a body read in part could hide a tool call after the part that was read.
The Connections context asks for it on the MCP host of every MCP Connection with a Secret, whatever tool access its grants have, so a change of tool access restarts nothing ([connections](connections.md#connection)).
A Secret written before that asks for it when its Connection first limits tool calls, through a grant's tool access or the Connection's mode, and its gateway rolls once then.
Such a chain also sends the TLS server name the request came on: the chain and its credential are chosen by that name, while the Host header is the agent's to write, so the gate reads both.
Every other TLS chain of that agent, the Agent Key chain included, sends its server name too, so a TLS request that comes without one is from a gateway that has not restarted onto the check yet.
What a chain sends is part of what the gateway renders, so a Secret that starts to ask rolls that agent's gateway once, or replaces that agent's listener on an owner gateway.
The check also carries the address step's marker, set by the gateway and never by the agent, so the gate knows which Connection a request names.

## The Agent Key chain

An Agent opens an [Environment](environments.md#agents-at-the-gate) as itself because its gateway sends its key there; the Agent never holds it.

- **Its Secret.** The api-server writes one `agent-key` Secret per Agent while the Agent carries the platform's Environments egress rule, labelled with its owner and its Agent, its host pattern the environments domain, `*.<domain>`, and its one key, `sds.yaml`, the key as the credential injector reads it.
  The controller gives it to the gateway of the Agent its label names and no other, with no grant needed: on the owner gateway its key reaches the owner Secret under that Agent's prefix, as a connection's does.
  The controller's Secret watch reconciles that Agent when the Secret is written or deleted, so removing or restoring the rule reaches the gateway at once.
- **Its chain.** The Secret makes one chain, which takes the domain from any other chain that claims it, so a connection's credential never reaches the gate and the key never reaches a connection's upstream; a Secret whose host is not a `*.` wildcard, or that lacks its key, makes none.
  The domain joins the leaf's SANs as any chain's host does.
  Its filters are ext_authz, the injector — header `x-platform-agent-key`, overwriting whatever the agent sent — and the router.
  ext_authz still decides, so the owner's rule for the domain is what lets the request through.
  An install whose addresses are plain HTTP, as the local cluster's are, reaches the same filters: the proxy listener sends an authority of one label under the domain, any port, to an internal listener that runs them.
- **Where it goes.** The route sends every request to the api-server's public Service inside the cluster, plain HTTP, Host kept, WebSocket upgrades included, and never to an address the name resolves to: that works on a cluster whose environments domain resolves only from outside, and behind a proxy.
  A Host outside the domain is answered 421 at the gateway, before ext_authz, so the key reaches the gate and no other route of the api-server; `X-Forwarded-For` and `X-Real-IP` are removed, as the ingress would.
- **The port.** The gateway's egress policy admits the api-server's public port on every install; the routes that carry an owner's data authenticate their caller, as the ingress already sends the whole internet to it, and only the gateway reaches it, never the machine behind it.
  A few routes on that port answer without a bearer — health, readiness, the version, the auth config, the brand, the public testimonials and their photos, the terms, and the OAuth callbacks — and none of them serves an owner's data.
  The controller reads the domain and the port from `PLATFORM_ENVIRONMENTS_DOMAIN` and `PLATFORM_APISERVER_PORT`.

## The chain to the install's own Service

The [Connection that drives the install](connection-presets.md#platform-preset-this-install-itself) points at the api-server's own public Service, by the name that Service answers to inside the cluster.
The Agent dials that name over HTTPS, so the chain is an ordinary terminating one — the leaf names it like any other chain's host, and the install's own CA is what the Agent trusts — and its credential is injected on `/api/` exactly as any other's is.

What differs is the upstream: the chain is **pinned** to the [api-server's public Service](security-and-credentials.md#envoy-credential-injection) by name and port, over plain TCP that the ambient mesh carries, instead of dialing whatever the name resolves to.
So neither an Agent's `Host` header nor a name it caused to resolve can send that key anywhere but the Service the install published, and a peer Connection on the same name cannot move the port or the CA: the chain takes both from this Connection alone.
Its routes are the API paths alone — `/api/` in all its spellings, including the addressed one — and a request to any other path on that name is answered 404 at the gateway, never forwarded.
A peer Connection mounted on that name is dropped from the chain rather than merged, so nothing widens those routes, adds a second credential or rewrites a path on the install's own Service.
The chain also removes `X-Forwarded-For` and `X-Real-IP`: the api-server reads the first as the caller's address in its audit log, and an address the Agent chose is not one to write there.
That is what makes the route work on every install: a plain-HTTP one, like the local cluster's, has no public name to reach, and this chain never needs one.

**How the hop is protected.** The api-server's ingress needs no rule of its own for this: its public port is already admitted from anywhere in the cluster and HBONE from the agent namespace, and the key the chain injects is what authenticates the hop — a gateway whose Agents hold no such Connection has none to send, and the few routes on that port that carry no bearer serve no owner's data.
The chain terminates the Agent's TLS at the gateway and forwards inside the cluster, so the Agent's key is encrypted on the machine-to-gateway leg and then travels cluster-internal.
Its encryption there is the ambient mesh's: the gateway pod and the api-server are enrolled, and ztunnel carries the hop as mTLS under their workloads' identities.
An install that turns mesh enforcement off — `istio.enforce: false`, which only a local cluster may, and `--no-mesh` with it — enrolls nothing, and there the hop is plaintext inside the cluster, as every other in-cluster hop is.
Nothing about the chain validates the upstream's certificate: the upstream is a Service this install owns, and the pinning that matters is the name and port it was rendered for.

## Request signing

S3-compatible storage (IBM Cloud Object Storage, AWS S3, MinIO, Ceph) authenticates with SigV4: the client signs each request with its secret key, and the key itself never travels.
There is no header value the gateway could swap in, so for a Connection holding an HMAC key pair the gateway **re-signs the request** instead of injecting into it.
The agent holds a placeholder key pair — the Connection's token placeholder as the access key ID, a dummy secret ([connections](connections.md#addressing-a-connection)) — and the real pair exists only in the per-Connection Secret, mounted on the gateway pod as a credentials file.
On the wire, a request that names the Connection leaves with the real key ID, a fresh signature and an unsigned payload; a request on the same host naming any other key passes byte-for-byte untouched.

On the host's L7 chain a **signing step** sits after the injectors and before the forwarding filters, one per Connection with keys for that host.
It reads the pair from the mounted file only — no fallback to the environment, instance metadata or container credentials — and signs the request as the upstream will see it: the authority is the upstream host itself (with its port when not 443), the address marker is left out of the signed headers, and the payload is declared unsigned, so the signature covers the request line and headers and the body passes through unread.
Signing the upstream authority inside the step is what makes path-prefix addressing unsupported for these Connections — the prefix is stripped after the signature is computed, so the token placeholder is their only address.

Both the step and its guard (below) run only for a request naming the Connection — the address step reads the access key ID out of a SigV4 `Authorization` header as it reads a placeholder out of any other claimed header — and that gate holds whatever the Agent's require-addresses setting says.
Everything else on the host passes as it came: a request carrying a foreign key, an unsigned one, and the platform's own presigned artifact links, which can share an endpoint with a user's bucket.
Signers never contest a host: two storage Connections on one endpoint, or a signer beside a header injector, cut no refusal route and disable nothing, since each signs only the requests that name it.

Signing is bounded by the Connection's bucket.
The egress rules are the Agent's, not the Connection's: a storage Connection limited to one bucket beside another on the same endpoint with none would see a request naming it on a sibling bucket admitted by the wider Connection's rules.
So a **guard** ahead of each signing step carries its own Connection's path scopes — the same `/<bucket>`, `/<bucket>?…` and `/<bucket>/…` patterns its egress rules use — and refuses a request naming the Connection on any other path with a readable 403 that says the egress gateway, not the storage service, refused it, which paths the Connection is limited to, and that the request was not signed.
It matches the path as sent, the way the egress rule does — no decoding, no dot-segment folding, the bucket as the whole first segment, so `/<bucket>x` is outside — after stripping a path-prefix address as the rule check does.
A Connection without a bucket keeps signing the whole host, and the key's upstream role is the limit there.

The signed body has to be plain.
A client that streams an upload as `aws-chunked` — a `STREAMING-` content hash, signed or unsigned, with a trailing checksum — has produced a body the gateway cannot re-sign, so the same guard refuses such a request with a readable 400 saying the egress gateway, not the storage service, refused it, that it re-signs requests and cannot re-sign a streaming upload, and which client setting turns streaming off.
The profiles the platform writes already carry that setting ([connections](connection-presets.md#app-preset-s3-compatible-storage)), so the refusal reaches only a client that overrode them, as its own message rather than a signature mismatch from upstream.

Rotation needs no roll: the signing step watches the mounted credentials file, and a key pair rewritten in place by the Connections context — after it has re-proven the new keys against the endpoint — is in use within seconds, as any credential rewritten in place is (**Rotation**, above), with the agent's placeholders untouched.
Adding or removing the credentials file is a configuration change and rolls the gateway, as an SDS key appearing or vanishing does.
A credentials file the descriptor names but the Secret lacks, or a signing entry without its region or service, degrades the host to allow-only with a warning rather than rendering an unbootable gateway — the same answer a missing SDS file gets.

## Owner gateway

With `virtualization.gateway.perOwner` on, one gateway pod per owner serves every Agent of that owner in place of a gateway pod each.
It is off by default; with it on, everything above holds for every one of those Agents, and this section says what differs.
The trust model it rests on lives on [security-and-credentials](security-and-credentials.md#owner-gateway-identity).

**Identity is the agent's own Service.** Each Agent keeps its own gateway Service and ClusterIP, which its machine's allowlist and resolver name, so moving an agent changes no machine spec.
The controller gives each agent a slot on the owner gateway, a proxy port and a resolver port recorded on that Service, and the Service maps every port it declares onto that slot alone.
A ClusterIP carries nothing on a port it does not declare (measured on OVN-Kubernetes and k3s), so a guest pinned to its own address reaches only its own listener.
A slot belongs to its Service for the Service's whole lifetime, whether that Service is on the owner gateway, moved back to its own gateway, or left by an agent already deleted while its machine still runs, and only deleting the Service frees the slot, so a machine dialling its own ClusterIP never reaches the listener of the agent that takes the slot next.

**One Envoy, one listener per agent.** The owner gateway's bootstrap holds only what its agents share: the harness, object store, dynamic forward proxy and collector clusters.
Each agent's listener, internal listener and clusters, every name suffixed with the agent, are files Envoy watches beside it, along with the Lua bodies the chains read and the leaf's file source.
Each listener carries exactly that agent's chains, credentials, egress checks, spend meter, attribution and ext_authz destination, rendered as above.
An agent's listener accepts only connections from outside the pod.
The agents share the pod's loopback and its own address, so a dial through a sibling's forward proxy to either would otherwise enter that listener, checked as the sibling.
A change to one agent replaces only its own listener, which drains only its own connections; a file that does not load leaves the last good one serving.
The whole set, its credentials and its leaf file source live in one Secret of 1 MiB; an owner past it is refused with that reason, and its agents go back to their own gateways as they do with the flag off.
The refusal holds until what decides the owner's size changes (agents, grants, a credential value of another length, promoted hosts, Service addresses), so a refused owner is not re-rendered on every reconcile, nor when a connection only refreshes its token at the same length.
It is also re-checked on the first reconcile after ten minutes, so an owner that would now fit is admitted without waiting for its agents to change.
A refused render queues no reconcile of the owner's agents.
Once no agent is left on a refused owner's gateway it is deleted, and the deletes stop once two passes at least a minute apart find nothing, so a leaf that a cert-manager issuance already in flight writes back is still removed; one pass every 30 minutes then confirms it again.

**Harness guard.** The mesh sees one principal for all of the owner's agents, so it cannot keep one agent off a sibling's harness paths.
Each agent's listener sends the harness authority, by CONNECT or plain HTTP, into a guard that admits only that agent's own path prefix, normalizing the path and refusing escaped slashes first, and refuses anything else with a 403.
What it admits leaves stamped with the agent's name in a header that every other route of the owner gateway strips, and the agent's harness policy admits the owner principal only with that header naming the agent.
A request that reaches the harness address by another spelling, outside the guard, therefore carries no name and is refused at the waypoint.

**Credentials and leaf.** The controller copies the keys the gateway reads, from every Secret granted to any of the owner's Agents, into one per-owner Secret, each key prefixed with its Secret's name; a Secret not granted, or another owner's, never enters it.
The controller writes it only when its content changes, so a grant, a revocation or a rotation reaches the mounted files without a restart.
Its pod is stamped twice per content hash of the credentials in that Secret — a change to its files alone does not stamp it, since Envoy reads those as the volume updates — as an agent's own gateway pod is per revision (**Rotation**, above), so a rotation is in use as soon.
One leaf names every host any of the agents intercepts, from the same issuer, so a machine's CA is unchanged.
The resolver is one CoreDNS with one block per agent's resolver port, each answering with that agent's ClusterIP and reading its file again on change.
It reads one file of that Secret and is handed a volume of its own that projects that key alone, so a process in the resolver container can no more read a signing key than one outside the pod can.

**Readiness.** An agent's listener answers the gateway health path with a revision of what was rendered for it.
The pod's own readiness is the kubelet's probe of that path, which the mesh delivers from the fixed link-local source istio-cni rewrites a host probe to, so the owner gateway's ingress policy admits that source on the health port alone.
An agent moves onto the owner gateway only once the owner pod answers its revision; after the move its gateway readiness is that probe through its own Service, a stale listener reads as starting, and a failing owner pod gives every agent it serves that pod's failure.
Once moved, the agent's own gateway pod and the objects around it are removed.
Turning the flag off, or a refused owner, renders them again, and each agent moves back once its own gateway pod is ready.
Until then its policies still admit the owner gateway and the owner gateway still renders it, so its grants stay current; the owner gateway goes once no agent is left on it.
The controller renders the owner gateway after the runner call, so a machine's start never waits for it.

**One volume for the files and the credentials.** An owner gateway's files are in-place updates to a running pod, and a listener names the credential file its chain signs with, so the two must reach the pod together.
With one object per kind they do not: the kubelet projects a ConfigMap and a Secret on separate flips, and Envoy can read a listener that names a credential while the other volume still lacks it.
A credentials provider built then fails its first read, installs no watch, and never reads that file again, and Envoy accepts the listener regardless — so the health path answers the current revision while every request stays unsigned.
The gateway's bootstrap, listener, cluster and leaf-SDS files, its Lua bodies, its resolver Corefile, its credentials and its upstream CAs are therefore one Secret mounted as one volume.
The kubelet flips a projected volume once, all keys together, so a file that names a credential and the credential itself become visible at the same moment and no provider is built in between.
The leaf TLS files stay a Secret of their own: cert-manager writes them, a rotation changes their content rather than their names, and the leaf-SDS file that names them never moves.
One case the one volume does not close: a key the pod has never had.
The kubelet moves the volume's data into place before it publishes the new key at the path a listener names, so a listener that arrives in that same flip can still name a file whose pathname appears a moment later, and the provider built then never reads it.
The controller therefore keeps repair state, one small entry per agent that names a credential, written on the owner gateway Secret's annotation in the same apply as its data: the epoch that agent's credential key set last changed at, and the epoch its internal listener was last rebuilt for.
A repair is owed exactly when the second is behind the first, so the two numbers are always stored, and a pending repair survives a controller restart instead of reading as settled.
That state is relative to the last *applied* render: nothing is recorded by a render the owner discards, a wider render it refuses, or a write that failed, and a failed write therefore keeps its arrival and is detected again on the retry.
An arrival is that agent's own credential key set moving — a key granted, revoked or replaced — not the Secret's key set changing, so an agent just granted a key a sibling already published is an arrival of its own: the pod can deliver both writes in one flip, and that agent's listener would be built naming a pathname that appears in the same flip.
An empty credential set is a state the Secret really carried, not an absence: the first key an owner with no Connections ever gets is an arrival, and so is a key granted back after every key was revoked.
The agent's health revision encodes the epoch its key set last changed at, and the epoch a pod answered is what authorises its repair.
That is what makes a receipt belong to the arrival it repairs: revoking a key and granting it again can return the rendering to a content hash it had before, but it cannot return it to an epoch it has left.
The rebuild epoch stays out of the health revision, so a repair does not re-arm the offer that decided it and an owner settles.
A repair is written only on an answer that render itself took, from the sole owner gateway pod that is not terminating: a surge leaves a newer pod that mounted before the arrival and would take the arrival and its repair together, and an answer any earlier probe recorded proves only that some pod answered at some time.
So a probe that could not be made — two pods, no pod, no address, or a refused request — settles nothing, and the debt stays owed.
The receipt is taken before the render that would spend it, once per owing agent, on that agent's own proxy port, and at the pod's own address rather than through the Service, whose ordinary readiness probes would otherwise leave an answer that looks like a receipt.
Only a canonical answer counts: a pod still on the previous two-volume layout hashes its resources against a different credential root, so its own revision keeps its readiness, registered when the controller applies that layout, but never authorises a repair.
That registration belongs to the owner that applied the layout and covers that owner's whole membership, so one owner's render never makes another owner's old-layout pod stale, and a member that moved back has its registration retired with it: a revision nothing published any more must not carry it onto the owner gateway when it rejoins.
An agent whose debt is still owed reads as not ready, since a listener that answers the current revision proves the pod read the files, not that it rebuilt a provider it never built.
That layout projects its files and its credentials as two separately moving objects, so nothing about it can prove what a canonical pod has read; its repair is best effort until it rolls.
A rotation of a file the pod already has costs no rebuild, and an agent whose chains name none of the moved keys stays byte-identical.
The annotation is written from the applied render, restricted to the members that render kept, and pruned to them, so an agent whose files a partial refusal discarded leaves no state behind and the annotation is the size of the live state.
Each member's key set is recorded as a fixed-size digest rather than its file names: Kubernetes bounds all annotations of an object at 256 KiB independently of the data, so names would pass the Secret's own budget and still make the object unwritable.
A read of it that failed is retried rather than accepted as an empty state, and a Secret without it — a fresh owner, or one upgraded from the single-volume layout, whose pods roll onto fresh mounts — is a baseline recorded at epoch zero with no arrivals, written on the next apply; a key set that moves after that is an arrival.
An install that upgrades keeps the previous layout's ConfigMap and credentials Secret while a Deployment or a pod still mounts them, written with each render, and removes them once none does.
Those objects name the credential root that layout mounts (`/etc/envoy/credentials`), not the one-volume root, so a pod of that layout kept serving through a blocked roll reads files under paths it has.
A delete that failed is not reported as done: the objects are removed by a later render instead.

**A listener the pod refused.** The files still land in the pod after the controller writes them — usually in a second, but the kubelet's documented fallback for a changed Secret is its sync period plus its cache delay, up to about a minute and a half — and Envoy applies the resources of one read one at a time.
So it can accept an agent's outer listener, whose clusters it already has, and refuse its internal one, whose upstream cluster is still in the CDS file it has not read; the outer listener answers the current revision meanwhile, so nothing the controller reads says the chains are missing.
Unchanged files cannot repair that: the controller writes nothing for a render that changes nothing, so the pod is never handed them again.
The controller therefore decides what to write from an answer it recorded, never from the absence of a bad one.
A pod that answers the revision rendered for an agent has read the files, so the owner writes them once more, with a version of their own in place of the template's: the pod reads them again and everything it refused is offered again with what it names already on disk.
A pod that answers anything else — an older revision, or nothing, as a sleeping agent and a freshly started controller answer nothing — has not read them, so the owner writes them again on a wait that doubles from four seconds, six times, the last about two minutes after the first, past the kubelet's documented sync period and cache delay; past it the pod keeps the listener it has and a warning names the agent.
An offer changes files, not resources: every listener and cluster in them is byte-identical, so Envoy deduplicates what it accepted and no stream is drained for an offer.
A repair is different: it replaces the affected agent's internal listener, and destroying an internal listener closes the connections that listener held, so a repair does drain that agent's in-flight streams, and no other agent's.
One write carries every agent that is owed one, and no two offers land closer than two seconds, so an owner with many agents is not written once per agent; a grant or a revocation is written as soon as it is rendered, unthrottled.
Readiness tells the two apart only partly: a listener Envoy accepted answers the current revision whether or not the provider it built was ever able to read its file, and so does an outer listener whose internal resources were refused, while a container-level rejection or a listener never loaded reads as stale.
Signing that stays broken after the bounded offers is therefore a healthy-looking gateway, and it may produce no warning at all: the give-up warning covers an agent whose listener never came current, which this one is not.
What an operator has is the agent's unsigned requests and the failed read in the gateway's own log.

**Rolls.** The owner gateway is a one-replica Deployment that surges a new pod before the old one stops.
The new pod turns ready on a health listener that Envoy opens only once its first load of the agents' files is done.
The old pod sleeps out most of its grace before Envoy is signalled, serving the streams it holds while the new one takes new connections.
A template change that moves it onto the one files Secret is rendered, not applied on its own: the Secret is written first and an owner whose files are past the limit is refused, so its agents keep the pod that serves them while they move back.
The sweep that offers every existing owner its turn waits for the agent cache to sync: a cache that has not listed yet is not an owner with no agents, and rendering on that answer would write an empty set of listeners for a gateway whose Services still select it.
Only a template change (an image, the install's trust settings) rolls it, paced across owners by the same roll width as runner rolls (`rollout.maxConcurrent` runners, or `rollout.maxConcurrentPercent` of them); listener, credential and leaf changes never do.
A gateway already mid-roll holds one of the width's places, so a later template change replaces its stuck target in the place it holds rather than taking another: a fleet that shrinks under a stalled roll — owners removed, the share falling below the gateways stuck on it — still takes a corrective change, where counting its peers alone would leave every one of them blocked.
