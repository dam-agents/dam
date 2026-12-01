# 01 — Trace estimated calls

**Part of:** Leftover spend accuracy work after live IBM LiteLLM prices — see [README](./README.md)

## Context

A few hundred IBM LiteLLM calls a day close before the provider answers, and nobody can tell where they come from.
The `spend.call_estimated` log line names the gateway call id, the agent and the Connection, but not the session, the harness or the Router call id that links it to the Router's telemetry.
LiteLLM keeps a call id that the client sends in `x-litellm-call-id` (tested on IBM's 1.108.4, `/v1/chat/completions` and `/v1/messages`).
This slice makes each estimated call traceable from both sides, and explains the model "unknown" where a person meets it (D1, D3, D4, D6).

## Implementation plan

Apply `/typescript-engineering` for the TypeScript changes.

**Gateway: a random call id, sent to LiteLLM.**

1. In `packages/controller/pkg/reconciler/envoy_spend_meter.go`, rebuild `next_call_id` from the time, at least 64 random bits and the counter, and drop `WORKER`, the address of a Lua table: LiteLLM echoes the id back to the agent, which must not learn the Envoy process's memory addresses.
   Draw the random part once per Lua worker, when the script loads, from `/dev/urandom` through `io.open` (Envoy's Lua state runs `luaL_openlibs`, so LuaJIT's `io` and `os` load; confirm it in the gateway).
   If the read fails, keep an internal id from the time and the counter, send no `x-litellm-call-id`, and log once.
   Never render a random value into the bootstrap from Go: a new value at each reconcile would change the config and roll the gateway.
2. Add a Go list of the LiteLLM templates (`ibm-litellm`, `curve-bender`, `curve-bender-deployment`) next to `meteredProviderTemplates` in `envoy.go`, and pass it to the Lua as a set in `luaSpendMeterParams` (each parameter line starts with `local `).
3. In `envoy_on_request`, on a billable call on a chain that has a LiteLLM Connection: remove the request header `x-litellm-call-id`, then, when the call's Connection is a LiteLLM Connection, set it to the call id.
   So the agent never sets the id LiteLLM records, also on a call that names no Connection.

**api-server: the log line names the session, the harness and the Router call id.**

4. Add `harness` to `CallMeta` in `packages/api-server/src/modules/spend/infrastructure/call-states.ts` (a new `m_harness` hash field, written in `started` and read back like `m_router_call`).
   `SpendCall` derives from `CallMeta`, so the field reaches the gate; add `harness: spend.harness` where `packages/api-server/src/apps/ext-authz/grpc.ts` lists the `spendCall` fields.
5. In `spend/services/spend-ingest.ts`, give `logEstimate` three more fields: the stamped `sessionId`, `harness` and `routerCallId`.
   The record path takes them from the `CallRecord`; `settleReleased` takes them from `state.meta`.
   Log the stamped session, not the checked `row.sessionId`, because the checked one is empty when DAM does not know the session, and the stamp is what a person traces.

**Model Router: the request class in its telemetry.**

6. Add Claude Code's request class (`x-claude-code-request-class`, `REQUEST_CLASS_HEADER` in `model-router/domain/session-of.ts`) to the Router's call record in `model-router/services/model-router.ts`, on the model route, and export it as `platform.request_class` in `model-router/infrastructure/call-exporter.ts`, only when the header is present.
   It shows whether the calls that end before any reply are Claude Code's side calls (auxiliary, subagent, side reply) or main turns.

**"unknown" explained.**

7. In `packages/cli/src/modules/metrics/commands/show.ts`, print one line under SPEND BY MODEL when a row's model is `unknown`: the provider named no model, because the call ended before any reply, its record never arrived, or the gate refused it.

**Docs.**

8. `docs/architecture/spend-limits.md`:
   - **Meter, On the request:** the call id carries a random part, and on a LiteLLM chain the meter sends it to the provider as `x-litellm-call-id`, over any value the agent sent.
   - **Estimates:** the `spend.call_estimated` line also names the stamped session, the harness and the Router call id.
   - **Ledger** (and the Recorded refusal paragraph, which says a refusal counts "under an unknown model"): what the model `unknown` means.
   - Where the page describes the comparison with LiteLLM's cost (`spend.proxy_cost_mismatch`): it covers only replies that carry LiteLLM's cost, and IBM's Messages streams carry none, so a fault in how a Messages stream is counted shows in no counter.
9. `docs/architecture/credential-gateway.md`: the sentence that lists what the meter does on a chain ("gives each call an id the agent cannot set…") says a LiteLLM proxy receives that id.
10. `docs/architecture/harness-config.md`, The Model Router: the sentence "Each call is reported once on the telemetry rail with …" also names Claude Code's request class.

## Acceptance criteria

- [ ] Every billable call to a LiteLLM Connection reaches LiteLLM with `x-litellm-call-id` equal to its `spend_calls.call_id`, also when the agent sent its own value.
- [ ] A call to any other provider gets no `x-litellm-call-id` from the gateway, and on a chain with a LiteLLM Connection the agent's own value never reaches the provider.
- [ ] The call id holds no memory address and at least 64 random bits drawn per Lua worker (code reading, plus two ids from two gateways compared by eye).
- [ ] The rendered Envoy config is the same on two reconciles of an unchanged Agent (code reading: no random value in Go).
- [ ] Each `spend.call_estimated` line names `sessionId`, `harness` and `routerCallId` when the Router stamped them, for a recorded call and for a call whose record never arrived.
- [ ] The Router's telemetry of a Claude Code side call carries `platform.request_class`.
- [ ] `dam metrics` explains `unknown` under SPEND BY MODEL when such a row is listed.
- [ ] `mise run //packages/controller:test`, `mise run //packages/api-server:test`, `mise run //packages/agent-runtime:test`, `mise run //packages/cli:test` and `mise run check` pass.

## Smoke test

1. Run the package test suites above.
2. Install the branch on the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)) with an IBM LiteLLM Connection on a test Agent.
3. From a shell terminal of the Agent, send a non-streamed chat call through `$PLATFORM_MODEL_ROUTER_URL/v1/chat/completions` with `curl -i` and the header `x-litellm-call-id: mine`.
   The reply's `x-litellm-call-id` is not `mine`, it has no memory address in it, and it equals the `call_id` of that call's `spend_calls` row.
4. In a Claude Code session on an IBM model, stop a turn right after it starts.
   The api-server's `spend.call_estimated` line for that call names `sessionId`, `harness` and `routerCallId`.
   The Router's telemetry record with that `platform.call.id` names the requested model and, for a side call, its request class.
5. Run `dam metrics` for the test Agent on a day with an `unknown` row; the explanation line shows.

The implementing agent runs these steps, then prints a short manual guide so the user can repeat steps 3 to 5 by hand.
