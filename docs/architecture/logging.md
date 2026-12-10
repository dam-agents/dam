# Logging

Last verified: 2026-12-10

The `api-server`, the `controller` and the `gateway` each write structured logs, one JSON object per line.
The `api-server`'s logs also carry the **security audit trail**: a record at every security decision, so an investigator can tell who did what, to what, and whether it was allowed.
Operators read the logs from the pods, and from the telemetry backend when [observability](observability.md) is on.

## How it works

### The api-server log

The `api-server` has one logger for the whole process, and it writes to stdout.
The log level is the only setting: error, warn, info or debug.
Every line names the server's version, so a line still points to its build after an upgrade.

When telemetry is on, the same records also go out over OTLP.
A line written inside a traced request then names its trace and span.
The stdout stream stays the same either way.

### The audit trail

The audit trail is a set of records in the ordinary log, not a separate stream or level.
Each record names an event, such as an egress decision, a new Secret or a refused sign-in.
It also carries:

- a **category**, such as authentication, egress, approval, credential, channel or a privileged change;
- the **actor**, with its kind: a person, an agent, the system or an outside party;
- a **result** (success or failure) and a **decision** (allow, deny, hold or expired), kept apart so that a failure is never read as a deny;
- a **correlation id** that ties the steps of one flow together, such as a held request, the person's verdict and the final decision;
- the agent, the target, the source address and a reason.

Kubernetes merges stdout and stderr into one pod log.
A log shipper finds the trail by filtering on the category.
A deny or a failure logs at warn, an allow or a change at info, and an internal failure on a security path at error.

The actor is the real identity: the person's Keycloak subject, not a pseudonym.
This is the difference from [usage-tracking](usage-tracking.md), which keeps pseudonymous analytics in Postgres.
The trail answers forensic questions about a person, and the usage data answers questions about use.
The two never share how they handle actors.

### Where records come from

Two mechanisms feed the trail.
A saga on the in-process event bus logs three events that carry a real actor and happen once per action.
They are a channel turn, a schedule fire and a file import.
Every other site logs directly, and that covers most records and every denial.
A direct call sits in the application layer or at the transport edge, where the actor is known, and never in the domain layer.

The trail covers:

- **the auth edge:** a missing or bad token, a missing role, and the identity provider being unreachable;
- **the HTTP and WebSocket edge:** a caller reaching another owner's agent, and a relay reaching an agent;
- **egress:** every allow, deny, hold and expiry, for web search and held tool calls too;
- **approvals:** each verdict and who gave it, and turns refused because nobody was there to answer;
- **authorization lists:** egress rules, web search rules and Secret and Connection grants;
- **credentials:** Secrets and Connections created or removed, and OAuth tokens minted;
- **channels:** command authorization, turns, files delivered, agent posts, bindings and thread reads;
- **privileged changes:** skills, schedules, agents, Environments, editors and agent keys.

Successful sign-ins are not on the trail.
The `api-server` only verifies tokens that Keycloak already issued, so Keycloak's own event log is the record of sign-ins.

### The controller log

The `controller` writes to stderr, at the level an operator sets, and debug adds the timing of each reconcile phase.
Its lines are diagnostics, and Kubernetes shows them in the same container log.
The `controller` keeps no audit trail.
It acts under its own service account and never for a person, so it has no actor to name.

When telemetry is on, the `controller` runs an in-process OpenTelemetry SDK.
Its records then go out over OTLP as well, and lines inside a reconcile span name their trace.
Without an OTLP endpoint, no OpenTelemetry part runs in the process.

### Gateway telemetry

The `gateway` runs Envoy, which cannot host an SDK.
Its telemetry is set in the Envoy configuration that the `controller` renders for each gateway.
When the install exports telemetry, a gateway sends traces, access logs and a fixed list of Envoy statistics to the collector.
The access log goes to stdout as well.
Each access log line then names why a connection to the upstream failed, as `upstream_transport_failure_reason`: a refused or timed-out connect, or the TLS error behind a failed handshake.
The `UF` flag alone does not say which.
This text can quote an upstream certificate's names, so the line written without an exporter leaves it out.

An operator can turn on `controller.gatewayAccessLog` for an install without an exporter.
Each gateway then writes one access log line per request to stdout, and exports nothing.
The e2e install turns it on, so a failed run shows where a request stopped.

Gateway telemetry is platform telemetry, not agent telemetry.
It names the gateway that produced it, and never a person or an agent's trusted id.
The gateway's identity sits under the platform's own namespace, because an agent can set `agent.*` attributes in its own exports.

The gateway adds credentials to requests on the wire, so its telemetry is built to leave them out:

- The access log names no authorization header, and it writes the request path without its query string.
- Only the chains that put every credential into a header have spans, and those spans leave out the path.
- A chain that puts a credential into the query string has no spans, because the path then carries the credential.
- Each gateway exports a fixed set of statistics, a minute apart, so the stats of many gateways stay small.

A traced chain sees the agent's trace header after it ends TLS.
Its spans, and the `api-server`'s egress check, then join the agent's trace, so one model call reads as one trace.

## Guarantees

- A record never holds a token, Secret value, raw JWT, refresh token or prompt, only metadata about it.
- Redaction is the caller's job; the logger also hides a few well-known credential keys as a second guard.
- Every denial on a security path is on the audit trail.
- Each `api-server` replica logs only the events it handled, so every event is logged once.
- Writing a log line never blocks or fails a request.
- Gateway telemetry never holds an injected credential, and never names a person.
- A successful agent export on the gateway's telemetry path is left out of the access log; a failed one is logged, and no request can hide from the log.

## Related

- [observability](observability.md): the telemetry backend these logs and traces export to.
- [usage-tracking](usage-tracking.md): pseudonymous usage analytics, the counterpart of the audit trail.
- [credential-gateway](credential-gateway.md): what the gateway does with a request.
- [tool-approval](tool-approval.md): the held requests whose verdicts the trail records.
