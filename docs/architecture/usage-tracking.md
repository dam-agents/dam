# Usage tracking

Last verified: 2026-11-30

## Overview

A **usage tracking** subsystem captures semantically-meaningful user activity in Postgres, shapes it into SQL views, and exposes it to a dedicated inspector role through the **usage analytics** dashboard and JSON endpoints.
It answers two kinds of question: operator ones — turns by Agent, schedule fires, connection lifecycle by provider, contribution-delivery health — and adoption ones — who comes back each week, how new users get through their first three weeks, which core features they pick up.

Three design choices follow:

- **Read interface is SQL views.** The metric definitions — what an active day is, what counts as using a feature — live in views; inspectors don't see the raw event table.
  The dashboard reads those views and applies its time windows on top (see [usage analytics](#usage-analytics)); the JSON endpoint returns any one view by name.
  A separate passthrough surface serves external analytics — see [source passthrough views](#source-passthrough-views).
- **Storage is pseudonymized.** Every Keycloak `sub` written to Postgres is HMAC-SHA256 hashed with a per-install secret at the repository write boundary.
  Same input → same output, so cross-table joins and `GROUP BY sub` still work; reverse lookup requires the secret, which lives on the api-server pod.
  Pseudonymization, not anonymization — see [security-and-credentials](security-and-credentials.md) for the GDPR framing.
- **Access is a separate role.** The `platform-inspector` realm role gates `/api/usage/*`.
  It is independent of the platform-access role: "can read aggregates" doesn't imply "can use the platform."
  The Helm chart auto-creates the role and an `inspectors` group mapped to it; operators grant access by adding Keycloak users to the group.

The subsystem is the **api-server's** responsibility end-to-end.
The controller does not participate; the agent-runtime does not participate.
Writes happen in-process on the existing event bus, fed by other modules' events plus one inbound tRPC mutation the subsystem owns — `usage.entryPointChosen`, the browser reporting which way in the user picked; reads happen on a Keycloak-authenticated HTTP route mounted under the same Hono app.
A second, separate stream — [UI telemetry](#ui-telemetry), how people move through the web UI — arrives as batches from the browser and is written straight to its own table, off the bus.

## Diagram

```mermaid
flowchart LR
  user-auth[user authenticates]
  user-channel[Slack / Telegram user sends message]
  user-direct[user prompts or attaches a shell from the UI / CLI]
  user-schedule[scheduled trigger fires]
  user-oauth[user connects / removes a Connection]
  user-import[user imports a file bundle]
  user-entry[new user picks a way in]
  user-link[user links a Slack / Telegram identity]
  user-ui[web UI reports views, clicks, friction]

  agent-create[agent created]
  agent-status[controller rewrites the observations]

  subgraph api-server[api-server]
    bus((event bus))
    psa[persist-activity saga]
    par[persist-actor-roles saga]
    pas[persist-agents saga]
    pea[persist-external-actor-links saga]
    oom[out-of-memory watch]
    boot[agent-bootstrap]
    retain[retention job]
    uiingest[UI events ingest]
    pseudo[HMAC pseudonymizer]
    routes[/api/usage/* routes]
  end

  postgres[(Postgres)]

  inspector[inspector]
  analytics[analytics consumer]

  user-auth --> bus
  user-channel --> bus
  user-direct --> bus
  user-schedule --> bus
  user-oauth --> bus
  user-import --> bus
  user-entry --> bus
  user-link --> bus

  agent-create --> bus
  agent-status --> oom
  oom --> bus
  boot -.startup K8s scan.-> postgres

  bus --> psa
  bus --> par
  bus --> pas
  bus --> pea

  psa --> pseudo
  par --> pseudo
  pas --> pseudo
  pea --> pseudo
  pseudo --> postgres

  retain --> postgres

  user-ui -->|usage.uiEvents| uiingest
  uiingest --> pseudo

  inspector -->|HTML / JSON / bearer token| routes
  routes -->|SELECT ... FROM usage_*| postgres
  routes -.live Agents, the api-server's cache.-> agentres[(the fleet)]
  analytics -->|usage_readers member, SELECT usage_src_*| postgres
```

## Bounded context

The subsystem owns:

- **`activity_events`** — append-only event log.
  One row per recorded interaction.
  Columns: `type`, `actor_sub` (HMACed), `agent_id`, `surface`, `outcome` (`success | failure` enum), `payload` (JSONB), `occurred_at`.
- **`actor_roles`** — one row per pseudonymized sub.
  Records whether the user carried the configured "core" realm role at auth time, read by the `usage_core_actor_subs` helper view to power the core-team exclusion, and when the user first signed in.
  It is never pruned, so a user's first sign-in — which places them in a cohort — outlives the activity log's retention.
- **`external_actor_links`** — maps a pseudonymized Slack or Telegram user to the pseudonymized platform user they linked to.
  Both sides are hashed.
  See [attribution of messenger turns](#usage-analytics).
- **`public.agents`** — the Agent Mirror: a Postgres projection of which Agents exist and who owns each, written by an event saga as an Agent is created and as it takes a Starter Kit, declares its onboarding complete or spawns a child, with a startup pass over the fleet behind it.
  Columns: `id`, `owner_sub` (HMACed), `created_at`, `deleted_at`, the Agent that spawned it when it is a sub-agent, and for an Agent created from a Starter Kit, the kit and when it first declared its onboarding complete.
  Lets SQL views resolve agent ownership without reading the fleet's own record, and keeps those facts past the activity log's retention, the invocation's reaping and the Agent's deletion.
- **`ui_events`** — the UI telemetry log, kept apart from the activity log: see [UI telemetry](#ui-telemetry).
- **`usage_*` SQL views** — the read API, in two surfaces: aggregate views backing the inspector report, and `usage_src_*` passthroughs forming the external-analytics surface (see [source passthrough views](#source-passthrough-views)).
  View names form the public surface; the underlying tables are internal.

The subsystem reads from but does not own:

- **Other Postgres tables** (`pending_approvals`, `agent_skills`, `skill_sources`, `egress_rules`, `identity_links`, `connections`) — selected views project read-only summaries over them; the identity links seed the messenger map, and the dashboard reads which Connections are shared knowledge bases.
- **The live Agents** — the dashboard's current-state panels (never-hibernate, disk, connections) read the api-server's own cache of the fleet — the Agent rows, or the resources on an install that has not switched — rather than a query of this subsystem's tables, since those settings live only there.
  Schema changes there can require view rewrites; view rewrites never require changes to the source tables.
  (Session-derived views were retired when sessions became agent-owned.)

The subsystem is otherwise a sink for the event bus and a reader for SQL.
It owns exactly one domain operation — a user reporting which way in they chose, which it turns into an event on that same bus — and everything else it stores arrives as another module's event.

## Write path

The api-server emits domain events on every meaningful user interaction (auth, channel turn, session turn, relay attach, schedule fire, connect/disconnect, file import), the contribution-delivery health transitions (apply failed / recovered / gave up), plus every agent lifecycle event (`AgentCreated` / `AgentDeleted`).
Most already exist for the platform's own purposes and the usage subsystem only adds subscribers; the direct-path interactions below are the exception, recorded at the relay because nothing else had reason to notice them, as is the entry-point choice, which this subsystem emits from its own mutation.

Nine properties of that stream are load-bearing for anyone reading the numbers:

- **A turn counts the same whichever way the user reached the agent.** Conversations arrive over two different transports — a Channel, or the relay the browser chat and the CLI share — and only the Channel side was ever recorded, so the platform's most-used surface produced no turns at all.
  Both now emit.

- **A session turn is counted when the prompt is sent, not when the reply lands.** Recording it on completion made the count depend on the transport surviving the whole turn, and the relay does not: a reconnect mid-turn dropped the socket, the turn was booked as a failure, and the reply arrived on a new socket that never saw the prompt and so counted as nothing.
  The bias fell entirely on long-running turns — the ones that matter most.
  Counting the send removes the dependency, and it is also the honest unit: what the user did is ask, and whether an answer came back is a question about the agent and its provider, not about platform usage.
  The cost is that abandonment is no longer visible; that was judged the cheaper loss, since an outcome skewed by network and provider failures would be read as product signal.
  The send is counted where the prompt is accepted from the client rather than where it is forwarded, so one abandoned during a cold start still counts — that window is exactly where a user waits longest.

- **Only prompts a person typed are counted.** A Kinded Agent's first turn is an initialization event the runtime opens on the agent's side, so it never passes the relay; a machine-originated prompt that does pass it marks itself on the wire and the relay skips it.
  Either way a sandbox someone opened once and abandoned never reads as having held a conversation — and that is precisely the sandbox the number needs to expose.
  An unmarked prompt still counts, so a client that does not know about the marker is over- rather than under-recorded: a missing turn is invisible, an extra one is at least explicable.

- **Connect events cover every authentication kind, not just OAuth.** A connection reaches its connected state either at creation or — for OAuth alone — when its authorization callback lands, so the event fires at whichever of those two points completes it.
  Emitting at both would double-count OAuth; emitting only at the callback (as it once did) left every non-OAuth connection invisible and could make disconnects outnumber connects.

- **A connection event names its provider, not just its grant.** A Connection's identifier is per-grant and its record is destroyed on disconnect, so the provider must ride the event or the answer to *which providers do people connect* dies with the Connection.

- **Some interactions leave no state behind, and those are the ones the event is load-bearing for.** A skill installed from a source is recoverable from the agent's own record; a Local Skill deliberately writes none, so the event is the only trace a user ever authored one.
  A share-link view is recorded without a viewer — even a restricted link's signed-in viewer is not written — and the artifact carries only a lifetime counter, so the event is what places those views in time.
  Where an event is the *sole* record, losing it loses the fact — which is the argument for recording an interaction even when its state is uninteresting.
  The same reasoning records a Starter Kit Agent finishing its onboarding: the Agent carries only a completion stamp, which goes with it when it is deleted.
  Only the agent's own call to finish onboarding raises the event; a kit that skips onboarding gets its stamp at creation and records nothing, so it never reads as a completed checklist.

- **An ambient turn is marked as one.** A message posted in a channel an Agent listens to without being addressed still reaches the Agent and is recorded as a channel turn, but it is not someone using the Agent.
  The row says so, and the analytics views leave it out of messages and active days, as they do the recovery nudge, the platform's own re-prompt after a silent reply, which the row names as its reason.

- **A Slack binding names its owner.** Binding an Agent to a Slack channel — directly or through a Starter Kit — is recorded against the Agent's owner, because "when did this user first set Slack up" is the question it answers, and a binding row disappears on unbind.

- **An out-of-memory restart is observed, not reported.** Nothing raises an event when an agent runs out of memory: the controller only rewrites the restart count and reason on its observations, and resets the count on hibernation.
  The api-server watches those observations and emits an event when the count changes with an out-of-memory reason, carrying the cpu and memory limits the Agent had at that moment, so the report groups the restart by the size it ran out at, whatever the Agent's definition says later.
  An Agent first seen when the watch starts sets a baseline and emits nothing, so a restarted api-server does not report old restarts again; a restart that happens while no replica is watching is missed.
  Every replica runs its own watch, so the log keeps one row per Agent, restart count and UTC day, deduplicated by a partial unique index: each restart the watch sees is a row, and replicas collapse to one.

Four sagas subscribe to the bus:

- **persist-activity** — one `activity_events` row per subscribed domain event, one subscriber per event type.
  It covers arriving (authentication), working with an agent (turns from either transport, the agent's own posts to a channel, shell attachment, scheduled fires, file imports, delegation to another agent), setting one up (connections, skill sources, skills, harness configuration, agents created under a Kind or from a Starter Kit), sharing what came out (library publishes, share-link views), and the account-level surfaces around all of it (feature flags, API keys) — plus the contribution-delivery health transitions.
  The per-event enumeration lives in [activity events](../activity-events.md) — which event is stored under which row type, and where each fires.
  That page is generated from the source and gated against drift, so it is a projection rather than a second copy to maintain; this page stays conceptual.
  Runs only when activity tracking is enabled.

- **persist-actor-roles** — upserts `actor_roles` with the user's core-role flag on `UserAuthenticated`.
  Deliberately a separate saga that runs **unconditionally**: the flag also gates the case-study inspector read paths ([case-studies](case-studies.md)), which must work on installs that disabled activity writes.

- **persist-external-actor-links** — when a user links a Slack or Telegram identity, records the pair, both sides hashed, in `external_actor_links`.
  A startup pass seeds the table from the identity links that already exist.
  Rows are kept when the user logs out of the messenger, so turns sent before the logout stay attributed.
  Runs only when activity tracking is enabled, like the log it serves.

- **persist-agents** — writes one `agents` row per `AgentCreated`.
  The row is marked deleted by the agent cleanup contract on every deletion path, clearing the runtime and config snapshots it carried, not by this saga.
  It also records the Starter Kit an Agent was applied from, the first completion of its onboarding, and the Driver that spawned it.
  A startup bootstrap separately backfills the table from the fleet's record — the rows, or the custom resources on an install that has not switched — including the kit and completion stamps the live Agents carry; a completion stamp is copied only when it is minutes later than the Agent's creation, since a kit without onboarding is stamped in the request that creates the Agent and a real completion needs a conversation first.

Where an interaction already leaves durable, timestamped state, the event is not redundant with it: **the state tables hold raw Keycloak subs and the activity log holds pseudonymized ones**.
A table keyed by raw subs cannot be filtered against the pseudonymized core-team set, and cannot be shown to an inspector without exposing an identifier.
Routing an interaction through an event is what puts it in the one space where it can be both joined and read safely — which is the reason to record something even when its state is already persisted.

All four sagas write through a repository layer that applies HMAC-SHA256 to every Keycloak `sub` immediately before INSERT — `actor_sub`, `owner_sub`, `actor_roles.actor_sub` and both sides of an external actor link all go through the same pseudonymizer.
The repository is the single chokepoint; emit sites and sagas continue to deal in raw subs in-memory.

Concurrency is bounded — each subscriber uses an RxJS `mergeMap` with a per-stream concurrency cap so a burst (api-server restart, silent-renew storm) cannot saturate the Postgres connection pool.
Three subscribers additionally exploit a partial unique index and an `ON CONFLICT DO NOTHING` insert: auth keeps one row per (sub, surface, day) so heavy auth traffic does not bloat the table, the entry-point choice keeps one row per sub so the first choice stands and a replayed call is discarded, and an out-of-memory restart keeps one row per (Agent, restart count, day) so several replicas watching the same Agent collapse to one.

**One recorded interaction is an intent rather than a completed operation.** Every other event is a by-product of something the api-server did.
The entry choice a new user makes on the empty home screen is a click that may lead nowhere — counting the users who choose a way in and then abandon it is the point of recording it — so the browser reports it through an owner-scoped procedure whose only effect is to emit the event.
It names no Agent and carries no outcome of its own; from the write path down it is an ordinary row.

Both halves of an event are gated mechanically.
A type in the registry is a promise that something raises it and something acts on it, and either half can go missing without breaking the build — an unsubscribed event still compiles and still fires, which from the emit site is indistinguishable from working instrumentation while the interaction reaches no table.
A check wired into `mise run check` parses the api-server sources and fails when a registry entry has no emit site, or none that consumes it.
It keys on emission, which goes through a single chokepoint, rather than on subscription, which has several legitimate forms — a saga spelling its subscription a new way would otherwise fail a correct build, and a gate that flags correct code teaches people to work around it.
Where it cannot follow a reference, it reports rather than passes.
It proves both ends exist, not that the consumer does anything useful; judging that stays with review.

What it does not cover is a module that never reaches the bus at all — the failure that produced these gaps.
Nothing mechanical catches that without a hand-maintained list of modules, which is a list that goes stale and can be satisfied without collecting anything, so the gate is deliberately scoped to the invariant it can actually hold.

The persist-activity saga runs only when activity tracking is enabled at install time (a chart-level toggle, on by default); the persist-agents, persist-actor-roles, and the startup bootstrap run unconditionally because the `agents` and `actor_roles` tables are also useful to consumers outside usage.

## Pseudonymization

Every actor identifier written to Postgres is replaced with `HMAC-SHA256(key, value)` rendered as a 64-char hex string.
The key — `ACTIVITY_HMAC_KEY` — is a per-install secret auto-generated by the Helm chart on first install and persisted across upgrades.

That covers Keycloak `sub`s **and** the messenger-native id of an actor who has no platform identity at all — the Telegram user driving a relay.
Both name a real person, so storing one in the clear beside a hashed one would spend the cost of pseudonymization without buying its protection.
The messenger id keeps its own field rather than sharing the actor column, which stays Keycloak-`sub` space so cross-table joins remain sound.
Real identity is deliberately retained on the other side of the split: the [logging](logging.md) audit trail records the raw value, because an investigation needs to know who, and that stream is governed at the log sink instead.

What this protects against:

- A database-only leak — backup exfiltration, replica compromise, a misconfigured read endpoint — yields opaque pseudonyms.
  Re-deriving identifiers requires the api-server pod or its mounted Secret.
- An inspector running views or ad-hoc analysis sees pseudonyms, not Keycloak subs.
  The inspector role can answer "how many users" without learning who they are.

What it does not protect against:

- An attacker with both the database **and** the api-server pod (or its Secret).
  Pseudonymization is GDPR Recital 26 risk reduction, not anonymization.
  The stored value remains personal data.
- Other surfaces that hold raw subs — K8s `owner` labels, OAuth-connection K8s Secret keys, `pending_approvals.owner_sub`, `identity_links.keycloak_sub`.
  Those are out of scope for this subsystem; activity log hardening is the first lever, not the only one.

Determinism is load-bearing — the same key applied across `activity_events.actor_sub`, `actor_roles.actor_sub`, and `agents.owner_sub` is what makes the views joinable.
Rotating the key orphans every existing row; it is treated as permanent for the install.

## Read interface

Five Keycloak-gated endpoints, all behind the `platform-inspector` realm role:

| Endpoint                     | Returns                                        | Audience                      |
| ---------------------------- | ---------------------------------------------- | ----------------------------- |
| `GET /api/usage/views`       | list of queryable view names                   | scripts, CLI scaffolding      |
| `GET /api/usage?view=<name>` | one view's rows as JSON                        | programmatic consumers        |
| `GET /api/usage/analytics`   | the usage analytics report as JSON             | programmatic consumers, tests |
| `GET /api/usage/report`      | the usage analytics dashboard as one HTML page | human inspectors              |
| `GET /api/usage/ui/signals`  | UI telemetry aggregates for a period, as JSON  | the QA agent, by API key      |

The dashboard and its JSON are one report: the api-server computes every number, embeds the result in the page as escaped data, and a script in the page only draws it, so charts fit the window's width and carry hover detail without the browser doing any arithmetic.
The page loads nothing but its fonts, follows the viewer's colour scheme, and takes the app's theme when the app embeds it.
The report has an address of its own in the app, `/analytics`, that inspectors bookmark and share.
The app signs the visitor in, asks a small status endpoint, open to every signed-in user, whether the caller holds the inspector role, then fetches the report with the Bearer token (a plain link cannot carry it) and shows it in a sandboxed frame that fills the window, the way artifact previews are shown.
A visitor without the role sees a no-access page at that address, with no number on it.
An **Analytics** tab in Settings, gated by the same status endpoint the way the Slack workspaces tab is, names the address and opens it.
A Download button on the report saves the page as it was served: a self-contained file that draws itself wherever it is opened.

When the inspector role is not configured at install time, the read endpoints are mounted as a no-op router.
Activity writes continue independently — the read API is gated on inspector configuration, the writes on the activity-tracking toggle.

A `_7d` or `_30d` suffix in a view name is a contract about whole days: the window spans complete UTC days and closes at today's UTC midnight, so a 7-day view read on a Monday morning covers the previous Monday through Sunday.
Today sits outside every window by design.
A day still in progress placed beside finished ones reads as a fall in usage rather than as a bar not yet filled, and closing on a day boundary is also what makes a windowed view reproducible — read twice in the same day it answers the same question, and a past week can be re-derived.
The cost is that the newest day takes up to 24 hours to surface; views with no suffix are unbounded and show it immediately.

## Usage analytics

The dashboard answers adoption questions in four sections, each stating its window:

- **Last 7 days** — rolling: the 7 complete UTC days before today, compared with the 7 before those.
  Weekly active, regular (3+ active days) and super (5+) users; abandoned users (signed in at least once, no active day in the window); users active in each of the last three weeks; Agents created and the share from a Starter Kit; and onboarding conversion — the users whose first week ended in the window and who reached 3 active days in it.
  The conversion window is shifted back on purpose: a user still in their first week has not had the chance to convert.
- **Onboarding** — cohorts of users by the calendar week (Monday to Sunday, UTC) of their first sign-in.
  A cohort appears only once every member has had a full first week, so no row is a partial one.
  The panels follow a cohort through its first day, first week and first three weeks.
  The funnel's sign-in and first-to-fourth active day stages count only users at least four days past their first sign-in, so each of them could have reached every stage; its last stage, active in week 3, counts only users three weeks in, with its own base.
- **All use** — the same activity measures per calendar week, the week in progress left out, plus adoption of each core feature, Starter Kit popularity and checklist completion.
- **Agents right now** — current state of the live Agents: set never to hibernate, out-of-memory events in 30 days (for Agents that still exist, each counted at the size the Agent had when it ran out), disk, Connections (shared knowledge bases included, the provider key every Agent is granted not) and shared knowledge bases.
  Hibernated Agents count; deleted Agents do not.

**An active day** is a UTC day on which a user sent a message to an Agent from any surface, or had a scheduled run fire on an Agent they own.
**A user's first sign-in** comes from the role record, not the activity log, so retention cannot make an old user look new.
**The core features** are scheduling, artifacts, skill sources, an owned Agent posting in Slack, and messaging an Agent created from a Starter Kit; the base views record when each user first used each one.

**A messenger turn is attributed through the identity link.** A Slack or Telegram turn records only the hashed messenger user who sent it.
The views resolve it through `external_actor_links` to the platform user, so a message sent from Slack counts toward that user's active days.
A sender who never linked an identity counts toward no one.

**Definitions live in views; windows live in the api-server.** The base views — users, messages, active days, feature firsts, Slack set-up, Starter Kit Agents, Agents created — hold one row per user, day or Agent with no window, and leave the core team out.
The api-server reads them, applies the windows, which a view cannot take as parameters, and builds every panel in one pure computation.
The current-state panels read the in-memory Agent replica; they count only Agents a non-core user created, which leaves out the core team's Agents and Agents another Agent started.
"Always on" is read against the install's default idle timeout, so an install that never hibernates by default reports every Agent without an override as always on.
An Agent without an override is read against the install's idle timeout; one that carries an override, which only an Environment or an Invocation target does, is read against that, as everywhere else.

### Source passthrough views

A second read surface serves an external usage-analytics pipeline, at the SQL layer rather than over HTTP: one `usage_src_*` passthrough view per table the subsystem reads, each enumerating exactly the columns allowed to leave that table.
The views are the privacy boundary — columns holding raw Keycloak subs, and application payloads never written for analytics, are omitted; the activity payload flows through as an object, with each key audited: identity keys are pseudonymized at the write boundary, user-authored identifiers (skill names, source URLs) pass through as the exposed columns already do, and free-form prose (the driver error message) is stripped — and the column list is the contract: a column added to a base table stays invisible until the migration adding it recreates the passthrough, so table migrations are never blocked from outside.
Aggregations live with the consumer, which reads nightly through a read-only Postgres login.
Access is held by a **group role**, `usage_readers` — credential-less and login-less, created by the chart where the chart manages Postgres and by an operator where it does not.
An operator grants that group membership to whichever login should read the metrics.
Membership binds the login to the group rather than to any view, which is what makes it survive: privileges in Postgres attach to the object rather than the name, so recreating a view discards every grant on it, and a passthrough must be recreated rather than replaced whenever a column is renamed or reordered — exactly the migration that changes what a consumer reads.
What the group holds is therefore a **reconciled state**, not the residue of past grants: the api-server re-grants SELECT on every passthrough it owns after running migrations, on each start.
That is a reconcile rather than a step inside the migration because three unrelated things can break the invariant — a passthrough is added, a passthrough is recreated, or the group is created only after the views already exist — and the actors behind them (migrations, the chart, an operator) have no ordering relationship to each other.
Reconciling is correct whatever order they ran in.
Being a reconcile also sets what it will and will not respect: it grants and never revokes, so it cannot narrow access on its own, but it treats the passthrough set as authoritative, so a privilege removed by hand is drift and comes back on the next start.
Withholding a passthrough from the consumer therefore means dropping the member or the view, not revoking a grant.
Where the group does not exist it does nothing at all; where the state already matches it reads and grants nothing.
It runs on every start either way, which is a handful of catalog queries.
Because a privilege step living in application code is otherwise invisible in the release, it reports itself: every start logs which passthroughs the group can read — read back from the catalog after the fact rather than echoed from intent, and including whether the group can reach the database and schema at all, since a privilege it cannot use is not access.
Anything it cannot make readable is warned about, under a name that separates what another start would fix from what needs an operator.
Failure is reported the same way rather than raised: analytics access is optional and the platform starting is not, so a reconcile that cannot complete degrades instead of holding back the boot.
The aggregate views are deliberately withheld from the group — a consumer able to read an aggregate would eventually key a metric on one, and renaming that aggregate would break it, which is the coupling this surface exists to remove.
Withholding them leaves the passthrough column lists as the only contract.
The group is inert until an operator adds a member, so an install that wants no analytics consumer has nothing to turn off.
This is the database-level twin of the inspector role above — the platform offers read-only access over the usage views, and an operator decides who holds it; who that is stays outside the platform's knowledge.
The passthroughs are deliberately outside the inspector surface: the `usage_*` views back the inspector dashboard and change with it, while the passthroughs serve analysis the platform does not own.

### Opening the report

For inspectors who have been granted the role: open `/analytics` in the platform UI, or go to **Settings**, pick the **Analytics** tab and press **Open the report**.
The report is built on every open, and its Download button saves a copy to pass on.
A user without the role sees a no-access page at that address and no Analytics tab; an install with no inspector role configured shows the report to no one.

## UI telemetry

How people use the web UI itself — what they open, what they click, where they struggle — so that a QA agent can turn friction into reproducible UI bugs.
It is collected in the browser, by the platform's own code, and never leaves the cluster.

**Off unless the install turns it on.** A chart value, off by default and dependent on activity tracking, enables it; for now it is on only in the DEV environment, until the people using a production install are told through the terms of use.
The browser asks the api-server at start whether it is on, and with it off installs no listener and keeps nothing; the api-server ignores reported batches and does not mount the signals endpoint.

**What the browser records.** Every event names the route as a pattern, never with an Agent, Session or kit in it, and the element by its test id, the stable identity the UI already gives its controls.
A test id built from an identifier — a Connection, a repository, an account login — is reduced to its fixed prefix before it is recorded, and a test in the UI keeps the list of such prefixes complete.
No input value, message text or free-form error text is ever recorded.
The kinds are:

- a **view** of a route, with how long the page was open before the user left it or hid the tab;
- an **action** — a click on an element with a test id, caught by one listener for the whole page;
- a **signal**, computed in the browser: a rage click (three clicks on one element within a second), a dead click (a button, link or tab that within a second changed nothing in itself, opened or closed no dialog, menu or toast, and did not change the page address), an error shown (an error toast or a form error, attributed to the field or to the click just before it), a script error, a navigation bounce (back to the previous page within five seconds), an abandoned dialog (one the user typed into and closed without an action), and a slow request (a call to the api-server that took longer than a few seconds, named by its procedure);
- a **journey step** — the start, submission and completion of the key journeys: an Agent from a Starter Kit, a Slack channel bound, a schedule created, an artifact uploaded.

Each page load gets a random tab id and numbers its events, so the order within a tab is exact; a view takes its number when the page opens, so it precedes what happened on it.
The browser sends batches of at most fifty events every ten seconds and when the tab is hidden, with the build it runs and each event's age instead of a clock time, which the api-server turns into a time of its own — a skewed client clock cannot misplace an event.

**Storage.** A table of its own rather than the activity log: it is far busier and kept 30 days instead of 180.
The actor is pseudonymized with the same key as every other actor column.
Writes are skipped entirely when UI telemetry or activity tracking is off; retention still ages out what an earlier setting left.

**Reading.** Base views leave the core team out, attach to each signal the last ten views and clicks before it in the same tab, and place each journey step against the start of that journey.
The api-server applies the period on top of them and drops every row that fewer than three distinct people stand behind.
The signals endpoint returns, for the period: the builds seen; use per route and element; friction per signal, route and element with its rate against the route's views and the same rate for the period just before; each journey's steps with the people who reached them and the median time from its start; and the most common trails — a signal with the steps that led to it, identified by a hash of the signal, its place and the step sequence, so the same path keeps its identity across periods.
A row names the newest build its signal was seen on.
The period is at most 31 days, the retention.

The record is pseudonymized and personal data, like the activity log; the notice a production install needs belongs to the terms of use, outside this subsystem.

## Retention

A weekly retention job runs a bulk DELETE of rows in `activity_events` older than 180 days.
It is one of the scheduled per-period jobs described on [platform-topology](platform-topology.md) — Redis-backed, one execution per period across the api-server replicas, each tick idempotent.

A second, daily job deletes UI telemetry older than 30 days; it registers under the same condition.

Retention registers only when activity tracking is enabled: an install with writes disabled ages nothing out, keeping whatever history existed when the toggle flipped.
Retention bounds every activity-based panel to the last 180 days; cohort membership does not age out, because the first sign-in lives on the role record.

## Core-team exclusion

Pilot metrics are intended for external users; the platform team's own traffic would distort the numbers.
Two helper views capture the exclusion:

- `usage_core_actor_subs` — pseudonymized subs flagged with the configured core realm role (`actor_roles.is_core = true`).
- `usage_core_agents` — agent IDs whose owner is in the core set, computed by joining the `agents` mirror.

Every pilot view applies `AND actor_sub NOT IN (SELECT … FROM usage_core_actor_subs)` (or its `agent_id` / `owner_sub` analogue) so core-team traffic never reaches inspector-facing aggregates.
The dashboard's base views go one step further and are built on the non-core user set, so every panel counts only those users and the Agents they created; the dashboard says so in its header.
The `is_core` flag is populated at auth time from the JWT's `realm_access.roles` — a user added to the core role only takes effect after their next login.

## Trust boundaries

- **Inspector role gates the read API.** Most writes are unauthenticated to *the subsystem* — they originate inside the api-server process from already-authenticated user requests on other routes, and the activity log inherits whatever trust boundary the originating route enforced.
- **One write route belongs to the subsystem.** `usage.entryPointChosen` is an owner-scoped tRPC mutation: the actor is the session's Keycloak `sub`, never a client-supplied field, and the input carries the choice alone.
  A caller can therefore only write about itself.
  Repeats are bounded by a partial unique index — one `entry_point_chosen` row per actor — so a client that replays the call cannot inflate the entry-point views.
- **The UI telemetry mutation writes only about the signed-in caller.** It takes the actor from the session, refuses an API key, and caps how many events one person may write per minute on each replica, dropping the rest.
- **An API key reaches exactly one read endpoint.** A key carries no realm roles, so for the UI signals endpoint alone the api-server asks Keycloak whether the key's owner currently holds the inspector role, caching the answer for a minute; every other read route still needs the role on a signed-in session.
- **Membership in a read-only group role gates the analytics surface.** The external consumer reads the `usage_src_*` passthroughs as a member of `usage_readers`, which holds SELECT on the passthroughs and nothing else — not the aggregate views, not the base tables — no HTTP path, no table or write grants, no credential of its own.
  Adding a member is an operator act the platform never sees; removing one is how access is withdrawn.
  The group role itself confers nothing until someone is added to it.
- **HMAC key gates re-identification.** Holding the key (an in-cluster K8s Secret mounted into the api-server pod) is what lets a reader correlate a pseudonym back to a Keycloak `sub`.
  Database-only access does not.
- **Ad-hoc SQL is intentionally not exposed.** Earlier iterations included a `POST /api/usage/query` taking raw SQL.
  It was removed: an inspector with that endpoint can read other Postgres tables containing credential material (refresh tokens, HITL payloads).
  Inspectors get views; operators wanting psql go through `kubectl exec`.
