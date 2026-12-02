# Agent lifecycle

Last verified: 2026-12-02

## Overview

An **Agent** is the durable, owned, runnable resource.
It is a definition the api-server owns and a set of observations the controller writes, both in the Agent Store ([persistence](persistence.md#postgres)); on an install that has not switched its authority, the same record is an `Agent` custom resource.
Its machine runs on its owner's [VM runner](vm-runner.md) while the Agent is awake, and stops when it hibernates.
**Sessions** live inside a running machine: each ACP session is a short-lived conversation that the machine's persistent agent process serves.
The lifecycle is driven by three actors:

- **Users** drive both management and sessions, but along different paths.
  The **UI** and the [CLI](cli.md) are the management surfaces — creating, configuring and deleting Agents all flow through tRPC on the api-server's public port, which is the sole writer of the Agent's definition.
  Sessions can be driven from the UI **or** from a connected channel (Slack, Telegram).
  Channels never hit management endpoints; they dial the api-server's ACP relay only, with identity scoped to the individual messenger user driving the session.
  Channel internals live on [channels](channels.md).
- The **api-server's scheduler** fires triggers on RRULE occurrences, delivers them durably over the runtime channel's outbox, and pokes the Agent awake so a fire lands even on a hibernated Agent ([schedules](schedules.md)).
- The **controller's idle checker** hibernates running Agents that go quiet.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/agent-create-and-run.dark.svg">
  <img src="../diagrams/agent-create-and-run.light.svg" alt="Numbered steps: a person creates an agent at the api-server, which writes it to the Agent Store; the controller sees the change and asks the owner's runner for a machine; the machine says hello through its gateway and then receives its state and the chat">
</picture>

## Diagram

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant API as api-server
  participant C as controller
  participant S as Agent Store
  participant K as K8s API
  participant R as vm-runner
  participant M as machine<br/>(agent-runtime + harness)

  Note over U,K: Create — UI only
  U->>API: create agent
  API->>K: write pull Secret<br/>(if registry credential)
  API->>S: write Agent definition
  C->>K: reconcile<br/>Secret + Service + NetworkPolicy<br/>+ gateway StatefulSet(replicas=0)
  Note over S: an install that has not switched<br/>keeps the custom resources instead

  Note over U,M: Connect-driven wake — UI tab attach OR channel inbound message
  U->>API: ACP frame for session
  API->>S: poke activity
  C->>K: scale gateway StatefulSet → 1
  C->>R: ensure power on
  R-->>M: guest boots, agent-runtime answers
  API->>M: relay ACP frame

  Note over API,M: Schedule fire — RRULE match, not in quiet hours
  API->>API: insert trigger event into runtime outbox
  API->>S: poke activity<br/>— the reconciler starts a hibernated Agent
  API->>M: applyState — delivered only once Ready
  Note over M: a fire with a Precheck settles on acceptance<br/>and decides afterwards; one without settles<br/>once the prompt is submitted
  M->>API: report the Precheck verdict, whichever it was
  Note over M: then opens an in-process ACP session<br/>(session/new or session/resume),<br/>submits the task as a prompt<br/>— unless the Precheck declined
  Note over M: undelivered events expire after a TTL

  Note over C: idle checker probes the machine,<br/>no active sessions/triggers
  C->>R: stop machine
  C->>K: scale gateway StatefulSet → 0
  Note over M: machine stops,<br/>disk + Secret + Services preserved

  Note over U,K: Delete — UI only
  U->>API: delete agent
  API->>S: delete Agent definition
  C->>K: tear down owned resources
  C->>R: delete machine and disk
```

## Phases

### Create

Creation is per-purpose: the plain create picks an image, and a [starter kit](starter-kits.md) apply is the entry for anything preconfigured.
The **Agent Kind** marker survives only on agents stamped before kits: a knowledge base is now a kit that declares one capability, and a marker the platform no longer knows reads as no kind at all.
A kit apply is the plain create with the kit's grants, followed by the kit's schedules and channel binding, compensated by delete on failure.
A new agent takes its template's mounts, storage size and the trusted egress preset — or, for a kit that declares any of them, the kit's — and shares its owner's [memory pool](vm-memory.md) instead of holding a size of its own.
A plain create names neither a harness nor a provider, since each session picks both ([below](#session-inside-the-machine)): it boots the default Template on the harness of the owner's [default for new agents](profiles.md#the-default-for-new-agents) (their pick, else the base default), else the install's default harness, and grants one provider Connection of the caller's that the harness runs on: the default's provider when the caller holds an active one the harness runs on, else the first in the harness's provider order (its home provider first, then the shared alias order), the oldest of that alias.
A create that grants a provider it was not named answers which one and what chose it — the default, a starter kit's or Template's providers list, or the harness's provider order — and the CLI prints it; one that grants none, or an Environment, answers nothing.
One, not every fitting one, so the [default](harness-config.md#session-settings) sits on that provider: the owner's [default for new agents](profiles.md#the-default-for-new-agents), saved at create, else the one its runtime saves at its first `hello`, the model its image presets, and no call goes to a provider the owner never chose for this agent; picking a profile that runs on another provider grants that provider on its Providers section.
A custom-image Template names the harness it wraps, if any, and may list its providers.
A create that names a provider gets that one alone, and starts on what that provider runs: a default Template create that names no harness boots on the harness of the owner's default for new agents when the provider runs it, else the install's default harness when it runs that, else the first harness the provider runs; the default for new agents becomes its chat default only when it names that same provider, and otherwise its chat default is saved at create as the provider's preferred model for the harness, once the provider has listed its models.
A create may also name the harness, the model (`<provider>/<model id>`) and the per-session settings its chat default starts on; the pair is checked before anything is written, against the Connections the create grants and what they list for that harness, and saved before the first `hello`, so the shared CurveBender a `hello` grants an agent with nothing to run on is not granted beside it.
A Template create answers what its agent starts on — the harness, the chat default's model (none while the first start picks it), and each provider granted with what chose it and the harnesses it runs — and the CLI warns when no provider the caller named runs that harness.
A create from a [starter kit](starter-kits.md) that lists its providers gets one of them first, when the caller holds one, and the harness's order otherwise.
Only a template create gets default providers; a bare image and a [sub-agent](invocations.md) hold only what they name.
A first agent is often created before its owner has any provider, so connecting a provider gives it to each of the owner's agents that holds none, when it is the owner's first provider that agent's harness runs on.
An agent that holds none while an older such provider exists was detached on purpose, and stays so.
A create may also name a repository to seed into the work directory before the first session; it rides the runtime channel rather than the Agent's definition ([runtime delivery](runtime-delivery.md#event)).
See [knowledge-bases](knowledge-bases.md) for what a knowledge base adds on top of what follows.

The api-server writes a new Agent whose definition carries its image, harness, limits, disk, secret refs and grants — a `control` definition row, or a custom resource on an install that has not switched, whose mounts and env have no column.
There is no stored desired state — running-vs-hibernated is observed status the controller derives from activity.
The controller reconciles a paired set of owned resources: the gateway's StatefulSet, the Agent's Service and the `<agent>-gateway` proxy Service, the gateway-ingress NetworkPolicies, and a per-Agent Envoy bootstrap ConfigMap + leaf TLS Certificate.
The Agent's Service selects its owner's runner and maps the agent port onto the one the machine publishes there, so the api-server dials an Agent as it would any pod ([vm-runner](vm-runner.md)).
The machine itself is the runner's to run, and its storage is one disk on that runner's claim, holding `HOME` and the machine's root ([vm storage](vm-storage.md#the-disk)).
With the [owner gateway](credential-gateway.md#owner-gateway) on, an Agent has no gateway StatefulSet, bootstrap ConfigMap, leaf or gateway NetworkPolicies of its own: it keeps its `<agent>-gateway` Service, which selects the owner's gateway pod, and its ext-authz Service.

When the create request carries a private-registry credential, the api-server writes an agent-scoped `dockerconfigjson` pull Secret *before* the Agent and rolls it back if that write fails; the controller hands that Secret first, ahead of any install-wide default, to whatever pulls the image — the owner's runner.
It never enters the agent, and a bad one surfaces as a pull failure rather than a create-time error.
See [security-and-credentials](security-and-credentials.md#image-pull-credentials).

Every harness ships in one image; a workload's image adds its own files ([agent-images](agent-images.md)).
The platform contract is two fixed-path executables: a chat entrypoint (spawned as the ACP subprocess for chat-mode sessions) and a terminal entrypoint (spawned attached to a PTY for terminal-mode sessions, told which session to resume; a shell session runs the agent user's login shell instead).
agent-runtime otherwise treats the harness as opaque.
It also reserves the loopback **Artifact API Port** for the Agent's own [Artifact API](artifact-library.md#interactive-pages): the platform never starts anything there, and a server left running on it does not keep the Agent awake.
The machine's disk is made with the machine, at its owner's pool size, so no first start waits on storage ([vm storage](vm-storage.md#the-disk)).

A machine's env at start is composed by the controller from platform wiring only — last occurrence wins, with `PORT` server-enforced:

1. **platform envs** — proxy + auth wiring rendered by the controller (`HTTPS_PROXY`, harness URL, ext-authz routing, etc.).
2. **chart-level platform defaults** — any `env` the install declares as defaults.

Everything tied to an Agent's *configuration* rides the runtime channel as contributions instead, never the definition: connection-derived env (credential placeholders the gateway swaps on the wire; a provider Connection's in a layer of its own), user-typed env (the Environment editor), template env, and file contributions.
The api-server stores user-typed and template env in Postgres and delivers all configuration at the next idle turn with no restart, ordering user env ahead of connection/secret env so it wins on a name collision.
Template env is seeded at create time only, so editing a Template never re-flows into a running Agent.
See [connections](connections.md) and [runtime delivery](runtime-delivery.md).

### Template upgrade

Templates are captured at create time; an install upgrade reconfigures no existing Agent beyond its image.
The api-server reports an update when an Agent's image differs from its Template's current image, and [moves](agent-images.md#image-updates) the Agent there by itself, never during work, and back when the Agent cannot start or keep running on it — except for a start the node refused, which holds the move and leaves the upgrade waiting.
Retired per-harness templates resolve to the default Template even when an install retains their old definitions.
The upgrade preserves the Agent's chosen harness; when an older Agent has no explicit choice, its retired template identifies the harness to carry forward.

A user may apply an upgrade sooner, confirming the target image and restart cost; the api-server refuses a target that changed since confirmation.
A running machine restarts; a hibernated Agent takes the image on its next wake.
No configuration is re-seeded: template env stays frozen to preserve user edits, and mount/storage changes still require recreating the Agent.
A runtime advertising kinds its predecessor did not is re-delivered the Contributions the old image refused, closing the capability gap ([runtime-delivery](runtime-delivery.md#capability-negotiation)).

### Wake

Every caller that sends work to an Agent — the api-server's ACP relay, channel adapters, skills management — routes through a single reachability primitive in the api-server.
The primitive's contract: **the controller-published `Ready` condition is the authoritative answer to "can I call this Agent?"** The primitive pokes activity by bumping the Agent's activity — the `last_activity_at` signals row with the token that changes with it, the `agent-platform.ai/last-activity` annotation on an install that has not switched — and the controller is woken by the store's change feed, or by the informer on the custom resources, so the reconciler starts any Agent with recent activity.
It single-flights concurrent waits per Agent, and bumps the same signal on every successful call, so any caller implicitly keeps the Agent warm.
The web UI shows hibernation as no state of its own: a hibernated Agent reads as *Idle*, like a running one with nothing to do, and nobody wakes it by hand.
Its chat, and each configuration panel that needs the running Agent (model settings, skills, a schedule's past runs), wakes it whenever the page is shown and finds it asleep, a stopped Agent included but not one held over its budget, and shows the ordinary start wait meanwhile.
One sleep gets one wake: a wake already running counts as it, so a chat and a panel open together wake the Agent once, and a wake that fails leaves the Agent asleep until it is seen awake again, so a failing wake is no loop; the chat then says the Agent isn't running and offers a Start button.
An Agent that falls asleep under an open chat, as when the tab's connection dropped, is woken again once the page is visible; a hidden page follows the Agent but wakes nothing, its sidebar included.
An Agent whose last start never came up shows as an error with that start's reason and a Start button; its open retries the start once.
Its sidebar agent view wakes it once per open (the open lasts until the user goes back to All agents), and offers a retry when the Agent stays asleep ([home-feed](home-feed.md)).
An Agent still falling asleep is woken once it is asleep.
The deliberate opt-outs never wake anything: a **passive** relay connection (`passive=1`) fails closed unless `Ready`, takes no pin and never bumps activity; the per-agent tRPC relay takes no pin, waits out a wake already asked for without stamping activity, and keeps the stamp fresh while a view is open.
The agent relays — ACP, per-agent tRPC, terminal, browser stream and SSH — do not wait for `Ready` alone when they hold a socket.
`Ready` arrives only after the controller's next reconcile, and a running agent's `Ready` goes down whenever the controller cannot reach its owner's runner or the runner misses a probe under load, while the guest itself still answers.
So a relay whose hold began on a hibernated Agent, or on a running one that is not `Ready`, also asks the agent's `/healthz` through its Service at a short interval, and opens its upstream on the first answer once the cached Agent shows `GatewayPodReady`.
That answer is weaker than `Ready`: it does not say which machine answered.
It is trusted only where a single machine can answer.
On a wake from hibernation that holds because hibernation stops the agent's machine, so what answers came up for this wake; for that reason the controller publishes hibernation only once the runner has confirmed the machine stopped ([Hibernate](#hibernate)).
On a running agent it holds while `AgentPodReady` was published for the Agent's current spec and its reason is not `MachineRestarting` or `MachineStopping`, and no stop is asked for.
A machine the runner restarts — onto a new spec, or because its guest stopped answering — keeps answering on its port until the restart stops it, so the controller publishes `MachineRestarting` for the whole restart, and keeps it while the runner cannot be reached; a hold on such an agent, on one whose readiness is from an older spec, or one that sees a restart begin while it polls, waits for `Ready`.
A stop ends that polling, and a wake that fails still closes the socket with its cause.
Each hold records a span of its own ([observability](observability.md#relay-traces)).
Contributions are applied out-of-band by a single background worker (a machine's `hello` is presence-only — it just signals the worker to dispatch).
The worker dispatches **only to a Ready agent** — the same readiness gate the relay's `ensureReady` uses — so an apply never targets a machine that is down or restarting; when the agent isn't Ready the outbox row stays unsettled and the periodic sweep re-dispatches once it is.
Each apply runs every contribution to termination and records which drivers failed; a degraded agent (failed installs retrying in the background, capped) surfaces via its `contributionFailures` badge and never wedges.
Readiness itself does **not** wait on contributions — configuration applies in the background.

Three paths trigger a wake:

- **Connect-driven** — the api-server is about to forward an ACP frame to a hibernated Agent and ensures readiness before the relay completes.
  The frame can originate from a UI tab attaching to a session or from a channel worker (Slack / Telegram) routing an inbound message to its bound session.
- **Schedule-driven** — a schedule fire commits a `trigger` event to the runtime outbox, then pokes the Agent awake without waiting for readiness; the boot-time `hello` catch-up delivers the event once the Agent is `Ready`, and the event's TTL bounds how stale a fire can land (see [Schedule fire](#schedule-fire)).
- **Skills-management-driven** — install / uninstall / private-source scan / publish all route through the same primitive before reaching the agent (scan and publish reach agent-runtime directly over the harness port; install/uninstall keep the Agent warm so the apply worker dispatches the bumped outbox).
  See [skills](skills.md).

Wake is bounded — the primitive polls readiness with backoff and gives up after two minutes, and a per-replica watch releases each wait the moment the condition flips and backs a read cache.
A read bypasses that cache when its result decides a write — spec read-modify-write, the sleep flow's compare-and-clear — and while the watch is unsynced, when the cache cannot tell an absent Agent from an unseen one.
It does not wait out the two minutes for a start that cannot succeed: an over-budget refusal ([budgets](budgets.md#failure-semantics-upstream)), or a machine's start the runner refused because the owner's VM storage is full, the image is unavailable, the runner cannot reach its node's image cache, or the guest did not boot, or one on a node the cluster has lost, which no wait brings back.
Such a wake fails with that cause once it saw the refusal appear during its own poll, or once the refusal outlasted a ten-second grace, because its first polls can read the previous attempt's refusal.
A start refusal read while the Agent still shows hibernated does not count, since the controller has not acted on the wake yet.
An unschedulable runner and a machine still pulling or booting keep the wait, because both can still come up; a node the cluster has lost is the opposite case, and no wait brings it back.
**A wake may also pay for the runner's pod.** An owner whose machines all slept past the install's idle scale-down window has no runner pod, so the wake scales one up first — rendered for the machines that should run and preferring the node the runner last ran on — and the wait covers that pod start before the machine's own boot ([vm-runner](vm-runner.md#runner-lifecycle), [vm-memory](vm-memory.md)).
The disks never moved, so the machine boots on the home it left.
So does a start waiting for the node to grant its runner the memory it needs ([vm-memory](vm-memory.md)): the Agent carries `AwaitingAllocation`, not `OverBudget`, and the next retry, seconds later, admits it or re-denies the wake.
A start held back by the machines a runner restart is still bringing back reads the same way under `AwaitingWarmUp`: it is a pool the machines hold at their warm-up floors for as long as the controller's window after the runner pod started says, so the wake takes it for a wait rather than for the owner's memory being full.
A start whose own reclaim has just put one of the owner's idle agents to sleep reads that way under `AwaitingMemory`, which keeps the wait rather than failing it on a pool whose room is already being freed, and so does one refused with nothing yet to reclaim, for the twenty seconds it is given before the refusal is published.
On giving up it reads the controller's readiness conditions one final time and classifies the failure into a typed wake-failure cause — hibernation never acted on, a machine start failure (with the runner's reason, a full home disk named), a machine still progressing, a gateway still coming up, a gateway failure it cannot outgrow, or a reconcile error — which callers receive and surface in their own idiom (channel reply copy, WS close reason, HTTP body, skills call error).
The classification distinguishes transient causes (progressing, worth waiting or retrying) from hard ones (needing intervention); the two gateway causes split along exactly that line.
A gateway wedged on a superseded configuration counts as hard even though the platform replaces such pods by itself ([security-and-credentials](security-and-credentials.md)): classification runs only once the budget is spent, so a repair that was going to land already had its chance.
The primitive also records wake begin/success/timeout with duration and the condition snapshot, so wake latency and failures are diagnosable from the log store.
Callers can additionally register for a cold-start signal, fired when a call enters (or joins) a wake wait, to tell their user a wake is underway.
A call that joins one already running hears it only once that call found the Agent not ready, never while it only refreshes a running Agent's activity: a page loading many assets at once would otherwise read a running Agent as starting.
The schedule-driven poke is the exception: it doesn't wait, so there is no bounded wait to fail.

The UI holds a start to the same budget: past it, it offers Restart and the controller's not-ready message, timed from when it first saw the Agent starting.
An Agent boots in seconds, so its chat stays usable during the start: the composer takes a prompt and holds it until the Agent is ready, and the sessions list shows a placeholder.
A chat whose channel is not live stays readable in the same way: its labels follow the connection state, it offers Retry in each blocked state that is not loading, keeps the draft, and disables Stop until the channel returns; a terminal session, on its own viewer connection, is left alone.

### Schedule fire

A Schedule fire is the one wake nobody is waiting on: the api-server commits the fire durably, pokes the Agent awake without waiting for readiness, and the Agent decides on arrival what the fire becomes — including declining it outright when the Schedule carries a Precheck.
Arming, firing, the Precheck and the Session each fire opens are owned by [schedules](schedules.md).

### Session inside the machine

A running machine serves Sessions: the harness processes it leases to them, prompts, their delivery and queue, steering, rewriting a conversation, and the machine's own supervision of the harness.
That lives on [sessions](sessions.md).

### Hibernate

Hibernation stops an idle Agent's machine and scales its gateway to zero, to reclaim the machine's CPU and memory; the next activity wakes it (see [Wake](#wake)).
When that was the owner's last running machine, the runner follows it to zero once the owner has been idle for the install's idle scale-down window, and only its pod goes: the claim, the credentials and the Service stay ([vm-runner](vm-runner.md#runner-lifecycle)).
A stopped machine keeps its disk, so a wake is a boot of the same guest.
A wake scales the gateway up before the machine, because the gateway pod is the slower of the two to start.
An Agent whose last start the runner refused for lack of room or for the owner's full storage, one waiting for the node to grant its runner that room, or one with no status yet, keeps the gateway after the runner's answer, so a parked Agent's retries do not start and stop a gateway pod.
When the status already holds the agent side ready and only the gateway was missing, the reconcile that sees the gateway pod ready publishes `Ready` right after it applies the gateway, before the runner call and the remaining applies.
Only the idle checker or [reclaim](vm-memory.md) hibernates it, not a lapsed timeout.
A start that never came up is slept the same way once its hold runs out, and the Agent keeps the `StartFailed` condition that ended it ([agent images](agent-images.md)), so a slept Agent whose machine never answered shows that failure rather than reading as idle.
An unreachable runner does not hold the gateway up, but the Agent is published hibernated only once its runner has confirmed the machine stopped.
With the [owner gateway](credential-gateway.md#owner-gateway) on, an Agent has no gateway pod of its own: whether it should be up is recorded on its gateway Service instead of a replica count, its listener stays configured while it sleeps, and hibernation stops only the machine, so a wake is ready when the guest answers.
That record follows the same rule as the replica count: the Agent's reconcile records only a wake, the idle checker, a reclaim, a park or a stop record it down, and the move onto the owner gateway records the Agent up when it should run, and otherwise carries over whether its own gateway was up.
Until then its readiness is down and it reads as starting, the Agent's next reconcile stops the machine once the runner answers, and the idle checker tries the hibernation again on each sweep.
A runner that took the stop answers before its guest has powered off, so while the machine is stopping its readiness is down too, but the Agent reads as pausing rather than starting, and its reconcile publishes hibernation once the runner reports the machine stopped.
Whether an Agent is "idle" is **derived from observed activity, never stored** — there is no desired-state flag — and the derivation is split across two independent checks.

**The decision.** The controller's idle checker scans Agents on a timer whose interval scales with the *shortest effective timeout it saw last sweep* — an Agent that chooses a window far below the cluster-wide default is swept inside its own window rather than at the default's pace, subject to a floor that keeps the sweep off the API server's back.
It runs even when the default is never-hibernate, for the Agents that opt in, and once at start-up, since a restart forgets the shortest window it saw.
It skips any Agent already at rest — observed down *and* hibernation published.
It also skips any machine a [runner roll](vm-runner-upgrades.md#rolls) is waiting on: the roll's `runner-awaiting` list names the machines that were ready before it, and a hibernated machine would never come back ready.
That check and the stop are taken together under the owner's lock, the one a roll start takes, so a roll that begins while the machine is being probed still sees it left up.
A sweepable Agent parked for room is never hibernated either: it is an [Invocation](invocations.md) target that has not started, so both the idle checker and its reconcile treat it as one that should run until a stop or its Invocation's deadline, and the Agent Sweep cannot delete it before then.
The wait is read from Ready and from the machine's own condition, since a boot the runner admitted and the node has not yet granted memory for keeps running and reads Ready as plain `PodsNotReady`; a target booted with its run not yet started is held by the [Invocation Pin](invocations.md#the-invocation-pin) instead.
For the rest it hibernates only when *both* checks below agree it is quiet:

1. **Activity signals** — the same `shouldRun` gate the reconciler uses to bring it up, so bringing it up and taking it down can never disagree.
   The Agent stays awake while `active-session` is set, or while `last-activity` falls within the idle timeout.
   The gate fails open — a missing or unparseable stamp keeps it running — so it never hibernates an Agent on absent data.
2. **agent-runtime's live `idle` flag** — before taking it down, the checker probes the machine.
   The runtime is authoritative about its own idleness and reports one boolean; the controller reads nothing more into it.
   A probe that does not answer is neither answer, and it never permits hibernation on its own: a working guest that misses three seconds is exactly the turn the sweep must not end.
   A silence is read against the readiness the runner's own prober publishes: a machine that reads ready is answering the runner, so what failed is the sweep's own path to it, and the Agent keeps its machine, while a machine that does not read ready is down, still coming up or failed to start, and hibernates on its silence as it always did.
   KNOWN CEILING: a machine that reads ready and that the controller's probe never reaches is not hibernated by this path, so it holds its CPU and memory until it stops reading ready, an operator stops it, or the path recovers.
   A guest that stops answering is not that case, since its runner restarts it within about a minute.
   The sweeps that spare such a machine are logged once the silence has lasted, and the way out of the ceiling is a durable running-turn signal in the store, which the sweep could read instead of asking the guest.

**What counts as activity.** Those two checks rest on four signals, each catching something the others miss.
The names below are the signals' own; the controller reads each from the Agent's signals row in the store (`session_pinned`, `last_activity_at` with its token, `invocation_pinned`), the store's change feed telling it they moved, and from the matching annotation on an install that has not switched.

- **agent-runtime (`idle` flag).** Busy while a prompt turn is in flight, while the harness works on in an [Autonomous Turn](sessions.md#session-inside-the-machine) after it answered one, while prompts queue behind it, while a session setting change (mode or model) waits to be sent or answered, while an agent-initiated request (e.g. a permission prompt) awaits the client, while kept background work runs — a reported Harness Task or a marked Detached Process ([agent-processes](agent-processes.md#keeping-work)), while a script sub-agent's script runs ([invocations](invocations.md#script-runs)), while an [Environment Link](environments.md#the-environment-link) is open, on either machine, or while a terminal (PTY) is live.
  A terminal is live while a viewer is attached, inside its detach grace, or while it printed within the idle window its reap uses ([sessions](sessions.md)).
  A detached, quiet terminal held open only for its background work counts only while that work is kept, as a chat session does: unkept work holds the terminal open and dies at hibernation.
  A chat is the exception to "open connection = busy": an attached chat with no turn running reads as `idle` here, since the flag tracks work, not watchers — such a chat stays awake via `active-session` below, not this probe.
  What the probe uniquely catches is in-flight work that no connection holds and `last-activity` no longer covers: a scheduled run outlasting the idle timeout, or a turn still running after its tab closed.
- **api-server (`active-session`).** A refcount of open chat, terminal, SSH and browser connections — set on the first, cleared on the last.
  So a chat merely open in the UI keeps the Agent awake, as an open terminal does.
  Since the probe is blind to SSH, an SSH session leans on this signal, which alone suffices while the connection is open.
  A half-dead chat, terminal, SSH or browser connection is reclaimed within a minute: the api-server pings each such client every 30 seconds and cuts one that left the previous ping unanswered.
  Pins orphaned by a dead replica are swept by a periodic reconcile over per-replica Redis presence keys (the keys expire by TTL when their replica stops refreshing them).
- **api-server (`last-activity`).** The one traffic-driven signal, and the clock the idle timeout measures against.
  Bumped, debounced, by any relay or proxied call as bytes flow, by an explicit wake, and by the scheduler on a fire.
  One path also *lowers* it: a fire whose Precheck declines puts the pre-fire value back ([schedules](schedules.md#precheck)), so a frequent check cannot hold an Agent awake on the strength of occurrences that did no work.
- **api-server (`invocations-active`).** The [Invocation Pin](invocations.md#the-invocation-pin): the Agent drives a running Invocation, or its own run as a target waits to start.

None of this depends on *who* opened the session: the UI, a connected channel, and the CLI all dial the same relays, so a session's signals follow its **kind** — chat, terminal, SSH, browser — not its caller.
A CLI terminal is covered by both checks like a UI terminal; a CLI SSH session is seen only by the signals, never the probe — like any other SSH.

**The blind spot — unkept work.** The signals above see sessions, connections, and [kept](agent-processes.md#keeping-work) background work: Harness Tasks a session reports, and Detached Processes the agent marked with `platform-keep` or the user chose to keep.
What none of them hold for is unkept work: a job detached with a plain `nohup`, anything a non-reporting harness leaves running.
It survives the user leaving, but for it `active-session` is clear, `last-activity` ages out, the runtime reports `idle`, both checks agree, and the controller hibernates the machine **mid-job, killing the work**.

**One idle timeout for every Agent.** A regular Agent sleeps on the install's idle timeout and has no window of its own: work that must outlive a session is [kept](agent-processes.md#keeping-work), and holds the Agent awake only while it runs.
The create and update a client sends, a Template and a starter kit all ignore an idle override.
An hourly api-server job clears the override of any regular Agent that still carries one, through the agents repository, so it works on either store and also clears an override an older client, an absorb or a rollback brought back.
Two kinds of Agent the platform makes still carry an override, set by their own create and keep calls: an [Environment](environments.md) (its idle timeout, `never` included) and an [Invocation](invocations.md) target, whose sleeping between runs its driver decides.
An override's unset inherits the install's default, a positive value is an idle window in minutes, and `0` disables hibernation.
The controller resolves the effective value (override else default) and feeds it to the same `shouldRun` gate used for waking and hibernating.
The override is a Go duration, and the api-server runs a port of Go's own parser rather than a lookalike: the whole grammar — a sign, a leading dot, an empty fraction, either microsecond spelling — the same float64 fraction step that makes `0.9999999999999999ns` one nanosecond, and the same int64 nanosecond overflow that rejects `2562048h`.
A nonpositive duration is never-hibernate for every reader, and a positive window under a minute shows as one minute where the platform counts minutes.
One golden document of real `time.ParseDuration` answers holds the controller and the api-server to the same acceptance and the same minutes.
A cold first boot can still outlast that timeout — an image no runner has cached, a fresh runner, a large nested guest — so for an Agent still up the idle checker also counts the clock from the moment it turned `Ready`, and holds a boot still in progress: a machine not ready for no reason of its own, with no start failure reported — a machine the kernel, its seccomp filter or its runner's own OOM kill took down is booting again, and that reason says why the machine went down rather than that it is up to nothing.
The hold ends at the start failure report, and a boot that has not finished a quarter of an hour past the timeout is hibernated anyway.
A running Agent with no session running but [kept background work](agent-processes.md#keeping-work) holding it awake shows *Background work* rather than *Idle*.

It's a blunt instrument: it keeps known off-session work alive without making it visible, and a long or disabled timeout holds CPU and memory until lowered by hand.

The machine stops; its disk, the Secret and the Services persist.
Workspace state survives — the git checkout, `node_modules`, `.venv`, mise cache, and `$HOME` are all on the machine's disk and rejoin on the next wake.
Only the temporary folders are emptied on every boot, and a root an image of another root generation boots over is discarded, so what must outlast both belongs under `$HOME` ([vm storage](vm-storage.md#the-disk)).

**Sleep.** A scale-down on request, built to free room in its owner's [memory pool](vm-memory.md) without waiting for the idle checker — including reclaiming an Agent pinned awake by an open session.
The UI shows no sleep state and offers no Sleep action: the api-server keeps the sleep call for other clients, and the UI simply uses an Agent, which wakes it.
The api-server stamps `agent-platform.ai/stop-requested`, clears the session and Invocation pins, and stales `last-activity`, so the Agent stays down once the stamp is gone; `shouldRun` treats the stamp as an overriding *negative* signal, and the reconciler stops the machine and its gateway immediately, bypassing the busy probe — sleep may interrupt work by design.
While the stamp stands, background activity (UI polling, relay reconnects, proxied calls) never clears it — `ensureReady` on such an Agent fails with a typed *stopped* error instead of bumping — so an open tab cannot resurrect the Agent before it lands.
An explicit wake and a schedule fire clear it at any time, back through the budget gate.
The api-server clears the stamp itself once the Agent settles Hibernated (a settle-watcher polls for up to a minute; on failure the stamp stays — fail-safe strict, one wake recovers).
The clear is a **compare-and-clear** of the exact stamp the sleep wrote: a second sleep issued during the settle window carries a newer stamp and is not erased by the first one's watcher.
Staling the clock in the *initial* patch (never at settle time) is what keeps the watcher from ever clobbering a concurrent wake.
A sleeping Agent is afterwards a plain hibernated Agent: its next deliberate use wakes it.
At boot the api-server clears the `agent-platform.ai/disabled` mark, and the standing stop request that went with it, wherever a store still carries one — a mark written by a feature the UI no longer offers — so a former *disabled* Agent is an ordinary idle Agent that wakes on its next use.
Before it clears an Agent, it pauses that Agent's enabled recurring schedules, so an Agent that was held while it was disabled does not start running them on its own.
The owner resumes them by hand, and a one-time task, which cannot be paused, is left to its delivery window.
A **never-hibernate** Agent (effective timeout `0`) runs regardless of activity; a direct sleep call still stamps it without the settle clear, the only stable sleep it can have.

**Early reclaim for a blocked start.** The one scale-down neither the user nor the idle timeout asks for: when the [budget gate](budgets.md#reclaiming-room-for-a-blocked-start) refuses a start, it may hibernate that same owner's *unattended idle* Agents ahead of their timeout to admit it, longest-idle first and only when the freed memory provably covers the shortfall.
The floor it reads is half a minute rather than the three the background passes keep — none at all for an Agent whose machine began holding memory inside that half minute, since a machine woken to answer one request and left idle is the room it holds — and an Agent whose machine is booting or is itself waiting for room is never its victim.
Eligibility is deliberately narrower than the idle checker's, since reclaim takes down a machine whose own timeout still permits it to run: session and Invocation pins, sweepable Invocation targets, and never-hibernate Agents are all excluded, and survivors are probed more strictly: only an Agent whose runtime answers `idle` is reclaimed, and an unreachable machine is spared.
A reclaimed Agent is marked as having **spent** the activity stamp it was reclaimed under, so `shouldRun` keeps it down until a *newer* bump arrives — otherwise its own next reconcile, still inside its timeout, would reclaim the room right back.
It is otherwise an ordinary hibernated Agent: the mark self-clears when a deliberate touch outdates it, and the next use wakes it back through the gate.

### Delete

The api-server deletes the Agent's definition — the row in the store, the custom resource on an install that has not switched — and the rows that belong to it go with it.
The controller's reconciler tears down the owned gateway StatefulSet, Services, NetworkPolicies and Secret, and asks the VM runner to delete the machine and its disk, from a retrying queue; the [orphan sweep](vm-runner.md#runner-lifecycle) collects what a down runner leaves.
On a switched install the anchor owns those children rather than the definition, so the delete protocol is the only thing that removes them: the per-Agent children are owned by an anchor ConfigMap (`<agent>-anchor`), and the protocol is what keeps the record — the machine, the PVCs and the release-namespace objects go first, the anchor last; an install still on the custom resources has no anchors, and the resource owns its children directly.
A failure anywhere in between leaves the anchor, so the delete queue retries it, and the anchor sweep — after its own grace — finds a deletion the controller never saw.
Sessions are agent-owned files on the machine's disk and disappear with it; an Invocation target's conversation is first copied, best effort and only if the root driver is up, to that root's volume.
Nothing else that outlives the Agent is owned by it.
The api-server owns none of this: it never touches the machine's disk, and only deletes the Secrets it wrote — the per-channel credential Secrets and, via a cleanup hook, the agent-scoped image-pull Secret (a label-scoped orphan sweep backstops a missed delete).

Agent-scoped Postgres rows go with it on any deletion path ([persistence](persistence.md#lifetime)).

## `dam-run` — local exec shim

The `dam-run` CLI is a compatibility shim: `dam-run <cmd>` runs the command as a local process in the Agent's machine, inheriting stdio, cwd and env — no remote hop, no `Run` resource, no relay.
