# Usage tracking

Last verified: 2026-12-02

**Usage tracking** records what people do on the platform as **Activity Events** in Postgres, and shapes them into SQL views.
It answers operator questions, such as turns per Agent or schedule fires, and adoption questions, such as who comes back each week.
An **Inspector** reads it through the usage analytics report, and an external analytics pipeline reads a set of passthrough views.
Every user id is pseudonymized before it is stored.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/usage-tracking-flow.dark.svg">
  <img src="../diagrams/usage-tracking-flow.light.svg" alt="Other api-server modules raise events; the usage sagas write them to Postgres with every user id hashed; the usage routes serve the views to an inspector, and an analytics consumer reads the passthrough views; the web UI reports its own events to a separate log">
</picture>

## How it works

The subsystem lives in the `api-server`; the `controller` and `agent-runtime` take no part.
Three choices shape it:

- **The read interface is SQL views.** The definitions of a metric, such as what an active day is, live in views, and readers never see the raw event table.
- **Storage is pseudonymized.** Every user id is hashed with a per-install secret before it reaches Postgres.
- **Access is a separate role.** The role that reads the aggregates is independent of the role that uses the platform.

### Recording

Other modules raise domain events on the `api-server`'s event bus as people work.
Examples are signing in, chat and channel turns, opening a shell, schedule fires, connecting a provider and publishing an artifact.
Usage sagas subscribe and write one Activity Event per interaction, with its actor, Agent, **Surface** and outcome.
The generated [activity events](../activity-events.md) page lists every event and where it fires.
Other sagas keep a few projections beside the log:

- the **Agent Mirror**, which records each Agent, its owner, its Starter Kit and the Agent that spawned it, and outlives the Agent's deletion;
- the actor roles, which record whether a user carries the core-team role and when they first signed in;
- the links between a Slack or Telegram user and the platform user they linked to, both sides hashed.

A few rules decide what the numbers mean:

- A turn counts the same whether it came through a Channel or the relay that the browser chat and the CLI share.
- A **Session Turn** counts when the prompt is sent, not when the reply lands, so a dropped connection cannot lose it.
- Only prompts a person typed count; a prompt the machine sends marks itself, and the relay skips it.
- An ambient turn, a message an Agent reads without being addressed, is marked so, and the views leave it out of active use.
- A connect event fires for every kind of authentication, once, and names the provider.
- An out-of-memory restart is observed from the controller's status of the Agent, because nothing raises an event for it.

An interaction is recorded even when it already leaves state behind.
That state holds raw user ids, and the activity log holds pseudonymized ones, which is the only space where both a join and a safe read work.
A check in `mise run check` fails when an event type has no place that raises it, or nothing that consumes it.

Activity writes run only while `apiServer.activityTracking.enabled` is on, which is the default.
The Agent Mirror and the actor roles are written either way, because other readers use them too.

### Pseudonymization

Every actor id is replaced by an HMAC of it under a per-install key, `apiServer.activityTracking.hmacKey`, which the chart generates when left empty.
The same input gives the same output, so tables still join and group by user.
This covers platform user ids and the messenger id of an actor with no platform identity.

A database-only leak, such as a stolen backup, yields only pseudonyms.
Re-identifying a user takes the key, which the `api-server` pod mounts from a Secret.
This is pseudonymization, not anonymization: the stored value is still personal data.
Other surfaces that hold raw user ids are out of this subsystem's scope.
Rotating the key orphans every row, so it is permanent for an install.

### The inspector report

Inspectors carry the realm role named by `keycloak.inspectorRole`; the chart creates the role and an `inspectors` group mapped to it.
An operator grants access by adding a user to that group.
The role gates the usage endpoints: a list of views, one view as JSON, and the analytics report as JSON or as one HTML page.
When no role is configured, the read endpoints answer nothing, and writes go on.

The `api-server` computes every number of the report, and the page only draws them.
Inspectors open it at `/analytics` in the app, or from the Analytics tab in Settings, and a Download button saves a self-contained copy.
A user without the role sees a no-access page with no number on it.

The report answers adoption in four sections: the last seven days, onboarding cohorts by the week of first sign-in, all use per week, and the Agents that exist right now.
An active day is a UTC day on which a user messaged an Agent from any surface, or had a scheduled run fire on an Agent they own.
A Slack or Telegram turn counts for the platform user only through the link that user made.
A view with a day window covers whole UTC days and leaves today out, so a day still in progress never reads as a fall in use.

### Core-team exclusion

The platform team's own traffic would distort the numbers.
The actor roles record who carries the configured core role, from the token at sign-in, so a change takes effect at the user's next sign-in.
Every pilot view leaves out the core team's activity and Agents, and the report says so in its header.

### Passthrough views

A second surface serves an external analytics pipeline at the SQL layer.
It is one passthrough view per table the subsystem reads, each listing exactly the columns allowed to leave.
These views are the privacy boundary: raw user ids and free-form text are left out, and a new column stays hidden until a migration adds it.

Access is held by a group role, `usage_readers`, which has no login and no credential.
An operator grants membership to whichever login should read, and the platform never learns who that is.
The `api-server` re-grants read access on every passthrough at each start, because recreating a view drops its grants.
It grants and never revokes, so withdrawing access means removing the member.
The aggregate views are withheld from the group, so the column lists stay the only contract.

### Retention

A weekly job deletes Activity Events past a fixed age, in one replica per period.
It runs only while activity tracking is enabled.
A user's first sign-in lives on the actor roles, which are never pruned, so retention cannot make an old user look new.

### UI telemetry

**UI telemetry** records how people move through the web UI, so a QA agent can turn friction into reproducible UI bugs.
An install turns it on with `apiServer.activityTracking.uiTelemetry.enabled`, which needs activity tracking.
While it is off, the browser records nothing and the `api-server` ignores what arrives.

The browser records page views, clicks on elements with a test id, steps of the key journeys, and friction it detects, such as rage clicks, dead clicks and errors shown.
It records a route as a pattern and cuts an identifier out of a test id.
It records no input value, message text or error text.
The events go to a log of their own, pseudonymized like every actor id, and a daily job deletes them after a month.

The UI signals endpoint serves friction, journeys and the trails that led to each signal.
It leaves out the core team, and every row that fewer than three people stand behind.

## Guarantees

- Every user id is pseudonymized at the repository boundary, before it reaches Postgres.
- Readers see views, never the raw tables, and no endpoint takes ad-hoc SQL.
- Only a user with the inspector role reads the usage endpoints.
- A user's API key reads only the UI signals endpoint, and only while its owner holds the inspector role; an Agent's key never does.
- The analytics group role reads only the passthrough views, and only an operator adds a member.
- The one write the subsystem owns, a user's choice of how to start, names its actor from the session, never from the input.
- Machine-sent prompts and ambient turns never count as a person using an Agent.
- Core-team activity never reaches an inspector's aggregates.
- The Agent Mirror and the actor roles are kept whether or not activity writes are on.

## Related

- [activity events](../activity-events.md): every recorded event and where it fires.
- [case-studies](case-studies.md): the inspector gate that the actor roles serve.
- [metrics](metrics.md) and [spend-limits](spend-limits.md): spend, a different question from activity.
- [logging](logging.md): the audit trail, which keeps raw identities for investigations.
- [security-and-credentials](security-and-credentials.md): identity and the GDPR framing.
- [platform-topology](platform-topology.md): the periodic jobs that run retention.
