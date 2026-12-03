# Observability (agent telemetry)

Last verified: 2026-12-02

The **telemetry backend** receives and stores the OpenTelemetry logs, traces and metrics that agents and platform services export.
It answers how agents run: their tokens, their cost and their sub-agents.
This page covers the backend and the export paths that feed it.
[metrics](metrics.md) and [agent-telemetry](agent-telemetry.md) own what users read from it.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/observability-pipeline.dark.svg">
  <img src="../diagrams/observability-pipeline.light.svg" alt="A harness exports OTLP through its gateway, which stamps the agent id; the api-server and controller export straight to the collector, which scrapes the VM runners and writes to the telemetry store that the exploration UI reads">
</picture>

## How it works

### The backend

The backend is ClickStack: a columnar telemetry store (ClickHouse) and an exploration UI (HyperDX).
The UI keeps its own state, such as dashboards and saved views, in a separate document store that holds no telemetry.
A platform-owned OpenTelemetry collector receives OTLP and writes it into the telemetry store.
The whole stack sits inside the cluster's trust boundary.

The backend is off by default, because it is a heavy stack of many pods.
An operator turns it on per install with `clickstack.enabled`.
The telemetry store and the UI's state store run under Kubernetes operators, which the cluster install adds beside the mesh and the certificate manager.

Retention is bounded: the collector creates its tables with a time to live, set per install.
The data lives on volumes that survive pod restarts and an uninstall.
Losing them loses telemetry history and nothing else, since nothing depends on the store for correctness.

### Access control is the mesh

ClickStack's own collector checks an ingestion key that the UI issues and configures.
DAM runs its own collector instead, with a fixed configuration and no key.
A mesh authorization policy admits only the platform's own namespaces: the release namespace and the agent namespace.
Telemetry access then follows the same mesh identities as the rest of the platform, with no second token scheme.
A network policy lets only the release namespace and the stores' operators reach the stores, and the chart generates the store administrator's password.

### Agent export

Each harness exports its own telemetry over OTLP; the platform does not scrape it.
A harness in the install's harness catalog may name a **telemetry rail**: the export settings that harness reads.
Claude Code, Bob Shell, Pi and Codex each have a rail, and all of them point at the same collector.
The settings reach the harness over the runtime channel, tagged with their harness, so each harness reads only its own rail.

Every export leaves through the agent's gateway.
Pi's and Codex's exporters use the agent's proxy, and the gateway forwards them to the collector over a dedicated chain.
Claude Code posts plain HTTP to a path on the gateway's own address that the gateway reserves for telemetry.
That path reaches nothing but the collector, so it needs no egress check.
Bob Shell's exporter does not use the proxy, so its export dies at the agent's egress policy and none of its spend reaches the collector today.

A wrong rail can send telemetry outward.
Bob Shell drops a rail it cannot validate, and then exports to its vendor's endpoint.
So its rail carries the placeholder keys that the validation demands.
No export carries a real credential.

What each harness sends:

- The `agent-runtime`'s Model Router sends one log record per model call, on every harness it serves: tokens, Connection, model and harness, but no cost.
- Claude Code sends metrics, logs and traces, with its own record per model call.
- Pi sends log records only, written by an extension its image ships.
- Codex sends logs and traces in its own shape, and the collector reshapes its records into the common one.
- Bob Shell sends traces only, so its spans never count as spend.

Prompt text, tool arguments and raw API bodies are never stored.
A harness that exports them by default has its image turn them off in the harness's own settings.
Codex has no such setting, so the collector keeps only a fixed list of structural attributes on its records.

The harness keeps W3C trace propagation on.
A child run that the session starts, such as a `claude -p` in a shell, then shares the session's trace.
The session's metrics fold such runs into the session.

### Trusted attribution

Agents run untrusted code, so a record's owner cannot come from what the agent wrote.
Every request an agent sends leaves through its **paired gateway**, whose configuration the `controller` renders.
The gateway stamps the trusted agent id on every plaintext request it forwards and on the telemetry chain, and overwrites any value the agent set.
The collector drops any id the agent wrote into its own records and keeps only the stamp.

Recognizing the collector by name cannot be complete: it answers to several names and addresses.
So the gateway stamps every route that can reach the collector, not only the ones it recognizes.
The cost is that any plaintext host the agent calls sees the agent's id.
When an owner's egress rule names the collector's address, the stamping route wins, so no owner setting can cost an agent its attribution.

An Invocation target counts as its root Driver.
Its gateway stamps the root Driver's id as the agent id, and the target's own id in a second trusted attribute.
The `api-server` fixes both when it creates the target, before the target's first call.
Every other gateway strips the second attribute, so it appears only on real target records.
The harness's own service name and the agent's name are display-only and never decide attribution.

### Platform services

The `api-server` and the `controller` export through an in-process SDK, straight to the collector inside the mesh.
Their telemetry carries no trusted agent id, which is how the read path tells it apart from agent telemetry.

- The `controller` sends a trace per reconcile pass, reconcile and queue metrics, and its logs.
  Its leader also reports each owner's VM pool: what runners commit against what the nodes hold, and runners that cannot start or fit.
- The `api-server` sends a trace per request with a span per procedure, procedure metrics, runtime health and its logs.
  A schedule fire, a channel turn and an agent relay's wait each get a trace of their own.
  A Session load's span names where its history came from ([session-loading](session-loading.md)).

The `api-server` also sends **usage counters**, fed from the same events that [usage-tracking](usage-tracking.md) stores.
They count events such as turns, active people per day, schedule fires, Connection changes and approval outcomes.
**State gauges** report how many exist now: agents, Slack workspaces, shared knowledge bases and skill sets.
The replica that holds the `api-server`'s leader lease alone reports the gauges.
No platform read path serves these counters; an operator reads them in the exploration UI.

Every platform signal is identity-free by rule.
A dimension takes only values from a bounded set the install's configuration defines.
A person's id, its pseudonym and an agent id never appear, since an agent id leads to its owner.
Where a question needs people, the `api-server` counts them in memory and exports only the count.
Anything per person or per agent stays in the pseudonymous activity log.

### VM runners

A [VM runner](vm-runner.md) sits outside the mesh and cannot push, so the collector scrapes it.
It serves its metrics on a port apart from the machine API, with no token, and its network policy admits only the collector there.
Every dimension comes from a closed set, since a runner exists per owner and a machine id would name a person.

A runner also explains a failed boot.
It reads the machine's console, where the guest kernel and platform-init report each boot step, and puts its end in the machine's status.
It removes every value the machine was given before it shows the console, because a guest may print its environment.

### Alerts

With `monitoring.enabled`, the collector exports the VM pool series to the cluster's Prometheus, and the chart adds alert rules.
That one port admits any source, since Prometheus has no mesh identity, so it carries only those series.
The rules fire on pools near full, runners under pressure, killed machines, refused starts, unavailable runners and lost nodes.
No alert names a user; an alert about a user's pool says how to find that user's agents.

## Guarantees

- The mesh is the only gate to the collector, and it admits only the platform's namespaces.
- Only the release namespace and their operators reach the stores.
- With monitoring on, one more port admits any source, and it serves only the VM pool series.
- An agent's telemetry reaches the collector only through its gateway.
- A record's trusted agent id always comes from the gateway's stamp, never from the agent.
- An agent can misreport its own numbers, but can never make its telemetry count as another agent's or user's.
- Telemetry with no trusted agent id is platform telemetry and is never attributed to a user.
- Prompt text, tool arguments and raw API bodies are never stored.
- No platform signal carries a dimension derived from a person or an agent.
- A runner's console reaches its status only with the machine's values removed.

## Related

- [metrics](metrics.md): how spend is read from agent log records.
- [agent-telemetry](agent-telemetry.md): how users read their agents' traces and logs.
- [logging](logging.md): the structured logs, the audit trail and gateway telemetry.
- [usage-tracking](usage-tracking.md): the pseudonymous activity log beside the usage counters.
- [credential-gateway](credential-gateway.md): the paired gateway that stamps attribution.
- [vm-runner](vm-runner.md): the runner whose metrics the collector scrapes.
- [persistence](persistence.md): the platform's other durable stores.
