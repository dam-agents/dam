# Logging

Last verified: 2026-12-01

## Overview

The api-server logs through a single process-wide **Pino** logger ([`packages/api-server/src/core/logger.ts`](../../packages/api-server/src/core/logger.ts)), configured once at startup from the `info`-default log level.
Output is one JSON object per line on stdout; the common levels `error/warn/info/debug` are the only knob — there is no per-feature toggle.
Visibility is the operator's level choice, governed the usual way.
Every line also carries the server's `appVersion` as a base field, stamped once at logger configuration, so a line attributes to a build across restarts and upgrades.

When operational telemetry is enabled (see [observability](observability.md)), the same records do double duty: lines logged inside a traced request gain `trace_id`/`span_id` fields, and every record is additionally exported over OTLP with trace correlation.
The stdout stream is otherwise unchanged, and without a configured OTLP endpoint the logger behaves exactly as described above.

The logger's first and primary consumer is a **security audit trail**: a structured record at every security-relevant decision point, so a forensic investigation can reconstruct *who did what, to what, and whether it was allowed*.
The trail is the orthogonal counterpart to [usage-tracking](usage-tracking.md): usage is **pseudonymized analytics** in Postgres (a database leak yields opaque hashes); the audit trail is **real-identity forensics** on stdout (an investigator can attribute directly).
The two never share actor handling.

## The audit record

`securityLog(level, event, fields)` ([`core/security-log.ts`](../../packages/api-server/src/core/security-log.ts)) is a thin, typed wrapper over the Pino logger — not a new level or stream.
The dotted `event` (e.g. `egress.decision`, `secret.create`, `authn.deny`) is the log message; the fields are merged into the line:

- **`category`** — the coarse class (`authn`, `authz`, `egress`, `approval`, `authz-list`, `credential`, `channel`, `resource`, `privileged`).
  Kubernetes merges stdout and stderr into one pod log, so a shipper isolates the trail by **filtering on this field**, not on the stream.
- **`actor` / `actorKind`** — the raw (un-pseudonymized) Keycloak `sub`, an agent id, `system:<component>`, or `null`; tagged `user | agent | system | external`.
- **`result`** (`success | failure`) and **`decision`** (`allow | deny | hold | expired`) are **separate axes** — an execution failure is not a policy deny, so the canonical "show me every deny" query stays unambiguous.
- **`correlationId`** ties a multi-site flow together.
  A credentialed-egress hold (`egress.hold`), the human verdict (`approval.verdict`), and the resolved decision (`egress.decision`) all carry the same pending-approval id.
- **`agentId`, `target`, `sourceIp`, `reason`, `detail`** round out the line.
  `detail` is shallow and value-free.

**Level mapping:** deny/fail → `warn`, allow/success/mutation → `info`, internal failure on a security path → `error`.

**Redaction is the caller's contract.** Records never carry token/secret/PAT values, refresh tokens, raw JWTs, or raw prompts — only metadata (`hasRefresh`, `secretId`, env key *names*, byte counts, a resolved file path).
The bus saga projects explicit fields per event rather than spreading a domain event, so payload content can never leak into a record.
The logger also censors a few well-known credential keys as defense-in-depth, and the WS edge strips `?token=` before logging a path.

## How the trail is produced

Two disjoint mechanisms feed the one logger:

- **Bus saga** ([`modules/audit`](../../packages/api-server/src/modules/audit)) — subscribes the in-process domain event bus for the discrete success/observation events that already carry a real actor: `ChannelTurnRelayed`, `ScheduleFired`, and `FilesImported`.
  It mirrors the usage `persist-activity` saga shape, but only for events that occur at most once per action — it deliberately does **not** subscribe `UserAuthenticated`, which fires on every authenticated request (the usage saga consumes that one, collapsing it to a single row per day).
- **Direct calls** at every decision/denial/mutation site not on the bus — the majority, and all denials.
  Each site logs at the application/service layer or the transport edge, where the actor is in scope; never in the pure domain layer.

## Coverage

| Surface | Representative events |
|---|---|
| Auth edge | `authn.deny` (bad/missing token), `authz.deny` (missing role), `authn.unavailable` (JWKS unreachable — request denied 503 without an authn verdict, no `decision` field). Successful logins are not logged here — the api-server only ever sees already-issued tokens on per-request verification; Keycloak's authentication-event log is the authoritative record of logins. |
| HTTP / WS edge | `authz.owner_mismatch` (cross-tenant agent access), `ws.authn_deny` / `ws.authn_unavailable` / `ws.owner_mismatch` / `ws.terms_block`, `relay.attach` (a relay reached a credentialed pod: logged when the agent end opens, with `sinceConnectMs` from the browser connecting) |
| Credentialed egress (HITL) | `egress.decision` (every allow/deny/expired), `egress.hold`, `web_search.decision`, `web_search.hold`; identity-unresolved and ext-authz transport denials. A held MCP tool call logs `egress.hold` and `egress.decision` with basis `tool-approval`, the Connection id and the tool name, never its arguments |
| Approvals | `approval.verdict` (approve/deny once/permanent/host; the actor is who answered, and an Agent Editor's verdict also names the owner; a verdict that approves a child's rule for all of its driver's children also says it turned on the launch root's switch for their network access of their own), `approval.child_egress_released` (that switch turned on, and a rule that waited for it was written on the child, or was withdrawn because the owner blocked it there), `approval.child_egress_requested` (a driver set an open child a rule that waits for the owner — a wildcard host, or a request the driver's own rules do not allow — with the host, port and which of the two), `approval.verdict_conflict` (permanent verdict refused because an equivalent rule with the opposite verdict exists — the approval stays unresolved, so no `approval.verdict` line follows), `approval.unattended_deny` (a harness permission prompt raised on a channel turn, refused because no one is there to answer it — carries the tool asked about and the session, never the tool's input), `approval.platform_tool_allow` (the same prompt, asked about the platform's own MCP surface and answered yes for that one call — same fields) |
| Shared artifacts | `artifact.viewer_request` / `artifact.viewer_prompt` (a viewer of a shared interactive page made the owner's Agent act, or was refused — the viewer's subject and email, the artifact and the owner, never the prompt or the request) |
| Authorization lists | `egress_rule.create|update|revoke|preset|child_egress` (`child_egress`: the owner switched whether the Agent's sub-agents and Environments may have network access of their own), `web_search_rule.set`, `secret.grants_set`, `connection.grants_set` |
| Credentials | `secret.create|update|delete`, `oauth.token_mint`, `connection.create|delete`, `secret.orphan_cleanup_failed` |
| Channels | `channel.authz` / `channel.authz_deny` (in-chat command authorization; Telegram group-admin gate), `channel.inbound.unauthorized` (unbound Telegram chat probing), `channel.turn` (inbound relay turn, prompt omitted; messenger-native driver id in detail), `channel.file.delivered` (an inbound attachment written into the workspace, by name and byte count — the trail's answer to who put a file there), `identity.link`, `channel.outbound` (agent post, incl. resolved attachment path and whether a threaded reply was broadcast to the whole channel; a failed one carries the error the agent got and, when Slack refused the call, Slack's own error code as `slackError`, such as `not_in_channel`), `channel.thread_start` / `channel.thread_leave` (an Agent started or left a thread it follows; a start Slack refused carries `slackError` too), `channel.chat_bound` / `channel.chat_unbound` (binding grants; each has a `.notify_failed` warn sibling when the in-chat confirmation can't be delivered), `channel.post_deleted` (an owner deleted an agent's Slack post with the delete command), `channel.whisper_opened` (someone opened a private whisper thread with an agent; its turns log as `channel.authz` allows against the conversation it came from, trigger `whisper`), `channel.whisper_toggled` (an Agent's owner turned its whispers on or off from Slack; from the UI it logs as `agent.update`; a refused whisper logs as `channel.authz_deny`, reason `whisper-off`), `channel.ambient_toggled` (a binding's ambient mode switched in the chat: Slack's ambient command, Telegram's `/ambient`), `channel.history_toggled` (a Slack binding's channel history switched, by a connect or the history command), `channel.thread_read` / `channel.history_read` (an Agent read a thread's replies or a page of a conversation's history, refusals as warn) |
| Privileged | `skill.install` / `skill.uninstall` / `skill.publish`, `skill.set.create` / `skill.set.delete` (a set is a reusable instruction to fetch code from named repositories), `schedule.create|toggle|delete` (incl. agent-driven), `usage.inspect` / `usage.inspect.deny`, `agent.create|update|delete|restart|wake`, `environment.create|delete` (an Owning Agent or its owner creates or deletes an Environment), `environment.agent_members` / `environment.members` (a person sets an agent's Environment Members, or the owner one Environment's own, with how many are on the list), `agent.editors_set` / `agent.editor_leave` (an owner sets an Agent's [Editor List](agent-editors.md), naming who was added and removed; an editor takes themselves off it), `agent.editor_act` (an Agent Editor changes a Shared Agent, opens one of its live sockets, or is refused, naming the owner, the Agent Permission and the procedure or socket), `environment.session` / `environment.access_deny` (a visitor's new session on an Environment address, with their email, and a refusal, a person's or an Agent's), `environment.agent_access` (an Agent let in by its key, at most once a minute per Agent and Environment), `agent_key.issue` (an owner restored an Agent's Environments rule, which issues a new key) |

## Invariants

- **Single process, single stdout.** The public API, harness, and ext-authz gRPC apps run in one process, so one logger configuration and one stream cover the whole api-server.
- **Once per replica.** The domain bus is in-process; each replica's saga logs only its own events.
  Moving domain events onto the cross-replica Redis bus would require dedup, or every replica would duplicate every line.
  Domain events are emitted and consumed on the same replica, so multi-replica deployments log each event exactly once (on the replica where it happened).
- **Non-blocking.** The egress gate logs on the proxy's request-blocking hop; the writer must never block or throw into a request path.

## Controller logging

The controller logs through Go's standard-library `log/slog`, configured once at startup ([`packages/controller/main.go`](../../packages/controller/main.go)).
Output is one JSON object per line on **stderr** at the `LOG_LEVEL` level (`debug|info|warn|error`, default `info`); `debug` surfaces per-reconcile phase timing.
As with the api-server, the level is the only knob — there is no per-feature toggle.
The controller logs to stderr rather than stdout because its lines are pure diagnostics, not program output; Kubernetes merges both streams into the one container log, so a collector sees it either way.

The controller carries **no audit trail**.
It acts only under its own ServiceAccount against the K8s API, never on behalf of a user, so there is no real actor to attribute — the audit trail is solely an api-server concern.

When operational telemetry is enabled (see [observability](observability.md)), the controller runs an **in-process OpenTelemetry SDK** and its `slog` records fan out to two destinations at the same level: the stderr JSON stream stays byte-identical (gaining `trace_id`/`span_id` fields on lines logged inside a reconcile span), and each record is additionally exported over OTLP with trace correlation.
The SDK activates only when the standard `OTEL_EXPORTER_OTLP_ENDPOINT` environment is present — without it the logger is exactly the plain stderr handler and no OTel component exists in the process.
(An earlier design kept the binary free of any in-process SDK in anticipation of operator-injected zero-code instrumentation; that was revised because zero-code hooks only known libraries and cannot produce the controller's reconcile-pass spans or queue metrics.)

## Gateway telemetry

The gateway pod runs Envoy, and Envoy is the one component that can neither host an in-process SDK nor be reached by zero-code auto-instrumentation — it is a C++ data plane, not an application runtime.
So the gateway's observability is configured **natively in the rendered Envoy bootstrap** (the controller's bootstrap template).
The exporter target has its own knob, decoupled from the controller SDK's env: under the bundled backend the chart sets `PLATFORM_GATEWAY_OTLP_ENDPOINT`/`_PROTOCOL` on the controller, pointing gateways at the collector's **OTLP/gRPC** port — gRPC because Envoy's stats sink speaks nothing else, and because the controller's own SDK is OTLP/HTTP-only, one shared endpoint could never serve both consumers.
Without the override, the controller falls back to its inherited `OTEL_*` environment (the BYO-collector case; see [observability — platform-service export](observability.md#platform-service-export)).
Either way the controller **relays the effective `OTEL_*` environment** onto each gateway pod and resolves everything at render time — endpoint, `OTEL_EXPORTER_OTLP_PROTOCOL` (OTLP/gRPC or OTLP/HTTP), and `OTEL_TRACES_SAMPLER`/`_ARG` translated into Envoy's sampling config, none of which Envoy reads natively.
Collector authentication is **transport-level** — the gateway reaches the collector over the ambient mesh (ztunnel mTLS), so no application-layer auth header is configured; the `OTEL_EXPORTER_OTLP_HEADERS` family is deliberately not relayed (Envoy can't consume it, and it may carry a credential).
When no endpoint is present, the gateway emits nothing and behaves exactly as an uninstrumented platform, unless the install sets `controller.gatewayAccessLog`: then each gateway writes a JSON access log line to stdout and exports nothing.
That line drops `x_request_id`, since a Connection may name `x-request-id` as the header its credential goes into, and the raw authority, which can carry the userinfo of a `user:password@host` the agent wrote; a chain's line names the host the controller rendered the chain for instead.
It adds when the first upstream byte came back and which local address the upstream connection used.
The chart leaves it off; the e2e install turns it on, so a failed run shows where a request stalled.
When one is, the gateway emits three signals: **traces** (the OpenTelemetry tracer on the outer egress listener), **access logs** (structured JSON on stdout, plus the same records exported over OTLP so they land in the telemetry backend beside every other platform service's logs — the api-server/controller fan-out posture), and **metrics** (an allowlisted subset of Envoy's stats over an OTLP/gRPC sink, flushed once a minute — the admin interface stays disabled, so this push sink is the only stats egress).
The egress access log leaves out a successful agent OTLP export on the gateway's reserved telemetry path, which Claude Code posts once a second per signal; a failed one is logged like any other request (see [observability — agent export](observability.md#agent-export)).
The filter keys on the route's name, which the agent cannot set, so no request can hide itself from the log.
One caveat for BYO collectors that only accept OTLP/HTTP: traces and OTLP logs work over either transport, but the stats sink is gRPC-only, so such a deployment gets no gateway stats.

The gateway's own telemetry is **platform telemetry, not agent telemetry**: it exports directly to the collector (a separate path from the agent-telemetry transit chain with its trusted attribution — see [observability — trusted attribution](observability.md#trusted-attribution)), so it carries no `platform.agent.id` and is never attributed to a user.
The producing gateway rides along as a bounded `platform.gateway.id` resource attribute instead — platform-namespaced (not `agent.id`) because agents can forge `agent.*` resource attributes in their own exports, and the collector sanitizes only the trusted attributes its gateways stamp (`platform.agent.id`, and the Invocation-target `platform.invocation.id`) — never `platform.gateway.id`.
Note that only the base `OTEL_EXPORTER_OTLP_ENDPOINT` drives gateway telemetry: a deployment configured purely with per-signal `OTEL_EXPORTER_OTLP_<SIGNAL>_ENDPOINT` variables instruments the controller but leaves gateways dark.

Because the gateway injects upstream credentials on the wire, its telemetry is built so credential bytes never reach a span or a log line:

- **No credential in any record.** The access log never names the `Authorization` header, and it renders the request path through Envoy's `REQ_WITHOUT_QUERY` operator so the query string — where the credential injector parks query-parameter credentials — is dropped before the path is written.
- **Spans on the TLS-terminating chains, path-blind, and only where credentials are header-injected.** Chains whose credentials all inject into headers carry a tracing provider: they see the agent's decrypted `traceparent`, so their spans join the agent's trace and the ext_authz check inherits that context — this is what ties harness, gateway, and egress-approval spans into one trace.
  Their spans suppress the path tag (`max_path_tag_length: 1`), keeping agent-authored paths and query strings — which can hold agent-side secrets such as presigned URLs — out of span attributes; per-request detail stays in the query-stripped access log, joinable via the `x-request-id` span tag.
  Chains that move a credential into a URL query parameter stay untraced: post-injection `:path` carries the credential and Envoy has no query stripper for span tags.
  The egress decision for every credentialed request is on the api-server's audit trail (`egress.decision`) regardless.
- **Bounded cardinality, and a bounded stat set.** Every gateway shares one trace/metric `service.name`, and per-gateway identity rides as a bounded `platform.gateway.id` resource attribute, so cardinality does not scale with the agent count.
  The three signals resolve that identity by three different routes: the tracer from its own `service_name` field plus the environment resource detector, the OTLP access log from an explicit resource block, and the stats sink from the environment detector alone — the sink has no `service_name` field of its own, which is why the relayed `OTEL_RESOURCE_ATTRIBUTES` carries `service.name` next to the gateway id.
  Without that, stats from every gateway arrive indistinguishable and attributable to none.
  Stats are bounded in **count** as well as in cardinality: Envoy holds a stat per worker thread for several families, and worker count defaults to the host's core count — dozens on a large node, for a proxy serving a single agent against a 50m CPU request — so the gateway pins Envoy's `--concurrency`, and the sink exports an **inclusion list** instead of every stat Envoy holds.
  That list admits the families that answer operational questions about an egress proxy (HTTP connection manager, L4 passthrough tunnels, upstream clusters, ext_authz, DNS cache, access-log delivery, a few named `server.` gauges, the two `listener_manager` gauges, and the four aggregate watchdog counters — the `main_thread.`/`workers.` rollups, not the per-thread ones) and nothing whose series count scales with worker threads; the flush interval is one minute rather than Envoy's five-second default.
  Left unbounded, the gateway stats of a single cluster outweigh every other signal in the telemetry store combined.
- **Trace context is stripped where the gateway can see it.** Plain-HTTP egress has `traceparent`/`tracestate` removed before the request reaches an external upstream; the internal harness route keeps them so a gateway span still links to the api-server's trace.
  TLS-intercepted requests are the exception: the credential-injection chains forward trace context to the upstream (on traced chains rewritten to the gateway's own span, same trace ID), and passthrough tunnels are opaque to the gateway entirely.
  So an upstream the agent talks to over TLS can observe the request's trace ID; what it can never observe is platform-side span data, which only ever goes to the collector.
