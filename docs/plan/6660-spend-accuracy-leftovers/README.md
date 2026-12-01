# Leftover spend accuracy work after live IBM LiteLLM prices

> Working plan — temporary, committed on the feature branch.
> Deleted once the feature ships.

**Issue:** https://github.com/dam-agents/dam/issues/6660

## Goal

#6596 removed the main causes of DAM counting more than IBM LiteLLM bills.
This feature closes the smaller items that stayed open after it.

- A person can trace each estimated call: its log line names its session, its harness and the Model Router's call id, and the Router's telemetry of that call names the model the harness asked for and Claude Code's request class.
  LiteLLM's own record of an IBM LiteLLM or Curve Bender call carries DAM's call id.
- A person who sees the model "unknown" can read what it means, in the docs and in `dam metrics`.
- Every streamed chat call through the Model Router reports its usage, so it costs what LiteLLM bills.
- No hop of the call chain cuts a silent model call at 300 seconds; the gateway and the Router give it 10 minutes.
- A deleted Connection leaves no price-read status behind.

## Approach

The pages this feature touches are [spend limits](../../architecture/spend-limits.md) (Meter, Prices, Estimates, Ledger), [harness configuration](../../architecture/harness-config.md#the-model-router) (the Model Router) and [credential gateway](../../architecture/credential-gateway.md).
Read them before a slice changes their behavior, and update them in the same slice.

**The path of a call.**
A harness sends each model call to the Model Router (`packages/agent-runtime/src/modules/model-router/services/model-router.ts`).
The Router stamps it with `x-platform-session`, `x-platform-harness` and `x-platform-call`, and sends it with Node's `fetch` to the provider's real HTTPS address (the Connection's base URL).
The agent's machine reaches that address only through `HTTPS_PROXY`, which is the agent's gateway (`NODE_USE_ENV_PROXY=1`, `packages/controller/pkg/reconciler/resources.go`).
The gateway (Envoy) carries the call in a CONNECT tunnel to the Connection's chain.
On that chain, the spend meter, a Lua filter rendered by `packages/controller/pkg/reconciler/envoy_spend_meter.go`, gives the call its own call id (`next_call_id`) and copies the stamps into the `platform.spend` dynamic metadata; the route removes the stamps before the provider.
The ext_authz check (`packages/api-server/src/apps/ext-authz/grpc.ts`) parses that metadata (`spend/infrastructure/spend-metadata.ts`) and starts the call's state in Redis (`spend/infrastructure/call-states.ts`).
The gRPC access log carries the metadata with the reply's usage to `spend/services/spend-ingest.ts`, which settles the call.
The Router also reports each call on its telemetry rail (`model-router/infrastructure/call-exporter.ts`) under the same Router call id, with the model the harness asked for (`platform.model.requested`), the harness, the status and whether it streamed.

**Three limits of 300 seconds.**
A model call that sends nothing for 300 seconds meets three limits of that length:

- **The gateway.** Envoy's connection manager has a stream idle timeout of 5 minutes when nothing sets it.
  The gateway sets a route `idle_timeout` (4 hours) only on chains with upgrades, which only Kubernetes Connections have (`envoy_bootstrap.go`, `buildChainRouteAction` and the outer CONNECT route), and sets no `stream_idle_timeout`.
  A cut shows in the gateway's access log with the response flag `SI` and a 408 or 504.
- **The Router.** Node's `fetch` (undici) stops a call that waits 300 seconds for its headers (`headersTimeout`) or 300 seconds between two parts of the body (`bodyTimeout`).
- **A harness.** Codex probably has a stream idle timeout of its own; this plan only reports it.

**Deploy.**
Slices 01 and 03 change the gateway's config, so the controller re-renders every Agent's gateway, which drains its connections.
Expect a burst of cut calls and estimates during the deploy.

## Decisions

Agreed with Petr while #6660 was grilled, then revised after an independent review of the plan, on 2026-12-01.

- **D1 — Calls that end before any reply.** The plan builds the tracing (01) and does not investigate the cause.
  That needs production data after the tracing ships.
- **D2 — The 300-second cut.** One slice (03) finds which hop cuts the calls already seen, and gives every hop a 10-minute idle limit, not an unlimited one.
  Claude Code (`API_TIMEOUT_MS`) and the Anthropic and OpenAI SDKs give up on a call after 10 minutes, so a longer limit helps almost no call and makes a hung provider's error come later.
  A call state in Redis expires after 2 hours, so a call that is silent for hours could be counted twice.
  Changed from 30 minutes after the production data showed that the Router's `headersTimeout` made 314 of the 325 cuts.
- **D3 — DAM's call id at LiteLLM.** The gateway sends its call id as `x-litellm-call-id` on every billable call to a LiteLLM Connection (`ibm-litellm`, `curve-bender`, `curve-bender-deployment`), and removes any value the agent sent on a chain that has a LiteLLM Connection.
  The id gets at least 64 random bits and loses the Lua table address it has today, because LiteLLM echoes the id back to the agent.
  It sends no `x-litellm-session-id`, because IBM does not return it, so nothing proves that LiteLLM keeps it.
  Only IBM's LiteLLM admins can look an id up, and LiteLLM may keep no record of a streamed call that was cut before its first chunk; the id serves answered and non-streamed calls first.
- **D4 — No model label.** A call with no reply keeps the model "unknown"; the docs and `dam metrics` explain it.
  Since #6596, such a call costs $0, and the web Usage view hides every row under $0.005, so a label would show almost nowhere.
  The "unknown" rows that do show are mostly calls whose record never arrived, which cost the payer's most expensive call; a model name next to that cost would mislead.
  The Router's telemetry already names the requested model under the Router call id, which 01 puts on the log line.
- **D5 — Chat streams without usage.** The Router sets `include_usage: true` on every streamed chat call, also over an explicit `false`.
  A client that sent `false` then gets one more last chunk with an empty `choices` list; clients that send no `stream_options` have received it since 2026-10-15.
  A call that skips the Router keeps today's estimate (the payer's most expensive call).
- **D6 — No drift alert.** The `platform.spend.proxy_cost.*` counters and the `spend.proxy_cost_mismatch` log line stay as they are, and the platform names no Slack channel.
  The comparison runs only on replies that carry LiteLLM's cost, and IBM's Messages streams carry none, so a defect like #6597 in a Messages stream would show only through a user.
  01 writes this blind spot into `spend-limits.md`.
- **D7 — Price-read status of deleted Connections.** The hourly read prunes the status rows of Connections it no longer lists, instead of the `ConnectionRemoved` saga.
  Nothing reads the table, so a row that stays up to an hour does no harm, and the prune also removes rows that earlier deletions left.

## Where this plan differs from the issue

| Issue says                                                                         | Plan does                                                                                                                  | Why                                                                                                                                                        |
| ---------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The team learns within a day when DAM's IBM LiteLLM costs stop matching LiteLLM's. | No alert. The comparison counters and the mismatch log line stay, and the docs name what they cannot see (D6).             | The platform names no Slack channel; delivery, if wanted, is ops configuration. Prices are read every hour, and the known upgrade defect (#6597) is fixed. |
| The causes of the calls that end before any reply are known.                       | Each such call can be traced to its session, harness, Router call id, request class and LiteLLM's record (D1, D3).         | Only production data, after the tracing ships, can show the cause.                                                                                         |
| A call with no answer shows the model that its request named.                      | The call keeps "unknown", which the docs and `dam metrics` explain; the Router's telemetry names the requested model (D4). | The web Usage view hides $0 rows, and a label on a high estimate would mislead.                                                                            |
| A chat stream without usage counts close to its real cost.                         | A chat stream through the Model Router counts its exact cost; a call that skips the Router keeps today's estimate (D5).    | The Router can change the request; the gateway reads no body.                                                                                              |
| The causes of the calls that end at 300 seconds are known.                         | The causes are named in the PR, and no hop cuts a silent call before 10 minutes (D2).                                      | The gateway, the Router and probably Codex each have a 300-second limit.                                                                                   |

## Sub-issues

| #   | Title                                             | Scope                                                                                                                                                                 | Depends on |
| --- | ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------- |
| 01  | ✅ Trace estimated calls                          | A random gateway call id sent to LiteLLM; session, harness and Router call id on `spend.call_estimated`; request class in the Router's telemetry; "unknown" explained | —          |
| 02  | ✅ Usage on every chat stream                     | `ensureStreamUsage` sets `include_usage: true` on every streamed chat call                                                                                            | —          |
| 03  | ✅ The 300-second cut                             | Find which hop cut; a 10-minute idle limit on the gateway's model chains and in the Router, through the proxy                                                         | —          |
| 04  | ✅ Prune price-read status of deleted Connections | The hourly read deletes the status rows of Connections it no longer lists                                                                                             | —          |

The slices are independent; implement them in this order, because 01 and 03 both change the controller and `credential-gateway.md`.

## Conventions & glossary

- **Stamp** — a header the Model Router sets on a forwarded call.
  The meter copies it only when it is at most 128 printable ASCII characters (`MAX_STAMP`), it serves display only, and the gateway removes it before the provider on every chain.
- **Gateway call id** — the meter's id for a call, which the agent cannot set; `spend_calls.call_id`.
- **Router call id** — the Router's `x-platform-call` stamp; `spend_calls.router_call_id`, and `platform.call.id` on the Router's telemetry.
- **LiteLLM Connection** — a Connection of the template `ibm-litellm`, `curve-bender` or `curve-bender-deployment`.
- **Idle limit** — the longest time a call may send nothing in either direction before a hop ends it.
- Apply `/typescript-engineering` for the api-server's spend module, the agent-runtime's Model Router and the CLI: Redis and Drizzle stay in infrastructure, and no slice adds a cross-module import or an event.
- Each new Lua parameter in `luaSpendMeterParams` starts with `local `, because `luaScript` turns parameters into globals in LuaDir mode.
- Comments follow [comment-guidelines](../../guidelines/comment-guidelines.md); run `mise run check:comment-types` after each slice.
- Docs follow [documentation-guidelines](../../guidelines/documentation-guidelines.md), one sentence per line; `mise run fix:markdown`.
- No new tests.
  Update only the existing expectations that a slice breaks.
  No test covers the meter's Lua, the spend ingest, `measureCall` or the price reader, so some acceptance criteria are checked by reading the code; they say so.
- No change to the web UI, so no QA profile or Design profile change.
- Run every tool through `mise run`.

## Whole-feature smoke test

On the local cluster ([`cluster-ops`](../../../.agents/skills/cluster-ops/SKILL.md)) with an IBM LiteLLM Connection granted to a test Agent (IBM's proxy needs the VPN):

1. Install the branch with `mise run cluster:install` (or `cluster:build` on a warm cluster).
2. Run a normal turn in a session on an IBM model.
   It completes, and its calls have `spend_calls` rows.
3. Stop a turn right after it starts.
   The api-server's `spend.call_estimated` line for that call names `sessionId`, `harness` and `routerCallId`.
4. From a shell terminal of the Agent, send a chat call through `$PLATFORM_MODEL_ROUTER_URL` with `curl -i` and the header `x-litellm-call-id: mine`.
   The reply's `x-litellm-call-id` is not `mine`, and it equals that call's `spend_calls.call_id`.
5. Send a streamed chat call with `"stream_options": {"include_usage": false}` through the Router.
   The last chunk carries `usage`, and the call's `spend_calls` row is not estimated and costs what the chunk's `usage.cost` says.
6. `dam metrics` explains "unknown" under SPEND BY MODEL when such a row is listed.
7. Insert a `provider_price_reads` row for a Connection id that does not exist.
   After the next hourly read (`spend.prices_read` log lines), the row is gone and the rows of live Connections stay.

## Delivery

Each sub-issue is one atomic commit.
The whole feature lands as a single PR for https://github.com/dam-agents/dam/issues/6660.
