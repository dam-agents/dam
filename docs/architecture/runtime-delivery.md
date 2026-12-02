# Runtime delivery and the runtime channel

Last verified: 2026-12-01

## Overview

How a desired configuration reaches a running Agent, and how one-shot directives are executed there exactly once.

Seven subsystems push through this machinery — agents, connections, harness config, invocations, knowledge bases, schedules, and skills all produce Contributions or Events, and none of them owns the delivery path.
What a Connection is and which rail each Contribution kind takes is [connections](connections.md); everything from the outbox onward is here.

The subsystem cuts across two bounded contexts:

- **api-server — Runtime Delivery context** owns the outbox table, the events table, the delivery worker, the `runtime.applyState` call into agents, and the `runtime.hello` and `runtime.reportArtifactTouch` callbacks from agents.
  The session-directory report rides the same channel but belongs to [metrics](metrics.md#session-directory), the tool-approval report to [home-feed](home-feed.md#what-home-reads), the call-cost read to the [ledger](spend-limits.md#ledger), and the event report below is generic to the channel.
- **agent-runtime — Runtime Channel context** receives `applyState`, dispatches Contributions to per-kind drivers, processes events in order through per-kind event handlers, reconciles on-disk state to match the snapshot, calls back to `hello` on boot.

The runtime channel is six routes between api-server and agent-runtime — `applyState` inward, `hello`, the artifact-touch report, the session-directory report, the tool-approval report and the event report outward:

```mermaid
flowchart LR
  outbox[(outbox + events tables)]
  worker[delivery worker]
  rt[agent-runtime]
  drivers[per-kind contribution drivers]
  handlers[per-kind event handlers]
  api[harness API]

  outbox --> worker
  worker -->|applyState| rt
  rt --> drivers
  rt --> handlers
  rt -->|hello| api
  rt -->|reportArtifactTouch| api
  rt -->|session-directory report| api
  rt -->|tool-approval report| api
  rt -->|event report| api
```

The wire payload carries:

- **`version`** (top-level) — per-agent monotonic counter, the single ack cursor for the payload.
  Bumped on any contribution edit or event insert.
- **`state`** — the agent's full desired configuration (Contributions).
  Reconciled by diff.
  `hash` short-circuits no-op pushes.
- **`events`** — ordered one-shot directives the agent must execute (schedule triggers, schedule resets, workspace seeding, harness-config writes).
  Processed in order through per-kind handlers inside the agent-runtime.

State changes write to the outbox, the worker reads and dispatches a fresh payload, the agent receives state + events and reconciles contributions + invokes event handlers, and the agent calls back on boot/wake to catch up.

## Concepts

### Event

A one-shot directive the agent executes through a per-kind handler inside the agent-runtime.
Each event carries an `id` of the form `<key>:<epoch-ms>` (stable across redeliveries; an id without the timestamp never runs — see below), a `kind`, a kind-specific `payload`, the agent-monotonic `version` slot it occupies, and an `expiresAt` ttl.
The kinds today are **trigger** (fire a scheduled task, optionally continuing or starting fresh, and optionally gated by the schedule's Precheck — see [schedules](schedules.md#precheck)), **schedule-reset** (clear a schedule's state), **workspace-seed** (bring a repository into the work directory or the agent's home — a create's `gitRepo` or a kit's `seed`; on a branch pinned to a commit and tracking its origin, or a tag or commit detached; in place, never by clearing it), **session-defaults** (the agent's chat, channel and scheduled defaults, sent whenever one changes and after every `hello`; each replaces the last, and the runtime keeps them on the home volume for the sessions that follow a default, see [sessions](sessions.md#session-inside-the-machine)), **workspace-command** (run a one-shot shell command in the workspace — a starter kit's or a spawned sub-agent's install bootstrap), **invocation-script** (run a script sub-agent's command in place of its model turn, once, and report its output; see [invocations](invocations.md#script-runs)), **invocation-cancel** (end one run of a kept sub-agent: cancel its turn or kill its script, and confirm once it has ended; see [invocations](invocations.md)), **startup-items** (write the [Startup Items](agent-processes.md#startup-items) a starter kit declares, once at create), **agent-instructions** (write the `~/AGENTS.md` template into the home of an agent created without a kit, only when the home has none — see [agent instructions](agent-images.md#agent-instructions)), **initialization** (open the agent's first chat session with the turn the platform composed at create — a kit's briefing or its onboarding command; queued behind the create's workspace events, so it opens once the workspace is ready), **satellite-outcome** and **sub-agent-outcome** (open or continue a session with the result of a [satellite](satellites.md) job or a sub-agent that outlived its turn), **session-message** (a message one of the agent's sessions sent into another — see [sessions](sessions.md#messages-between-sessions)), and **harness-config** (set/clear the agent's model/mode/config defaults in the harness's own config file).
Exact payload shapes live in the [runtime contract types](../../packages/agent-runtime-api/src/modules/runtime/).

A workspace-mutating event runs with the agent's runtime env, the same env its harness and terminal shells get, not the runtime's bare process env.
Its git and `gh` calls therefore carry the agent's Connection placeholders — on an agent that [requires addresses](connections.md#addressing-a-connection), the only thing that makes the gateway inject a credential — and find git's credential helper already set up, because a delivery's contributions are applied, and the helper set up from them, before its events run.
While a workspace-mutating event (`workspace-seed`, `workspace-command`) is pending for an agent, the agent surfaces as *preparing workspace* rather than running, so chat waits for the mutation to settle instead of racing it.
The events queued behind it wait too: a workspace mutation whose handler fails **halts the rest of that agent's events** until it settles — an initialization session never opens on a seed or install that has not happened — and the runtime **reports the failure with its reason** over the event report, so the row carries "refusing to seed a non-empty work directory" rather than a bare attempt count.
The report is announced as an agent change the moment it lands — through the outcome-handler seam the schedules share, which isolates each kind's reactions so one that fails cannot silence the rest — so a watching UI shows the failure while the platform is still retrying, not only once it has given up.
The agent view surfaces the newest failure per workspace kind: its error, its place in the attempt budget, whether the platform has given up.
The chat names the reason and, while the retries last, the attempt it is on, so a step with minutes of budget left does not read as hung; past that it offers a retry that queues the same step again.
A clean settle clears the error and is announced the same way, since no Agent's definition changed behind it.

Because a pending workspace mutation blocks the agent, its delivery is bounded rather than open-ended: the cron sweep keeps re-enqueuing the agent while the per-event attempt budget lasts, and once it is exhausted the worker stamps the event dispatched with a recorded error.
A workspace-mutating kind the agent's runtime does not advertise is stamped the same way at dispatch time — capability filtering would drop it from every payload, so it could never settle.
Both exits announce the same agent change as a clean settle, so the agent leaves *preparing workspace* instead of sitting there until the event's TTL; the mutation itself did not happen, which the event row's error records.

`harness-config` carries mode/config-defaults choices from the Config panel, and model choices from a spawn: one event per action, written once into the harness's own configuration file and never re-asserted, so the file stays the user's to edit.
The mapping and option catalog its manifest declares, live model discovery, and the snapshot that renders the panel while the agent is stopped are owned by [harness configuration](harness-config.md).

All event kinds are built-in to every agent: the agent advertises the full set on `hello`, single-sourced from the schema enum.
Contribution kinds, by contrast, are gated by what the manifest's drivers declare — so capability filtering applies to contributions, not events.
(`harness-config` is the carve-out: every agent can receive the event, but only one whose manifest declares a `harness-config` driver has anywhere to write it — so it advertises a `harnessConfig` capability flag the UI gates on, and the handler no-ops without it.)

## The runtime channel

The routes are prefixed by protocol-major version (`runtime.v1.*`).
Adding a new contribution kind, event kind, or optional payload field stays on `v1` — capability flags carry the gate; new majors only on semantic break.

```mermaid
sequenceDiagram
  autonumber
  participant USER as user (UI)
  participant AS as api-server
  participant PG as Postgres
  participant BQ as BullMQ
  participant WK as worker handler
  participant RT as agent-runtime

  USER->>AS: grant Connection X to Agent A
  AS->>PG: BEGIN, write grant, bump version, upsert outbox row, COMMIT
  AS->>BQ: enqueue job state:A
  AS-->>USER: 200

  BQ->>WK: dispatch job
  WK->>PG: read outbox row, check agent state
  Note over WK: exit clean if Agent A not running; caught up once it is back
  WK->>PG: compute state slice and pending events for A
  WK->>RT: runtime.v1.applyState (version, state, events)
  RT->>RT: reconcile contributions per kind
  loop per event in order
    RT->>RT: per-kind handler — does the work, dedups locally
  end
  RT-->>WK: apply outcome (cursor, settled events, failures)
  WK->>PG: record the outcome, stamp the settled events
```

The computed state slice merges user-typed env, connection-granted contributions, skill refs, and the platform's **built-in contributions** — the per-agent platform MCP entry and the agent's display name (`PLATFORM_AGENT_NAME`) always, `PLATFORM_WEB_SEARCH_CONTROL` while the agent's [web search control](web-search-control.md#the-harnesss-own-question) is on, `PLATFORM_WEB_SEARCH_TOOL` while it is on and the install has a search key ([platform search](web-search-control.md#platform-search)), plus the aggregate shared-knowledge-base MCP entry while the agent holds at least one such grant ([connections](connections.md#built-in-contributions)).

### `applyState` — state and events delivery (server → agent)

The server sends a per-agent monotonic `version` cursor, the **full desired state** (the post-capability-filter Contribution snapshot plus a deterministic hash that short-circuits no-op pushes), and the **currently pending events** in order.
The agent reconciles contributions per kind by diff and processes events in order through per-kind handlers in the agent-runtime.
The order is the version order: the events of one bump share a version and have no order among themselves, so an event that must run before another goes in an earlier bump.

The reply is a discriminated outcome, not a bare ack:

- **applied** — the payload was processed.
  It returns the applied cursor, the resulting state hash (null until the first clean settle), the set of events that settled, and **any per-driver failures**.
  A failure leaves that driver's slice unsettled for redelivery without blocking the rest of the payload — it advances the answered cursor but not the applied one, so a consumer that needs the agent's disk to match the spec gates on the second.
- **stale** — the requested version is strictly older than the agent's applied cursor, so state reconciliation was skipped; the agent still applies any events it hasn't seen and reports which settled.

Concurrent dispatches from different replicas race naturally: the agent rejects versions older than its applied cursor (last-version-wins), which is what surfaces as the *stale* outcome.
At an equal version the hash decides, not the cursor.
The applied hash is recorded on the agent's outbox row for the periodic sweep to compare against.
Exact reply shape lives in the [runtime contract types](../../packages/agent-runtime-api/src/modules/runtime/).

### Event report — agent → api-server

One route for every event kind: the agent names the event by the same `id` the payload carried it under, and says how it went — **ok**, **declined**, or **failed** with a reason.
The api-server looks the row up by that id *and* the calling agent, which is the ownership check, and routes on the row's own `kind` to whichever subsystem produced it; the reason lands in the event row's error column, the slot that already existed for it.

The vocabulary is deliberately not the reporting subsystem's own: a schedule's Precheck says allow, decline and broke, and that translation happens on the schedules side so the next kind to use this route does not inherit "precheck" in its outcome names.
What the route is *not* is a second delivery channel — it carries facts about work already accepted, so nothing is durable about it: a report that fails to send is logged and the outcome is simply never recorded.
It is idempotent instead: recording the reason also claims the row, so a report that arrives twice is a no-op rather than a second increment on whatever the first one counted.

### Session-directory report — agent → api-server

A second agent-initiated call rides the same gateway and the same harness API server.
Whenever an agent's own record of its Sessions changes, it reports the **kind of each Session it holds** — a snapshot, not a delta, so a report that never arrives costs latency rather than leaving a permanent hole.
It is deliberately narrow: the agent keeps owning Session state, and what leaves is the single dimension the spend read path cannot reconstruct once the agent hibernates or is deleted.
[metrics](metrics.md#session-directory) owns what the report means and why it exists; this page owns only the fact that the channel carries it.

Unlike `hello`, it is not part of catch-up: it settles nothing, acks nothing, and never touches the outbox.
A failed report is logged and retried on the next change or the next boot.

### `hello` — agent → api-server catch-up

Called when the agent-runtime starts: on boot and on wake from hibernation.
It never carries state itself — if the reported cursor is behind it enqueues a worker dispatch, and the catch-up arrives as an ordinary `applyState`.
If the Contribution and Event kinds it advertises differ from the set on record, it first raises the desired version, which puts the row behind and so enqueues by the same rule.
It raises the version the same way when the cursor is at the version but the hash the agent reports applying differs from the state built for it now, as after a deploy that changes what the api-server builds; an agent that keeps running picks such a change up at its next start.

The call reports the agent's applied cursor, its protocol and runtime versions, and its capabilities: the contribution and event kinds it can apply, and the optional surfaces its image serves (harness configuration, the agent's live-updates watch surface, the Model Router as `modelRouter`).
A surface the runtime does not claim is treated as absent, so an older image degrades to the polled path rather than to a broken one; before its first hello an agent is unknown, not outdated, and is polled.
Each claim gates both the UI surfaces that read it and the platform's agent-facing streams.
Because the claim decides membership in those streams, receiving it is itself an Agent change that the platform announces.

An agent reports itself as never applied when its cursor no longer describes its disk: its home lost the env file the last delivery wrote, its image binds its contribution drivers differently from when it applied, or an older runtime wrote the env file without the provider templates this one reads, as when an image update moves an agent past the Model Router release.
The platform then re-delivers the whole snapshot to every driver.
The dispatch a `hello` enqueues waits for the Agent to be ready, and its runtime waits only seconds for the env before it starts the harness without it.

```mermaid
sequenceDiagram
  autonumber
  participant RT as agent-runtime on boot
  participant HS as harness-API-server
  participant PG as Postgres

  RT->>HS: runtime.v1.hello (applied cursor, capabilities)
  HS->>PG: compare reported cursor with outbox version
  HS->>HS: enqueue worker dispatch if behind
  HS-->>RT: events: [], permission wait
  HS->>RT: applyState (state + pending events, via the worker)
  RT->>RT: reconcile contributions, run per-kind event handlers
```

`hello` is read-only with respect to the outbox — the worker dispatch it enqueues is what stamps `dispatched_at`.
Events never travel inside the `hello` response.
The response names one setting: how long the runtime keeps a permission prompt that nobody watches, which is the platform's hold window ([sessions](sessions.md#prompt-delivery)), read for the Agent's owner on every `hello`.
For an owner who does not have [owner requests in Slack](slack-owner-requests.md#rollout) on, or against an older api-server, it names none and the runtime keeps ten minutes; the runtime reads the setting only from the `hello` it sends when it starts, so a change of the owner's switch reaches a running Agent when it next starts or wakes.

### Per-kind event handlers (agent-side)

Each event kind has a built-in handler inside the agent-runtime's event loop.
The kind selects the handler; the payload shape and the side effect are kind-specific.
The common contract:

- The handler receives the event's `payload` and its `id` — the id so a handler whose work outlives the call can name the event it is reporting on, below.
  The loop owns `id`-based dedupe before the handler is ever invoked — a per-key last-run timestamp in the agent's local state store, and nothing else.
  An id the loop cannot read a timestamp out of settles without running: a malformed id is unrunnable, and failing closed beats re-firing it on every poll.
- It does the work (e.g. open an in-process ACP session for `trigger`, clone the seed repo for `workspace-seed`); it does NOT touch `runtime_events`.
- An event settles when its handler **accepts** it, not when the work it started finishes.
  That distinction is what keeps a slow handler off the channel: `applyState` is serialized per agent, so anything awaited inside a handler stops every other contribution and event for that agent, and the api-server abandons the call after its own timeout.
  A handler with work that can outlive the call settles immediately and reports its outcome afterwards over the **event report** below.
  Three do: a schedule's Precheck, a sub-agent's `trigger`, whose run the runtime watches and reports as failed when it can no longer produce a result, and `invocation-script`, which reports the script's run over a route of its own ([invocations](invocations.md)).
  The cost is deliberate: work detached this way is lost if the machine stops before it finishes, because the event is already settled.

A handler failure leaves the event unsettled, so it is redelivered on the next dispatch until it succeeds or expires; the events behind it in that apply keep running, except behind a failed workspace mutation, which holds them (above).
For workspace-mutating kinds the redelivery is bounded by the attempt budget (above); the reason the runtime reported stays on the row either way.

The worker is the only writer to `runtime_events.dispatched_at` (it stamps in the apply-ack transaction).
Splitting responsibilities this way means a new event kind adds an agent-side handler and doesn't have to know about the outbox at all.

## Event lifecycle

Idempotency lives in two places: the work-doing handler's uniqueness constraint (prevents double side effect) and the worker's cursor stamp (prevents redelivery once the agent acknowledged).

```mermaid
sequenceDiagram
  autonumber
  participant SCH as schedule firer
  participant PG as Postgres
  participant WK as worker
  participant RT as agent-runtime

  SCH->>PG: BEGIN, bump agent.version to V, INSERT runtime_events (id, agentId, kind, payload, version=V, expiresAt), upsert outbox row, COMMIT
  PG->>WK: BullMQ wakes — worker reads outbox and non-dispatched events
  WK->>RT: applyState (version=V, state, events=[E1])
  RT->>RT: reconcile contributions
  RT->>RT: per-kind handler for E1.kind — does the work, records E1's run in the local state store
  RT-->>WK: appliedVersion=V, appliedHash
  WK->>PG: stamp the undispatched events up to V dispatched
  Note over WK: Next dispatch state-builder excludes E1
```

### Crash between dispatch and ack

If the agent runs the handler but crashes before sending the apply response, the worker doesn't get an `appliedVersion` — no rows are stamped.
The event reappears in the next snapshot; the agent's event loop consults its local state store (the per-key last-run timestamp, persisted on the agent's disk) and settles the already-run event without re-firing; the next ack stamps `dispatched_at`.

If the handler ran but the apply response is lost, same path — redelivery settles from the state store and the cursor advances.
Re-fire is possible only if the crash lands between the side effect and the state-store write.

### Expiry

Event rows carry a producer-set `expires_at` so a stale backlog never replays — schedules choose it per kind of fire ([schedules](schedules.md#fire), [on-demand run](schedules.md#on-demand-run)).
The state-builder keeps live, undispatched events; the cron sweep deletes and counts expired ones `dropped-expired`, and notifies its kind listener.
The agent checks incoming TTLs as defense in depth.

## Outbox + events

One outbox surface in Postgres, plus the events table that feeds the payload:

| Table                  | Shape                     | Why                                                                                                                                                                                                                                                                                                                                                                                                            |
| ---------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runtime_state_outbox` | One row per agent         | Delivery is per-agent and last-write-wins. Coalesce-by-agent. Carries the desired version and two cursors: the version the agent last **answered** for, and the one it last **applied cleanly**. Removed with the Agent, so a later Agent under the same name starts from version zero.                                                                                                                        |
| `runtime_events`       | One row per pending event | Each carries its own version slot in the agent's monotonic sequence, a ttl, a dispatched marker, and an error slot — filled by the agent's own event report when that report carries a reason, and for the bounded workspace-mutating kinds by the worker when delivery gives up past the attempt counter the same row carries. The state-builder reads the live ones into `events[]`. Removed with the Agent. |

### Mutation transaction

Every state-affecting handler commits the domain mutation, bumps the agent's version, and upserts the outbox row atomically, then enqueues a BullMQ job deduplicated on a stable per-agent key, and the user-facing response returns immediately.
Dispatches for one agent coalesce: while one is queued or backing off, further enqueues fold into it; one that arrives while a dispatch is *in flight* is kept and runs once after it, so a change that races an in-flight delivery lands right behind it rather than waiting for the sweep.
The boot catch-up that `hello` enqueues coalesces on its own key, so a plain dispatch — which exits clean on an agent that is not Ready yet — can never absorb it.

A schedule firing follows the same shape, inserting a `runtime_events` row in place of the grant before the outbox upsert.

The user-facing response does not depend on agent reachability.
If BullMQ's enqueue fails or Redis drops the pending job, the row is recovered once the agent is running — by the next sweep tick, or by the agent's `hello` if its cursor is behind.

### Worker

A BullMQ Worker on every api-server replica consumes from the single `state` queue.
BullMQ owns the dispatch loop, retry-with-backoff, stalled-job recovery, and the dashboard surface; the platform code is the *handler*:

```mermaid
flowchart TD
  handlerStart([handler invoked])
  load[load outbox row by agentId]
  exists{row exists?}
  noop[exit clean, return]
  check{agent running?}
  defer[exit clean, caught up once the agent is back]
  retry[throw, fast-retry on backoff]
  compute[compute state slice + non-dispatched events]
  dispatch[POST runtime.v1.applyState]
  stamp["UPDATE outbox last_applied and stamp events dispatched_at up to acked"]
  ok[return]
  fail[throw, BullMQ retries]

  handlerStart --> load --> exists
  exists -->|no| noop
  exists -->|yes| check
  check -->|"no (plain)"| defer
  check -->|"no (hello-triggered)"| retry
  check -->|yes| compute --> dispatch
  dispatch -->|apply outcome| stamp --> ok
  dispatch -->|error| fail
```

BullMQ retries cover transport failures (network blip, agent crash mid-call) and the boot window: a `hello`-triggered dispatch whose agent is a heartbeat short of Ready throws to fast-retry on the backoff, so fresh config lands in ~a second instead of waiting a full sweep tick.
A plain dispatch to an agent that isn't running exits clean and the row simply stays behind: while the agent is down the sweep does not re-attempt delivery to it.
The row is picked up once the agent is back — by its `hello` when its cursor is behind, and otherwise by the next sweep tick, which is what covers a row left unsettled by driver failures the agent has already answered for.
Ready needs the gateway pod as well as the agent, so a grant that rolls the gateway takes the Agent out of Ready while the agent itself runs on and sends no `hello`, and the grant's own dispatch can land in that window.
So the api-server also watches for the Agent's Ready condition turning True and re-enqueues a row whose desired version is not settled yet: the grant's state lands as soon as the gateway is back, not on the next sweep tick up to a minute later.
The first sighting of each Agent, at watch start or relist, is only a baseline, so a restarted replica re-enqueues nothing.

Every `applyState` call carries a deadline of about a minute.
An agent that accepts the request but never answers — a machine wedged on memory pressure, a harness that stopped serving — fails that attempt onto the backoff instead of holding a worker slot until the transport gives up on its own, which takes minutes.
Together with per-agent coalescing, this bounds what one unresponsive agent can hold to one active job per key.
The worker's concurrency is sized far above what that bound allows the live agent population to occupy at once, so a slot is never the scarce resource and no delivery waits behind another agent's; the cap protects the process from a burst, it does not schedule agents.
A handler holds nothing else for the duration of the call — the Postgres reads finish before the request goes out and the outcome is recorded after it returns — so a stalled agent ties up its own socket and nothing shared.

Slots are not the only shared resource, and the other one is scarce: a single Postgres pool serves both these handlers and the request path.
It is sized explicitly rather than left at the client's default, and deliberately far below the slot count — a handler borrows a connection for its short queries and never across the call to the agent, so the pool has to cover the handlers querying at any instant, not the ones parked on a slow agent.
Both the pool size and the slot count are deployment values ([`helm/values.yaml`](../../helm/values.yaml)), and the pool is per replica: scaling replicas multiplies it against the database server's own connection limit.

### Cron sweep

A scheduled job runs every minute and does two things:

1. **Outbox staleness check.** Scan for the rows an agent is behind on — the desired version is not settled yet, an earlier apply left driver failures still under their attempt budget, or the agent holds an event that is neither dispatched nor expired — every such row, not a capped batch.
   That third branch is what recovers a fire whose dispatch inside the agent threw: the version settles, so neither of the first two sees it, and without it the event would sit until its TTL ran out.
   For a workspace-mutating event the retry it drives is bounded by the per-event attempt budget — exhausting it stamps the event dispatched-with-error, which takes the row out of this branch.
   Re-enqueue a dispatch for each one whose agent is currently running.
   This is the load-bearing path for surviving any BullMQ / Redis loss: rows in Postgres are the truth.
   The scan is deliberately uncapped: rows of stopped agents are skipped rather than settled (below), so they accumulate for as long as their agents stay down, and a fixed-size batch would fill with them and hide the running agents' rows behind them.
   One row per agent bounds the scan, and the running-state read is a cache hit in steady state.

   **A row whose agent is not running is left where it is.** A stopped agent has nothing to apply the state, so re-attempting delivery buys nothing and never terminates — the row stays behind for as long as the agent stays down, which makes an unconditional re-enqueue a fixed-cadence livelock with no ceiling.
   Catch-up is already covered from the other side: `hello` re-enqueues on boot or wake, and once the agent is running again the next tick picks the row up regardless.

   Running-state is read through the agents subsystem (below) and can fail.
   A definite *not running* suppresses the row; a read that errors or times out is treated as **unknown** and the row is re-enqueued anyway.
   The worker applies the same gate one step later and exits clean, so an unknown that was really a stopped agent costs one job and never mis-delivers — whereas reading it as *not running* would silently disable the recovery path for as long as the failures lasted.

2. **Expired-event drop.** Delete the event rows that expired without ever being dispatched; emit a `dropped-expired` count.
   This does not depend on the running check, so it still runs on a tick where every row was skipped.

### Reading agent running-state

Both readers — the delivery worker before it dispatches, and the cron sweep before it re-enqueues — ask the agents subsystem whether the Agent is Ready.
That answer comes from its cached view of the fleet, falling back to a live read while that cache is unsynced ([agent-lifecycle](agent-lifecycle.md)).
So each read can still fail or hang on its own: the sweep bounds how many it has in flight at once, puts a deadline on each, and distinguishes a failed read from a negative one.
While the cache is unsynced every read is a live one, and a tick scans every pending row, so the sweep stops asking once a full round of reads has failed with none succeeding in between, and calls the remaining rows unknown — the fallback costs one round of reads per tick rather than one per row.

### Redis-down behavior

Redis is the signal path; BullMQ stores job state in Redis with relaxed durability.
A Redis outage may drop pending jobs; in-flight handlers see Redis errors and fail.
The cron sweep is the recovery path: an outbox row whose enqueue was lost is re-enqueued on the next sweep tick if its agent is running, and on the agent's next `hello` if it is not.
Delivery latency degrades from sub-second to ≤ sweep-interval; no events are lost because the outbox + events tables are in Postgres.

## Agent-side: drivers, manifest, event handlers

### The manifest

Every agent image ships a `runtime-manifest.yaml`.
Each `drivers:` entry binds a kind — contribution **or** event — to an impl, resolved uniformly through the plugin registry.
Built-in drivers are **on by default** with default bindings, so a manifest declares an entry only to *configure* a kind (e.g. `harness-config`'s file/keys/catalog), *override* its impl, or *disable* it with `false`; `impl` defaults to the kind name (so it's named only to override).
The kinds advertised on `hello` are derived at boot from the resolved drivers — the built-in defaults, plus what the manifest declares, minus what it disables — never declared separately.
Validated against a versioned schema at boot; fail-fast on a malformed manifest or an unknown kind.

The default shipped manifest lives in the shared base, [`packages/agents/base/`](../../packages/agents/base/), a harness's own in its directory beside it.
The api-server image also carries a copy of each harness manifest, so the [owner model catalog](owner-model-catalog.md) can answer a harness's settings catalog and native tiers without an agent.

A harness that needs custom code for a kind — contribution or event — rebinds that kind to a fresh impl name supplied under `extensions.impls`, naming the module to load it from; the built-in stays registered but unbound.
Custom impl names may not collide with a built-in name — registration rejects collision and boot fails loud.

### Built-in contribution impls

| Impl            | Used by                                               | Behavior                                                                                                                                                 |
| --------------- | ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `file`          | `file` kind directly, and `mcp-entry` via composition | A format × merge-mode matrix, the substrate for every file-shaped write.                                                                                 |
| `skill-install` | `skill-ref` kind                                      | Materializes a source's skill onto the agent's disk at the pinned version and reaps ones that leave the snapshot. Owned in depth by [skills](skills.md). |

### Writing a file

Every file the `file` impl applies a contribution to is staged in a temporary file of the writing process's own and renamed into place, so a reader sees either the old file or the new one and never a partial one.
Every write takes `<file>.lock` for the whole of its read-modify-write and reads the file again once the lock is held, so a change one writer lands is never written over by a copy another read before it; the Claude Code image's own settings sync takes the same lock on the `~/.claude/settings.json` it writes before the adapter starts ([Claude Code harness](../../packages/agents/claude-code/README.md#user-settings)).
The lock is advisory and covers only the writers that take it: a starter kit's install, Claude Code itself and a hand edit take none, so a change one of them lands inside another writer's section is still lost, and a change that section landed is lost in turn when one of them renames a copy it read before the section over it; nothing in user space makes either direction atomic unless every writer takes the lock.
A lock whose writer is gone is broken once it is older than any write takes, so a writer that died inside its section never blocks the file for good, and one whose text names no live writer at all is broken the same way.
A write that cannot take the lock in time is never made without it: the `harness-config` and `mcp-entry` drivers fail and report it, and the `file` driver logs it and leaves that file as it is.
A file the write cannot parse is never treated as empty either: the `harness-config` and `mcp-entry` drivers fail and report it, leaving the file as it was, and the `file` driver on its own moves it aside to `<file>.broken-<ts>` before rewriting its own contributions.

### Driver reconciliation

`applyState` delivers the full Contribution snapshot.
The driver dispatcher groups contributions by kind and calls each driver's `apply(contributions, ctx)`:

1. Driver compares the desired set with what's on disk (or in its own per-kind state file on the agent's disk).
2. Adds new contributions, updates changed ones, removes anything no longer in the snapshot.
3. Returns per-driver outcome.

Removal semantics depend on the kind and merge mode.
For `file` contributions: `overwrite`, `section-marker` and `key-targeted` modes remove cleanly; `yaml-fill-if-missing` is the legacy carve-out — additive only, removal leaves stale entries until the user edits the file.
New file producers must pick a remove-safe mode.
A key-targeted write parses the file in its own format — ini included, whose sections are its top-level keys, so one file can hold a profile per Connection — and owns only the keys it wrote: a key that leaves a still-contributed path is removed exactly as a path that leaves the snapshot is, and the user's own entries beside them survive, though in the driver's serialisation (comments do not).

Applying a snapshot ends with a post-apply hook: after contributions dispatch and events settle, the runtime hands the snapshot's contribution list to a composition-time subscriber — on every non-stale apply, driver failures included, so a consumer that must err toward acting sees failed installs too.
Image-skill reconciliation rides it ([agent-skills](agent-skills.md#image-skill-lifecycle)).

### Event handler loop

After contribution reconciliation, the agent processes events in order:

```
for each event E in payload.events:
  if E's id carries no readable fire ts:   # malformed — unrunnable
    settle and continue
  if E's dedupe key ran at >= E's fire ts:
    settle and continue
  if E.expiresAt <= now():         # defense in depth — server may have raced
    settle and continue
  invoke per-kind handler with E.payload
  record E's dedupe key + fire ts in the state store
```

Settled event ids ride back on the apply response, and the worker stamps `dispatched_at` from the ack cursor.
The "have I run this?"
state is the agent's own: the local state store records a per-key last-run timestamp, so a redelivered event settles without re-firing.

## Versioning

| Version                   | Where it lives                                        | Bumps on                                                                                                                                                                 |
| ------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **`protocolVersion`**     | hello payload + route prefix                          | Wire-incompatible break (field removed, semantic changed). Routes coexist for one release; agents on the old major continue to function via their existing route prefix. |
| **`manifestVersion`**     | top of `runtime-manifest.yaml`                        | Manifest schema break. Independent of protocolVersion.                                                                                                                   |
| **`agentRuntimeVersion`** | hello payload                                         | Image build identity. Diagnostic only — never used for routing.                                                                                                          |
| **`version`** (per-agent) | applyState payload (top-level), outbox row, event row | Monotonic per agent; bumped on every contribution edit or event insert. The single ack cursor.                                                                           |

### Forward-compat is the supported direction

Older agent on newer server is the common case.
The server keeps every `runtime.v1.*` route operational across an additive minor change; the server's outbound payloads include only fields the agent's protocolVersion defines plus optional additions (agent parses leniently, ignores unknown fields).

Newer agent on older server is rare (images are pinned).
The agent calls `runtime.v1.hello`; on 404 (server doesn't speak v1 anymore), the agent fails loud rather than silently degrading.

### Capability negotiation

The agent's `hello` declares which Contribution kinds and which Event kinds it supports.
The api-server filters outbound payloads: unsupported items are dropped at send time (logged + counted with a `dropped-unsupported` metric).
A dropped workspace-mutating event is additionally stamped dispatched-with-error right there — it can never settle on this runtime, and leaving it pending would hold the agent in *preparing workspace* until its TTL.

Filtering precedes the hash, so a gapped delivery settles clean and leaves no trace in the cursors.
Each delivery therefore records the kinds it dropped on the outbox row, and the Agent shows its owner what the runtime refused, alongside the agent update that fixes it where one is pending and the fact that none is otherwise — degraded, not disqualified.

A `hello` whose advertised kinds change **raises the desired version**, which is what makes applying that update land the refused parts; nothing else would, since the row already settled.
Bumping rather than merely enqueueing keeps the trigger durable: the row goes behind, so the sweep recovers a lost job, and a delivery built on stale capabilities can no longer overwrite a newer one's record.

Capabilities also gate whole flows, not only payload items: `hello` carries a numeric knowledge-base publish capability, and the api-server delegates share publishing to the agent only when it meets the current level — a runtime below it gets the share marked failed with an update-the-agent hint instead of silently never publishing ([knowledge bases](knowledge-bases.md)).

## Persistence touchpoints

| Substrate                              | What lives there                                                                                                                     | Notes                                                                                                                                                            |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Postgres `agent_env`                   | User-typed env per agent                                                                                                             | The Environment editor's store — read by the state-builder as `env` contributions, ordered first.                                                                |
| Postgres `runtime_state_outbox`        | One row per agent — the desired version, the two cursors behind it, and the Contribution kinds the last delivery dropped             | Compared against the applied hash by the sweep; the dropped kinds are what the owner-facing warning reads.                                                       |
| Postgres `runtime_events`              | One row per pending event                                                                                                            | Read by the state-builder; stamped by the worker as the agent settles each id, and claimed by the agent's own event report when one arrives.                     |
| Runtime-state file on the agent's disk | The applied cursor, the driver bindings it was applied under, and per-key event last-run timestamps                                  | The timestamps settle redelivered events without re-firing; the cursor answers contribution staleness.                                                           |
| Redis (BullMQ queues)                  | Pending BullMQ jobs referencing outbox row ids                                                                                       | Relaxed durability; Postgres outbox + cron sweep is the recovery path, for as long as the agent is running.                                                      |
| Per-agent env snapshot file            | Reconciled credential-placeholder env                                                                                                | Written by the `env` driver from the channel snapshot (in [`packages/agent-runtime/`](../../packages/agent-runtime/)); read by the harness/terminal spawn paths. |
| `agents` table                         | Runtime registration per agent (protocol and runtime versions, advertised capabilities, last hello) plus the harness-config snapshot | Registration is rewritten on every `hello`; the snapshot on every apply, and on every agent report that changes it.                                              |
| The agent's disk                       | Materialized files, MCP config, installed skills                                                                                     | Driver-written via runtime channel.                                                                                                                              |
| Per-driver state file on its disk      | Driver's tracking of what it has previously written                                                                                  | Per-contribution-driver, opt-in. Every file mode records the path; key-targeted also its keys.                                                                   |

## Invariants

- **One agent's delivery never waits on another's.** Every shared stage is either per-agent (the deduplication key, the outbox row lock, the agent-runtime's serialized apply, the connection to the agent) or held only for milliseconds (Postgres reads, the job fetch).
  The only long hold is the HTTP call itself, bounded by its deadline and by one active job per key, and the worker runs far more of those concurrently than agents can occupy.
  A wedged agent slows only its own deliveries.
- **Mutation handlers never wait on agent reachability.** The user-facing response returns after the local transaction + BullMQ enqueue; delivery is the worker's concern.
  A hibernated, restarting, or unreachable agent does not delay or fail user actions.
- **Postgres is the source of truth.** Every agent-bound change has a durable representation (a Connection grant, an outbox row, an event row) before any wire activity.
  BullMQ jobs and runtime-channel calls are signal/delivery paths only; either may fail or be replayed without correctness loss, with the cron sweep as the recovery path for a running agent and `hello` for one that wakes.
- **State snapshots are idempotent, and the version bumps for every change to what the agent should hold.** That is each contribution edit, and a `hello` whose advertised Contribution or Event kinds differ from the set on record — the payload that agent should receive changes with them.
  Drivers tolerate repeated apply — a reconnect's replay, or the full re-apply an image that rebinds them asks for — and the agent rejects strictly older pushes, so neither regresses state.
  The sweep and a plain `hello` catch-up enqueue without a bump, and both fire only for a row the agent is behind — the sweep additionally only for an agent that is running — so a caught-up row cannot start a dispatch under a reader.
- **Events fire once per dedupe key and fire time.** The agent's local state store (a per-key last-run timestamp, persisted on the agent's disk) settles redelivered events without re-firing; the worker's `dispatched_at` stamp stops redelivery once acked.
- **Events settle per id, contributions per version.** The worker stamps `dispatched_at` for the events the agent reports it ran, whatever the contribution outcome.
- **The api-server is the only caller of `applyState` from the cluster.** The harness port admits ingress only from api-server pods; the agent's only outbound channel is the paired gateway, which routes back to the harness API server's callbacks: `hello`, the artifact-touch report — the agent-runtime saying which session produced an artifact version, having seen the platform tool's marked result in that session's ACP stream — the session-directory report below, the tool-approval report — a permission request no client can answer, and how it ended — and the event report.
  The receiving side verifies the artifact belongs to the calling agent and never overwrites another session's attribution; the semantics live with [the artifact library](artifact-library.md).
- **Capabilities are honored end-to-end, and never silently.** A Contribution or Event kind not in the agent's advertised set is dropped at send time, never silently delivered.
  A grant that requires unsupported kinds still succeeds and the unsupported parts simply don't appear in the agent's payload — but the Agent carries an owner-visible warning naming what its runtime refused, and keeps it until the runtime advertises those kinds.
  A flow-gating capability (the knowledge-base publish level) fails visibly instead: the gated feature records an update-the-agent failure rather than dropping work silently.
