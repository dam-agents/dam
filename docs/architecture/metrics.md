# Metrics (spend read path)

Last verified: 2026-12-07

The **metrics** subsystem reads per-call model telemetry from the telemetry store that [observability](observability.md) fills.
It backs the recent-call detail in `dam metrics` and an agent's own read of its runs: numbers, logs and spans.
It also owns the **Session directory**, which records what kind each Session is.
Every spend total reads Metered Spend, which the gateway measures ([spend-limits](spend-limits.md)).

## How it works

The subsystem lives in the `api-server`; the `controller` and `agent-runtime` take no part in its reads.
It is a query surface over the telemetry store: it changes nothing and emits no events.
The raw traces and log records behind the numbers are read by [agent-telemetry](agent-telemetry.md), which shares its owner scoping.

### Recent calls

An owner-scoped overview read returns the most recent model calls over an optional window and Session filter, paired with Metered Spend in `dam metrics`.
Each row comes from one log record per model call, preferring the [Model Router](harness-config.md#the-model-router) record over the harness record so no call appears twice.
A Session filter folds in harness runs that share the Session's trace, such as a `claude -p` subshell.

### Provider budgets

A provider that keeps a budget for a credential, such as Bob or a LiteLLM proxy, reports how much of it is used.
Settings › Providers shows that figure beside the provider's key.
It is read live through [connections](connections.md) on each view, and nothing is stored.
The figure is the provider's own, in its own unit, and covers every use of the credential, in or outside the platform.
So it is never summed with the Usage figures.
A provider that does not answer reads as unavailable, never as zero.

### The agent's own read

Three platform tools serve an agent rather than a person:

- `get_metrics`: spend totals and the per-model split over a window, with optional rows per Session, per call or per sub-agent.
- `get_logs`: every record the agent emitted, so errors and tool decisions are reachable.
- `get_spans`: the span structure of a run, read from the trace store, so it also answers for a harness that exports traces alone.

Each tool is pinned server-side to the calling agent: the agent names no id, so it reads only its own runs.
That pinning rests on the gateway's identity, which the agent cannot forge.
The cost figures come from Metered Spend and answer on every deployment.
The per-call rows, the logs and the spans come from the telemetry store.

A root driver reads its own delegation tree, with a row per sub-agent, and a sub-agent reads the calls it made itself.
Every read takes an optional Session, and the cost figures then cover that Session and the sub-agents spawned from it.
Every read has a bounded window and page size, so no call scans the whole retention.
A capped list carries a flag that says so, and rows come with a note that they do not sum to the totals.
A session that a span read cannot resolve is reported as unresolved, not as empty.

The case-study edition carries no cost, so nothing consent-gated depends on these reads ([case-studies](case-studies.md)).

### The Session directory

The kind of a Session, such as a chat, a Channel, a schedule or a terminal, is agent-owned state on the agent's own disk.
That disk is detached while the agent sleeps and reclaimed when the agent is deleted, while its spend outlives both.
So the directory copies one fact per Session, its kind, into Postgres.
It is not a second Session store, and nothing reads Sessions from it.

An agent reports its current set of Sessions over the [runtime channel](runtime-delivery.md) whenever that set changes:

- The report is a snapshot, not a delta, so an agent that missed one catches up on the next.
- It is sent only when the answer changes, and a new Session goes out at once, because the spend ledger checks a call's Session against it.
- Reporting is best-effort: a failed report waits for the next change or the next boot.

The spend ledger counts a call's Session only when the calling agent reported it here, and takes each Session's kind from it.
A Session with no row is not dropped from a total: it shows in an unattributed bucket, so the parts still sum to the total.
A periodic job ages rows out after a horizon several times longer than the telemetry store keeps its data.

### Ownership scoping

Every read is scoped in the service layer, above the store.
The service turns the caller's owned agents into an allowlist and hands the reader ids alone.
Naming an agent the caller does not own yields an empty allowlist, and an empty allowlist yields no rows rather than an error.

The owned set is the union of the caller's live agents and the agent registry, so deleted agents stay in it.
Spend history is a bill, and it must not shrink when an agent is deleted.

### Without a telemetry store

The telemetry store is optional and off by default.
Without it, the overview read fails with a precondition error so callers can distinguish missing telemetry from no calls, while the Usage screens keep working from Metered Spend.
The agent's own read answers that telemetry is not available, as a success, so an unattended agent can say so and carry on.

## Guarantees

- Attribution is gateway-stamped and unforgeable; the counters are what the agent reported, and the read does not verify them.
- An agent can only pollute its own telemetry, never make it appear under another user or read another user's.
- An agent's tools read only that agent's own runs.
- A read never widens past the caller's owned agents, and narrowing an argument can only shrink the scope.
- Deleting an agent never removes its history from its owner's owned set.
- Without a telemetry store, the overview read fails rather than returning an empty call list.

## Related

- [spend-limits](spend-limits.md): Metered Spend, which every other spend figure reads.
- [agent-telemetry](agent-telemetry.md): the traces and log records behind these numbers.
- [observability](observability.md): the export path and its trusted attribution.
- [usage-tracking](usage-tracking.md): activity analytics, a different question from spend.
- [runtime-delivery](runtime-delivery.md): the channel that carries the Session directory reports.
