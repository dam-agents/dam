# A held HTTPS request waits for the owner's answer

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6855 (epic #6828)

## Goal

When an agent reaches a site that no rule covers, the gateway holds the request and asks the owner.
The hold should last the 30-minute approval window.
Today a held HTTPS request to a site with no rule of its own ends long before that.
It ends at the site's own limit for an unfinished TLS handshake (16–121 s), or at the idle limit of the CONNECT tunnel that carries it (5 minutes, or 10 minutes on an agent with a metered model chain).
The owner's later "Allow once" then lets nothing through, and the agent sees a TLS error.

After this change, on a per-agent gateway, such a request waits until the owner answers, the client gives up, or the hold window ends.
An "Allow once" inside the window lets the request through.
Owners answer network approvals in the app at a median of 12 s and a 90th percentile of 9.5 minutes, so most answers now arrive while the request still waits.

## Approach

Read [`credential-gateway.md`](../../architecture/credential-gateway.md) and the egress gate in [`security-and-credentials.md`](../../architecture/security-and-credentials.md#the-egress-gate) first.
[`slack-owner-requests.md`](../../architecture/slack-owner-requests.md) owns how a hold is decided and how it ends.

### Three timers end the hold today

A held HTTPS request to a site with no rule goes through the internal listener's L4 catch-all chain: network ext_authz, then `sni_dynamic_forward_proxy`, then `tcp_proxy` (`buildL4CatchAllChain`).
Three timers end it early, and the change removes each one on per-agent gateways.

1. **The site closes the connection.**
   The tcp_proxy dials the site as soon as the connection arrives (Envoy's default `IMMEDIATE` mode).
   The network ext_authz filter holds the agent's ClientHello until the owner decides, so the site waits for a hello that never comes and closes the connection.
   Fix: `upstream_connect_mode: ON_DOWNSTREAM_DATA` with `max_early_data_bytes`.
   The tcp_proxy then dials only from its own `onData`, which Envoy calls only after ext_authz lets the data through.
   A denied request never reaches the site.
2. **The DNS cache forgets the address.**
   `sni_dynamic_forward_proxy` resolves the name when the connection arrives.
   A cache hit does not refresh the entry; only a dial does.
   Envoy's default `host_ttl` is 5 minutes, so an allow after that finds no host, and the connection fails after the "Allow once" was spent.
   Fix: per-agent gateways keep an address for the hold + 60 s, the same value as the ext_authz timeout.
   They also raise `max_hosts` to 8,192 and refresh a kept address at most once a minute (`dns_min_refresh_rate`), so the longer keep does not multiply DNS queries.
3. **The CONNECT tunnel times out.**
   Every machine gets `HTTPS_PROXY` and `HTTP_PROXY` (`agentPlatformEnv`, applied in `vm_agent.go`), so Python `requests`, curl, Node and Java send HTTPS as CONNECT.
   The outer listener's CONNECT route (`genericRoute` in `buildOuterRoutes`) ends a quiet stream after 300 s, 600 s on an agent with a metered chain, or 14,400 s with an upgrade chain.
   Nothing moves while the request waits.
   Fix: the CONNECT route's idle limit becomes the hold + 60 s, unless an upgrade chain already sets 14,400 s.
   A model stream still ends at its own 600 s on the metered chain's route.

### Owner gateways keep their DNS cache

An owner gateway (`virtualization.gateway.perOwner`, off by default) is one Envoy for all of an owner's agents.
It reads its bootstrap once, at start.
Its static forward-proxy clusters and every agent's watched listener name the same DNS cache, `dns_cache`.
Envoy v1.40.2 refuses a listener whose cache settings differ from the cache that is running ("config specified DNS cache 'dns_cache' with different settings").
Nothing restarts an owner gateway when only its bootstrap changes, and the old and the surged pod read one Secret, so a roll cannot hand over new settings safely.

So an owner gateway keeps today's cache settings byte for byte.
It takes changes 1 and 3 through its listener file, with no restart.
On an owner gateway, an answer after about 5 minutes still fails.
A safe roll would need a new cache name and the forward-proxy clusters moved into the watched cluster file; that is out of scope.

### How running gateways take the change

A per-agent gateway restarts on any change to its bootstrap bytes (`stampBootstrapRev`): a few seconds without network, and open streams are cut.
A sleeping agent's gateway takes it on its next wake.
An owner gateway reloads its listener file, and Envoy drains the open connections of each replaced listener.

`ON_DOWNSTREAM_DATA` exists since Envoy 1.37.
The default image is 1.40.2; an install that pins `envoyImage` below 1.37 gets gateways that refuse their config.

## Decisions made while planning

- **Scope is HTTPS holds to sites with no rule, on per-agent gateways.**
  Raising Envoy's 5-minute stream idle limit on the other hold routes (plain HTTP, path-rule chains, MCP chains) is out.
  Most clients give up before 5 minutes, and the raise would make a hung server hold a client with no timeout for 31 minutes.
- **The CONNECT route's idle limit is raised.**
  Without it, connecting after the check gives proxied clients 5 or 10 minutes, not the window.
- **Owner gateways do not roll** and keep today's DNS-cache settings.
- **The DNS keep is the hold + 60 s, not a shorter compromise.**
  A shorter keep turns any later answer into "allowed" plus a failed connection, with the "Allow once" spent.
- **"Allow once" keeps its meaning.**
  Issue #6987 decided on 2026-12-01 that a late "Allow once" does not serve the next identical request for every owner, "because it changes what an approval covers".
  That issue owns the honest web UI for an approval whose request already ended.
- **Holds are not capped at about 4.5 minutes with a readable answer.**
  That would change the 30-minute hold that #6287 decided.
- **The PR says "Part of #6855".**
  The issue stays open for its idle-limit question.

## Known limits (departures from the issue)

- Plain-HTTP, path-rule and MCP holds still end at Envoy's 5-minute idle limit with a 504.
  An MCP approval card still counts down to 30 minutes.
- A held web search on a metered model chain still ends at 10 minutes, because that route keeps 600 s.
- On an owner gateway, an answer after about 5 minutes spends the "Allow once", and the connection fails.
- A refused HTTPS request to a site with no rule still ends as a closed connection, which looks like a network failure: the L4 chain cannot carry a response body.
- A late "Allow once" still lets nothing through for an owner without Slack owner requests (#6987).
- A site that is down, refuses connections or does not resolve now asks for approval first, and fails only after "Allow".
- A new connection to a site with no rule opens 7–16 ms later (measured in the issue).
- A hold window that restarts when a request moves to a Slack turn can outlive the address's keep time; an answer after that fails.
- Clients that give up first gain less: WebFetch at 60 s, the Bash tool at 120 s, the Codex and Pi shells at 300 s, Go's default HTTP client after 10 s of TLS handshake.
- Watch after release: the load on the cluster's DNS, and the 1,024 open egress checks each agent's check cluster allows.

## Conventions & glossary

- **Hold window:** `apiServer.approvalHoldSeconds` (1,800 s), read by the controller as `cfg.ExtAuthzHoldSeconds`.
  The ext_authz timeout is the hold + 60 s (`ExtAuthzTimeoutSeconds` in `newBootstrapParams`); the DNS keep and the CONNECT idle limit reuse that value.
- **Per-agent gateway:** the gateway StatefulSet of one agent, rendered by `renderEnvoyBootstrap`.
- **Owner gateway:** one Deployment per owner, rendered by `renderOwnerGateway`, with listeners and clusters in watched files.
- **L4 catch-all chain:** the internal listener's last chain, for a server name no other chain serves.
- **CONNECT route:** `genericRoute` in `buildOuterRoutes`, which tunnels a CONNECT to the internal listener.
- The change is Go in `packages/controller` plus architecture pages; no TypeScript and no UI.
  Follow [`docs/guidelines/code/index.md`](../../guidelines/code/index.md), [`comment-guidelines.md`](../../guidelines/comment-guidelines.md) for every comment, and [`documentation-guidelines.md`](../../guidelines/documentation-guidelines.md) for the pages.
  Apply `/typescript-engineering` only if the work turns out to touch server-side TypeScript.
- Use `mise run` for every build, check and cluster step.

## Whole-feature smoke test

The feature is one slice, so its smoke test is [01's](./01-held-https-window.md#smoke-test).
On the PR, the owner-gateway e2e lane (`e2e-owner-gateway` in `.github/workflows/e2e.yml`) must also run and pass.

## Delivery

The slice is one atomic commit.
The feature lands as a single PR, part of https://github.com/dam-agents/dam/issues/6855.
