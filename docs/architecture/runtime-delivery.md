# Runtime delivery and the runtime channel

Last verified: 2026-12-09

**Runtime delivery** is how an Agent's desired configuration reaches its running machine, and how one-shot directives run there exactly once.
Agents, connections, harness configuration, invocations, knowledge bases, schedules and skills all produce what it delivers, and none of them owns the path.
The **runtime channel** is the set of calls between the api-server and agent-runtime that carries it.
What each kind of Contribution is belongs to [connections](connections.md); everything from the outbox onward is here.

## What it carries

A delivery carries three things:

- **Contributions**, the agent's full desired configuration: env, files, MCP entries and skills.
  They travel as a full snapshot, and the agent reconciles them by diff.
  A hash of the snapshot skips a push that changes nothing.
  The snapshot also holds the platform's own contributions, such as the agent's platform MCP entry and its display name.
- **Events**, ordered one-shot directives the agent runs once.
  Their kinds include a Schedule's trigger, seeding a repository into the workspace, running a setup command, the agent's Session defaults and writes to the harness's own config file.
  They also open the agent's first Session at create, deliver a sub-agent's or satellite's outcome, carry a message between Sessions, and write the Startup Items a kit declares.
  Another tells the agent that a Connection's credential changed.
- **A version**, one counter per agent, bumped on every Contribution edit and every new event.
  It is the one cursor the agent acknowledges.

The exact payload shapes are in the [runtime contract types](../../packages/agent-runtime-api/src/modules/runtime/).

## How it works

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/runtime-delivery-apply-state.dark.svg">
  <img src="../diagrams/runtime-delivery-apply-state.light.svg" alt="The api-server commits a change with its version and outbox row, enqueues the agent, and a delivery worker sends the state and events to agent-runtime with applyState and records the outcome; on boot agent-runtime calls hello, and a sweep every minute re-enqueues running agents that are behind">
</picture>

1. **The change commits.**
   A change to what an agent should hold writes the change, bumps the agent's version and updates the agent's outbox row in one Postgres transaction.
   It then enqueues a job for the agent, and the person's request returns at once, whether or not the agent is reachable (steps 1 and 2).
2. **A worker delivers it.**
   A delivery worker runs on every api-server replica.
   It skips an agent that is not `Ready`, and otherwise builds the current state and the pending events and sends them with `applyState` (steps 3 to 5).
3. **The agent applies it.**
   agent-runtime reconciles the Contributions kind by kind, then runs the events in version order (step 6).
   It answers with the version it applied, the events that settled, and any driver that failed.
   A failed driver's part stays unsettled for the next delivery, without blocking the rest.
4. **The worker records the outcome** and marks the settled events as delivered (steps 7 and 8).

Jobs for one agent merge into one.
A change that arrives while a delivery is in flight runs right after it.
An agent rejects a version older than the one it applied, so two replicas racing cannot roll it back.

### Catch-up with `hello`

When agent-runtime boots or wakes, it calls `hello` with the version it applied, its runtime version and its capabilities (step 9).
`hello` never carries state: when the agent is behind, the api-server enqueues an ordinary delivery (step 10).
An agent whose disk no longer matches its cursor, such as after its env file was lost, reports itself as never applied, and gets the whole snapshot again.
The api-server also re-enqueues an agent that is still behind when its `Ready` condition comes back, as after its gateway restarted.

### Recovery

Postgres is the truth, and Redis is only the signal that a row changed.
A sweep runs every minute, finds every agent that is behind, and re-enqueues the ones that are running (steps 11 and 12).
It leaves a stopped agent's row alone, since nothing could apply it, and `hello` catches it up on the next wake.
When the sweep cannot tell whether an agent runs, it re-enqueues it anyway, and the worker skips it if it is down.
So a Redis outage slows delivery to the sweep's pace but loses nothing.

## Events

Each event has an id made of a key and its fire time.
agent-runtime records, per key, the last fire time it ran, so a redelivered event settles without running again.
An id with no readable fire time settles without running.
Each producer sets when its events expire, so a stale backlog never replays, and the agent checks the expiry too.

An event settles when its handler accepts it, not when the work finishes.
`applyState` runs one at a time per agent, so a slow handler would stop every other delivery for that agent.
A handler whose work can outlive the call settles at once and reports the outcome later over the event report.
A Schedule's Precheck, a sub-agent's trigger and a script sub-agent's run work this way.
That work is lost if the machine stops before it ends, because the event has already settled.

A handler that fails leaves its event unsettled, and it is delivered again until it succeeds or expires.
An event can run twice only when the machine crashes between the work and the record of it.

### Workspace events

Seeding a repository and running a setup command change the workspace.
They run with the agent's own env, so their git and `gh` calls carry the agent's connection placeholders through the gateway.
While one is pending, the agent shows as *preparing workspace*, and chat waits rather than racing it.
A workspace event that fails holds back the agent's later events, so a first Session never opens on a seed that did not happen.
The runtime reports the reason, and the chat shows it with the attempt it is on.
Retries are bounded: once they run out, the event is recorded as failed, the agent leaves *preparing workspace*, and the chat offers a retry.

### Re-listing a Connection's models

The owner replaces a model provider's key, and the gateway injects it once it has synced the Secret, seconds later.
An agent that already failed to list that provider would wait minutes for its next try, so the api-server sends each agent granted the Connection a `connection-credential-changed` event.
It names the Connection, carries no part of the credential, and expires after ten minutes.
The runtime starts a model catalog refresh and settles the event at once, so the delivery never waits for a gateway round trip.

### Reports from the agent

The **event report** carries an event's outcome back: **ok**, **declined**, or **failed** with a reason.
The api-server finds the event by its id and the calling agent, which is the ownership check, and routes it to the subsystem that produced it.
A report is idempotent and not durable: one that fails to send is logged, and the outcome is never recorded.

Three other reports ride the same channel and belong to their own pages:

- which Session produced an artifact ([artifact-library](artifact-library.md));
- the kinds of Sessions an agent holds ([metrics](metrics.md));
- permission requests nobody can answer ([home-feed](home-feed.md)).

## The agent side

Every agent image ships a **runtime manifest** that binds each Contribution and event kind to a driver.
The built-in drivers are on by default, and a manifest lists a kind only to configure, replace or turn it off.
The kinds an agent advertises on `hello` come from the drivers it resolved, never from a separate list.
A malformed manifest or an unknown kind fails the boot.

A driver compares the snapshot with what it wrote before: it adds new Contributions, updates changed ones and removes the ones that left.
A file write is atomic, so a reader sees the old file or the new one.
Writers that take the file's lock never overwrite each other's changes.
A file the driver cannot parse is never treated as empty.

## Versions and capabilities

The routes carry the protocol's major version.
A new kind or an optional field stays on the same major, gated by capabilities, and a new major comes only with a breaking change.
An older agent on a newer api-server is the common, supported case.

The api-server drops the kinds an agent does not advertise when it builds the payload.
The Agent then shows its owner what its runtime refused, and the update that fixes it when one exists.
A `hello` that advertises other kinds raises the version, so an image update delivers the parts the old image refused.
A dropped workspace event is recorded as failed at once, so the agent never waits for it.
A capability can also gate a whole flow, such as publishing a knowledge base, which then fails visibly with a hint to update the agent.

## Guarantees

- One agent's delivery never waits on another's; a wedged agent slows only its own.
- A person's action never waits on whether the agent is reachable.
- Every change is durable in Postgres before any call to the agent, so a lost job or call loses nothing.
- An event runs once per key and fire time, unless the machine crashes between the work and its record.
- The api-server is the only caller of `applyState`, and the agent's only way back is its gateway.
- A kind the agent does not support is dropped visibly, never delivered silently.

## Related

- [connections](connections.md): what each Contribution kind is and where it comes from.
- [schedules](schedules.md): trigger events and the Precheck.
- [invocations](invocations.md): sub-agent triggers and script runs.
- [harness-config](harness-config.md): the harness config event and the settings panel.
- [skills](skills.md): skill installs as Contributions.
- [agent-lifecycle](agent-lifecycle.md): when an agent is `Ready`.
