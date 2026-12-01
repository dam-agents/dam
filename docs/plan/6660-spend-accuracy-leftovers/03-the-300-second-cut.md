# 03 — The 300-second cut

**Part of:** Leftover spend accuracy work after live IBM LiteLLM prices — see [README](./README.md)

## Context

Some OpenAI-format calls on IBM LiteLLM end at exactly 300 seconds.
Two hops of DAM's chain cut a silent call at that time (README, "Three limits of 300 seconds"): the gateway, where Envoy's default stream idle timeout of 5 minutes applies to every chain without upgrades, and the Model Router, where Node's `fetch` stops after 300 seconds without headers or without body data.
A reasoning model behind LiteLLM's OpenAI bridges can stay silent that long, and Codex probably has its own 300-second limit.
This slice finds which hop cut the calls already seen, and gives both DAM hops a 10-minute idle limit (D2).

## Implementation plan

Apply `/typescript-engineering` for the Router.

**Find which hop cut.**

1. On staging (HyperDX), search the gateway's access logs for model calls with the response flag `SI` and a `duration_ms` near 300000 (`envoy_bootstrap.go` already logs both fields), and the agent runtime's logs for the Router's `upstream unreachable (Headers Timeout Error)` and `upstream stream broke (…)` lines near 300 seconds.
   Note the harness, dialect and model of each; a cut that the harness made shows as the client closing the call (status 499 in the Router's record).
   Production data only through Petr.

   **Found (production, 30 days to 2026-12-01, through Petr's analytics agent):** no call was ended by its harness.
   All the calls of 295 to 310 seconds got no reply headers in 300 seconds.
   The Model Router ended 314 calls with its `headersTimeout` (the gateway logs `0`/`DC`, the harness gets the Router's 502 "Headers Timeout Error").
   The gateway ended 11 calls with `504`/`SI`: 2 IBM LiteLLM Messages calls on a metered chain, and 9 calls to `/zen/v1/chat/completions` through plain egress, which no Connection meters and which this slice does not change.
   The Router's calls were Curve Bender Messages calls (2026-11-04 to 11-18) and Curve Bender deployment Chat Completions calls (11-19 to 11-30); all were estimated with the model `unknown`.

**Gateway: a 10-minute idle limit on model chains.**

2. In `packages/controller/pkg/reconciler/envoy_bootstrap.go`, give a metered chain's route (`buildChainRouteAction`) an `idle_timeout` of 10 minutes, and give the outer CONNECT route (`genericRoute`) the same limit when the gateway has a metered chain, because the tunnel carries the call and its own idle timer would cut it first.
   A chain with upgrades keeps its 4 hours.
   Name the 10 minutes once, as a constant with its reason.
   Check that the owner gateway, which reuses these builders, gets the same limit.
3. Update the existing expectations that pin "no `idle_timeout`" on a chain without upgrades (`envoy_test.go`, `TestRenderEnvoyBootstrap_NonUpgradesChainOmitsTunneling` and its neighbours) to the new rule: a metered chain has the 10-minute limit, a chain that is neither metered nor upgraded has none.

**Router: the same limit, through the proxy.**

4. Build the Router's default `fetchImpl` once in `packages/agent-runtime/src/modules/model-router/compose.ts` from the `undici` package's `fetch` with an `EnvHttpProxyAgent({ headersTimeout, bodyTimeout })` of 10 minutes.
   It must be the env-proxy agent: the Router reaches every provider through `HTTPS_PROXY` (the gateway), and a plain `Agent` ignores the proxy, so no call would reach the gateway.
   Check that `NO_PROXY` (`localhost,127.0.0.1,::1`) and the platform CA (`NODE_EXTRA_CA_CERTS`, `NODE_USE_SYSTEM_CA`, `SSL_CERT_DIR`) still apply with it.
   Add `undici` to `packages/agent-runtime`'s `devDependencies` the way the repo adds dependencies ([mise tasks](../../guidelines/mise-tasks.md)): tsup bundles it, and 8.12.4 is already in the lockfile.
   undici's `fetch` type is not `typeof globalThis.fetch`, so the default needs one cast.
   The model route, the Bedrock route and the Bob passthrough (`compose.ts` passes `fetchImpl` to it) all use this default; the Router tests keep injecting their own.
5. In `brokeUpstream` (`model-router.ts`), log the error's `cause` message when there is one: undici ends a body that times out with `TypeError('terminated')`, so today the line cannot tell a timeout from a reset.
6. Update `docs/architecture/credential-gateway.md` (a metered chain and its tunnel have a 10-minute idle limit) and The Model Router in `docs/architecture/harness-config.md` (the Router ends an upstream call that sends nothing for 10 minutes).

**Report.**

7. Write in the PR body what step 1 found: how many 300-second cuts came from the gateway, how many from the Router, and how many from a harness, with their harness and dialect.
   If a harness's own limit (for example Codex's `stream_idle_timeout_ms`) causes some, name it; changing a harness's configuration is not part of this slice.

## Acceptance criteria

- [ ] The rendered gateway config gives every metered chain route, and the outer CONNECT route of a gateway with a metered chain, an `idle_timeout` of 10 minutes; upgraded chains keep 4 hours.
- [ ] The Router's model route, Bedrock route and Bob passthrough send their upstream calls through `EnvHttpProxyAgent` with 10-minute `headersTimeout` and `bodyTimeout`.
- [ ] A normal turn through the Router still completes, metered, on the local cluster.
- [ ] A harness closing a call still aborts the upstream call at once.
- [ ] The Router's "stream broke" line names the cause of an undici error.
- [ ] The PR body says which hop cut the 300-second calls already seen.
- [ ] `mise run //packages/controller:test`, `mise run //packages/agent-runtime:test` and `mise run check` pass.

## Smoke test

1. Run `mise run //packages/controller:test` and `mise run //packages/agent-runtime:test`.
2. A scratch script (in the session scratchpad, never committed), run with the repo's Node through `mise exec`, starts a local HTTP server that sends headers and a first chunk and then waits 310 seconds, and calls it once with the global `fetch` and once with the Router's new `fetchImpl` (no proxy env set, so `EnvHttpProxyAgent` goes direct).
   The global `fetch` fails at 300 seconds with a `BodyTimeoutError` cause; the new one completes.
   Run it in the background.
3. On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)) with an IBM LiteLLM Connection, run a normal turn in a session: it completes and its calls have `spend_calls` rows.
4. Start another turn and stop it after a few seconds: the Router's record of that call has status 499.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat steps 3 and 4 by hand.
