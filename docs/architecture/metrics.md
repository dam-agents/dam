# Metrics (spend read path)

Last verified: 2026-12-02

The **metrics** subsystem reads what agents reported about their own spend from the telemetry store that [observability](observability.md) fills.
It backs the **earlier estimates** on the Settings Usage tab, and an agent's own read of its runs: numbers, logs and spans.
It also owns the **Session directory**, which records what kind each Session is.
Every other spend figure reads Metered Spend, which the gateway measures ([spend-limits](spend-limits.md)).

## How it works

The subsystem lives in the `api-server`; the `controller` and `agent-runtime` take no part in its reads.
It is a query surface over the telemetry store: it changes nothing and emits no events.
The raw traces and log records behind the numbers are read by [agent-telemetry](agent-telemetry.md), which shares its owner scoping.

### The earlier estimates

For 30 days after the measuring start of Metered Spend, a user can open the spend that each agent reported about itself.
Two reads serve it, both scoped to the caller's own agents:

- **Overview**: tokens and cost per model, runtime per Session, and the most recent calls, over an optional window.
- **Spend breakdown**: over a time range, spend per model, per agent, per day and per session kind, in one read.

A Session's spend includes the harness runs it started, such as a `claude -p` subshell.
These runs share the Session's trace, so the read folds them into the Session that started them.
Spend that an agent drove through an Invocation already counts for the root driver, because the gateway stamps the driver's id on the target's records.

A live agent's name comes from the platform, never from telemetry.
Only a deleted agent falls back to the latest name in its own records.
The per-day rollup takes the client's time zone, because a day is a wall-clock boundary.

The numbers come from one log record per model call.
On a runtime with the [Model Router](harness-config.md#the-model-router), the router writes that record for every call on every harness.
The read sums an agent from the router's records when it has any, else from the harness's own, so no call is summed twice.
A call the router could not count is still a record, and each total says how many such calls it holds, so a total reads as a floor.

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
Without it, every read of the earlier estimates fails loud rather than returning nothing, because an empty answer would misreport a bill as zero.
The Usage screens read Metered Spend, so they keep working, and the link to the earlier estimates is hidden.
The agent's own read answers that telemetry is not available, as a success, so an unattended agent can say so and carry on.

## Guarantees

- Attribution is gateway-stamped and unforgeable; the counters are what the agent reported, and the read does not verify them.
- An agent can only pollute its own spend, never make its telemetry appear under another user or read another user's.
- The agent's name is display only; the gateway-stamped id is the sole key for whose spend a record is.
- An agent's tools read only that agent's own runs.
- A read never widens past the caller's owned agents, and narrowing an argument can only shrink the scope.
- Deleting an agent never removes its spend from its owner's history.
- An empty earlier-estimates read never stands for zero spend: without a store it fails.
- Metered Spend and the figures here are different numbers and need not agree.

## Related

- [spend-limits](spend-limits.md): Metered Spend, which every other spend figure reads.
- [agent-telemetry](agent-telemetry.md): the traces and log records behind these numbers.
- [observability](observability.md): the export path and its trusted attribution.
- [usage-tracking](usage-tracking.md): activity analytics, a different question from spend.
- [runtime-delivery](runtime-delivery.md): the channel that carries the Session directory reports.
