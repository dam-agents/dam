# Agent Telemetry (trace and log read path)

Last verified: 2026-12-04

**Agent telemetry** is the read path over the raw signals an agent produced: its **Telemetry Traces**, the **Telemetry Spans** inside them and its **Telemetry Log Records**.
It answers what an agent did in one exchange, and where the time and money went.
Its owner reads it inside the conversation, under each reply, and can export it.
[Metrics](metrics.md) answers the other question: how much the agents have spent.

## How it works

The read path lives in the `api-server`, in front of the telemetry store that [observability](observability.md) fills.
The `controller` takes no part.
The agent side takes part in one place: the history it replays stamps each reply with the prompt id of the message it answered.

Metrics and agent telemetry read the same store and scope reads the same way, but they treat an empty result in opposite ways.
An empty spend read would misreport a bill as zero, so metrics fails closed.
An empty telemetry read is a real answer: the agent produced nothing in that window.

### The unit is a Turn

A **Turn** is everything one exchange produced: the log records the harness stamped with one prompt id, and the spans that belong with them.
It is not the OpenTelemetry trace, because what a trace holds varies from one exchange to the next.

The harness stamps every log record that a prompt causes with that prompt's id, so the records with one id are one Turn.
The id is the Turn's identity and stays stable while late records land.
Spans carry no prompt id, so a span joins the Turn whose records share its trace, or else the Turn whose records surround its start.
Records with no prompt id fall back to grouping by time.
The response says which rule made each Turn, so a consumer can tell a keyed Turn from an inferred one.

A Turn's calls, tokens and models come from the harness's own call records.
The Model Router's records count only for an agent run that recorded no harness call of its own, so a call cannot count twice.
One limit follows: the router's record carries no prompt id, so it groups by time like any other unkeyed record and need not land with the harness's own.

### Joining a record to its call

A model call's full report sits only on its log record, so the record must be joined to the call's span.
The record's own span id is unreliable: it names the enclosing span, or nothing.
So the join tries three steps, and each one renders:

1. By a request id that the harness stamps on both the record and the call span.
2. By the record's own span id, onto its enclosing span.
3. Onto the trace itself, placed by the record's timestamp.

The response says which step placed each record, so a consumer can tell an exact attachment from an approximate one.
The join happens in the service layer, so the API and the screen see one tree.

### Ownership scoping

Every read is gated on the gateway-stamped owner attribution and nothing else.
The service turns the caller's owned agents into an allowlist, and an empty allowlist returns nothing without a query.
A read over the conversation that names one agent settles that one agent alone: one live lookup by id and the owner table's row for it.
The conversation polls this way while an agent answers, so the cost of a poll follows the agent in view, not the size of the caller's fleet.
The export route lists the caller's agents first, whether the export covers one agent or all of them.
The owned set is the same live-plus-deleted union that [metrics](metrics.md#ownership-scoping) uses, so a deleted agent's telemetry stays readable while the store keeps it.

Only records attributed to an agent are served.
The platform's own components emit spans onto the same traces, without owner attribution, and those are left out.
A record without that attribution is not provably the platform's, and that set also holds the platform's operational logs, which carry real identities.

### Reading the store

Every read is bounded by a window that the contract sets.
A capped read keeps the newest rows of its window, so a binding cap drops the oldest exchanges and never the ones beside the reply in view.
Each query also has execution limits and fails rather than truncating silently.
When a cap binds, the response says so.

The contract offers four owner-scoped reads:

- **Turns**: the list of Turns in one Session over a window, with their duration, models, calls and tokens.
- **Turn**: one Turn in full, by its prompt id or its time range, with its spans, records and their attachments.
- **Invocation turns**: one Turn per Invocation target the caller drove, covering the target's whole run, so a driver's delegation card shows the same numbers as its replies.
  When the row cap binds, the answer names the invocations whose rows it may have cut.
- **Log records**: a flat read across traces, filtered by Session, event or text.

A separate route exports the same owner-scoped spans or log records as newline-delimited JSON, so a user can take an agent's telemetry elsewhere.
It writes each record as the store hands it over, so the api-server never assembles the full export in memory, and a client that disconnects stops the query.

### Inside the conversation

Each agent reply carries a one-line summary of its exchange: the time, the calls, the tokens and the measured cost ([spend-limits](spend-limits.md)).
It expands in place to that exchange's timeline, where each model call shows its measured cost, and an estimated cost starts with `~`.
There is no separate panel: the transcript is the list, and a row of telemetry belongs to the message above it.

A Turn is matched to its reply by the prompt id, which a reply learns when the Session loads.
A reply still watched live falls back to time: the Turn belongs to the exchange whose prompt came last before the Turn began, and before the next prompt.
A keyed match is never displaced by a timed one, and a reply with neither stays unlabelled.
The Session's own menu exports its telemetry as a file.

### Without a telemetry store

The store is optional and off by default.
Without it, every read reports that telemetry is unavailable, as a value with a reason, rather than an error.
The install's capabilities say whether a store exists, so the conversation shows telemetry only where there is something to read.

## Guarantees

- Attribution is unforgeable; the content of each record is what the agent exported, and the read does not verify it.
- An agent can pollute only its own telemetry.
- A read returns only records of agents the caller owns, gated on the gateway-stamped owner attribution.
- Records without owner attribution, the platform's own included, are never served.
- An empty window is an answer, never an error.
- A capped read says that it was capped.
- Message content is not exported, so it is never shown.
- The owner of an agent bound to a Channel reads the structure of turns that other people asked for: tool names, call order and timings.

## Related

- [metrics](metrics.md): spend from the same store, and the owner scoping both share.
- [observability](observability.md): the export path and the trusted attribution behind every read.
- [spend-limits](spend-limits.md): the measured cost on each reply and each call.
- [sessions](sessions.md): the Session a Turn belongs to.
- [invocations](invocations.md): the targets whose runs a driver reads.
