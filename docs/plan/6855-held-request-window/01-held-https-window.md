# 01 — A held HTTPS request waits the whole hold window

**Part of:** A held HTTPS request waits for the owner's answer — see [README](./README.md)

## Context

A held HTTPS request to a site with no rule of its own ends long before the 30-minute hold window.
The site closes the connection that the gateway opened too early, the DNS cache forgets the site's address after 5 minutes, and the CONNECT tunnel that carries most clients' HTTPS times out after 5 or 10 minutes.
This slice removes all three timers on per-agent gateways: the gateway connects only after the egress check allows, keeps the address for the hold, and keeps the CONNECT tunnel open for the hold.
Owner gateways take only the listener-level changes and keep today's DNS-cache settings byte for byte.
The README explains why each timer fires and why owner gateways cannot take the new cache settings.

## Implementation plan

Main moves fast in these files, so the steps name functions, not line numbers.
All code is in `packages/controller/pkg/reconciler/`.

1. **Carry the DNS-cache settings as a parameter.**
   - In `envoy_bootstrap.go`, `dnsCacheConfig()` takes the cache settings, for example from a new field on `bootstrapParams`.
     Its zero value must render exactly today's `{"name": "dns_cache", "dns_lookup_family": "V4_PREFERRED"}`.
   - Pass the same value to every place that renders a `dns_cache_config`: `buildL4CatchAllChain` (the `sni_dynamic_forward_proxy` filter), `dynamicForwardProxyHTTPFilter` (called from `buildOuterListener` and `buildChainHTTPFilters`), and `dynamicForwardProxyCluster` (the three clusters `gatewayClusters` adds).
     All of them must agree inside one Envoy, or Envoy refuses the whole config.
   - Set the per-agent value only in `renderEnvoyBootstrap`, after `newBootstrapParams` returns.
     Do not set it in `newBootstrapParams`: that function also feeds `ownerAgentParams` and the owner bootstrap that `renderOwnerGateway` renders with no agents.
     A pod booted from an owner bootstrap with the new settings would refuse every listener written after it.
   - The per-agent value: `host_ttl` of `ExtAuthzTimeoutSeconds` seconds (the hold + 60 s), `max_hosts` 8192, `dns_min_refresh_rate` 60s.
   - No unit test runs Envoy's own config validation, so the smoke test must boot both a per-agent and an owner gateway.
2. **Connect after the check.**
   - In `buildL4CatchAllChain`, give the tcp_proxy `"upstream_connect_mode": "ON_DOWNSTREAM_DATA"` and `"max_early_data_bytes": 65536`.
     This is listener config, so owner gateways take it too, through their listener file.
   - `max_early_data_bytes` is where Envoy pauses reading, not a cap: nothing is dropped when the buffer fills.
     64 KiB covers a large ClientHello with post-quantum key shares and session tickets.
   - Leave the tcp_proxy of `acceptTransparentTLS` (`machine_egress.go`) as it is.
     It dials the internal listener, not the site, and its default idle limit of 1 h is longer than the hold.
3. **Lift the CONNECT tunnel's idle limit.**
   - In `buildOuterRoutes`, `genericRoute` today gets `14400s` with an upgrade chain, `modelCallIdleTimeout` (600 s) with a metered chain, and nothing otherwise, which leaves Envoy's 300 s.
   - Make it `14400s` with an upgrade chain, and `ExtAuthzTimeoutSeconds` seconds (the hold + 60 s) in every other case, which also covers the metered case.
   - Keep `buildChainRouteAction` (600 s metered, 14,400 s upgrades) and every other route as they are.
   - Rewrite the comment on `modelCallIdleTimeout`.
     It says the limit applies "on a metered chain and on the CONNECT tunnel that carries it"; afterwards it applies only to the metered chain.
4. **Bump both template revisions.**
   - `envoyBootstrapTemplateRev` in `envoy.go`: take main's current number + 1, for example `v36-connect-after-check`.
     A per-agent gateway already restarts on any change to its bootstrap bytes (`stampBootstrapRev` in `gateway.go`); the bump keeps the convention.
   - `ownerGatewayTemplateRev` in `owner_gateway_envoy.go`: next number, for example `o7-connect-after-check`.
     It restarts no pod.
     It moves every agent's listener revision, so the controller writes the new listener files and checks each listener's answer.
     Changing an `owner_gateway*` file also makes the PR run the owner-gateway e2e lane (`packages/e2e/integration/pr-scope.json`).
5. **Fix the comments and pages that this changes or that were already wrong.**
   - `machine_egress.go`, the `UNIT_BOUNDARY_DESCRIPTION` on transparent egress: "a denied host is never resolved anywhere" is wrong.
     The gateway's SNI forward proxy resolves the name when the connection arrives, before the check.
     Its claim that every chain that dials a host of the agent's choosing checks egress first becomes true with step 2.
   - `docs/architecture/credential-gateway.md`:
     - Step 5 of the request flow: the catch-all dials the site only after the check allows it, so a denied request never reaches the site.
     - Add how long a held request waits, in a few sentences: a per-agent gateway keeps the site's address and the CONNECT tunnel for the hold; other routes keep Envoy's 5-minute idle limit, so plain-HTTP, path-rule and MCP holds end there; metered model chains keep 600 s.
     - Owner gateway section: an owner gateway keeps Envoy's DNS-cache settings, because the cache is fixed when Envoy starts, Envoy refuses a listener with other settings, and nothing restarts the pod for a bootstrap change.
       So a held HTTPS request there fails when answered after about 5 minutes.
     - Name the Envoy minimum, 1.37.
     - Update `Last verified:`.
       Keep the additions short; architecture pages have a size cap.
   - `docs/architecture/security-and-credentials.md`, "The egress gate": the bullet "A request with nobody attached to decide is refused at once" contradicts `decideHold` (`packages/api-server/src/modules/approvals/domain/owner-request-route.ts`).
     A request is held by default.
     It is refused at once only for a web search of a scheduled session, a Slack turn whose starter chose not to wait, and a channel turn that nobody attends.
     Rewrite the bullet and link [slack-owner-requests](../../architecture/slack-owner-requests.md) for the rules.
   - `docs/architecture/slack-owner-requests.md`, after "A hold ends when the owner answers, the client gives up, …": add that a gateway limit can end the request first, with a link to credential-gateway.
   - Run `mise run fix:markdown` and `mise run check:comment-types`.

## Acceptance criteria

- [ ] A rendered per-agent bootstrap has, on the L4 catch-all tcp_proxy, `upstream_connect_mode: ON_DOWNSTREAM_DATA` and `max_early_data_bytes: 65536`.
- [ ] In a rendered per-agent bootstrap, every `dns_cache_config` (the SNI filter, both HTTP forward-proxy filters, the three forward-proxy clusters) is identical and carries `host_ttl` = hold + 60 s, `max_hosts: 8192` and `dns_min_refresh_rate: 60s`.
- [ ] A rendered owner gateway (bootstrap, listener file and the bootstrap with no agents) carries today's `dns_cache_config` byte for byte, and its catch-all tcp_proxy has `ON_DOWNSTREAM_DATA`.
- [ ] The CONNECT route's `idle_timeout` is the hold + 60 s, or `14400s` with an upgrade chain; metered chain routes keep `600s`, upgrade chain routes keep `14400s`.
- [ ] `envoyBootstrapTemplateRev` and `ownerGatewayTemplateRev` are bumped.
- [ ] The comments and pages in step 5 say what the code does.
- [ ] `mise run //packages/controller:test`, `mise run //packages/controller:check:lint`, `mise run //packages/controller:check:format`, `mise run check:comment-types` and `mise run check` pass.

## Smoke test

Use the local cluster, following the [`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md) skill, with a controller built from this branch.
Use an agent whose network access asks for approval on unknown sites, and an open chat with it.

1. **The rendered config.**
   Read the agent's gateway bootstrap ConfigMap (`<agent>-envoy-bootstrap`) through `mise run cluster:kubectl`.
   Expect the values of the first four acceptance criteria.
2. **A proxied client waits past 10 minutes.**
   Ask the agent to run `python3 -c "import requests; print(requests.get('https://www.iana.org/'))"`.
   Python `requests` honours `HTTPS_PROXY`, so this takes the CONNECT path.
   Do not answer for 11 minutes, then press "Allow once".
   Expect `<Response [200]>`.
   Today this fails after about 16 s.
3. **A raw-TLS client waits past 10 minutes.**
   Ask the agent to run `python3 -c "import requests; s = requests.Session(); s.trust_env = False; print(s.get('https://en.wikipedia.org/'))"`.
   Answer after 11 minutes with "Allow once".
   Expect `<Response [200]>`.
4. **A deny still refuses.**
   Repeat step 2 with another host that has no rule, and press "Deny".
   Expect a connection error at once.
5. **Model calls still work.**
   Have the agent finish an ordinary turn after the gateway restart.
6. **The owner gateway takes the change.**
   Install with `virtualization.gateway.perOwner` on (see `cluster-ops`), from main first, then upgrade to this branch.
   Expect the controller log to show no "owner gateway: its pod has not loaded the files rendered for its agents" warning, and the agent's network to work.
   Repeat step 2 with an answer within 3 minutes and expect `<Response [200]>`.
7. **CI.**
   The owner-gateway e2e lane runs on the PR and passes.

Run these yourself, then print a short manual smoke-test guide so the user can confirm them by hand.
