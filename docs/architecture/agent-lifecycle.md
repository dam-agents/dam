# Agent lifecycle

Last verified: 2026-12-02

An **Agent** is the durable, owned, runnable resource.
The api-server owns its definition and the controller writes what it observes, both in the Agent Store ([persistence](persistence.md)).
While the Agent is awake, its machine runs on its owner's [VM runner](vm-runner.md); when it hibernates, the machine stops.
This page follows an Agent from create through wake and hibernation to delete.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/agent-create-and-run.dark.svg">
  <img src="../diagrams/agent-create-and-run.light.svg" alt="Numbered steps: a person creates an agent at the api-server, which writes it to the Agent Store; the controller sees the change and asks the owner's runner for a machine; the machine says hello through its gateway and then receives its state and the chat">
</picture>

## Who drives an Agent

- **People manage it** from the UI, the [CLI](cli.md) and the API with an API key.
  Creating, configuring, disabling and deleting all go through the api-server, the only writer of an Agent's definition.
- **People talk to it** in Sessions, from the UI or from a connected channel such as Slack or Telegram.
  A channel reaches only the api-server's ACP relay, as the messenger user who wrote, and never the management endpoints ([channels](channels.md)).
- **The api-server's scheduler** fires Schedules and wakes the Agent, so a fire lands even on a sleeping Agent ([schedules](schedules.md)).
- **The controller's idle checker** hibernates Agents that go quiet.

## Create

A plain create picks an image, by default the default Template, which carries every harness.
A [starter kit](starter-kits.md) apply is the entry for anything preconfigured.
It is the plain create with the kit's grants, followed by the kit's Schedules and channel binding, and a failure deletes the Agent again.

A plain create boots on the harness of the owner's default for new agents, else on the install's default harness.
It grants one provider Connection of the caller's that this harness runs on, not every fitting one, and says which one it chose.
A create may instead name the provider, the harness and the model, checked against the granted Connections before anything is written.
Only a Template create gets a default provider: a bare image and a [sub-agent](invocations.md) hold only what they name.
Connecting a provider grants it to each of the owner's Agents that holds none, when it is the first of the owner's providers that Agent's harness runs on.

The definition carries the image, the harness, limits, the disk, secret references and grants, but no desired state.
The controller creates the Agent's gateway, its Services and the network policies around them.
The owner's runner runs the machine, with one disk for its home and root ([vm-storage](vm-storage.md)).
A private-registry credential on a create becomes a pull Secret that only the runner uses; it never enters the machine.

A machine starts with platform wiring alone in its environment.
The Agent's configuration arrives over the runtime channel as Contributions instead, applied at the next idle turn with no restart ([runtime-delivery](runtime-delivery.md)).
That covers connection placeholders, the env a user types, Template env, files and a repository to seed.
Template env is copied at create only, so editing a Template never changes a running Agent.

### Template upgrade

An install upgrade changes an existing Agent in its image only.
The api-server moves an Agent to its Template's current image by itself, never during work, and back when it cannot run there ([agent-images](agent-images.md)).
A user may apply the upgrade sooner.
The upgrade keeps the Agent's harness and re-seeds no configuration.

## Wake

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/agent-lifecycle-wake-and-sleep.dark.svg">
  <img src="../diagrams/agent-lifecycle-wake-and-sleep.light.svg" alt="A prompt bumps the Agent's activity, the controller starts the gateway and the machine and publishes Ready, and the api-server relays the prompt; later the controller finds the signals quiet, asks agent-runtime whether it is idle, and only then stops the machine">
</picture>

Every caller that sends work to an Agent goes through one reachability step in the api-server.
The controller's `Ready` condition is the one answer to "can I call this Agent?".
That step bumps the Agent's activity in the Agent Store (steps 1 and 2).
The controller sees the change and starts any Agent with recent activity, its gateway first because the gateway is slower to start (steps 3 to 6).
The gateway keeps starting while the machine waits for the node's memory.
Gateway pods prefer the node with the fewest gateways, so a node that cannot start pods holds up fewer wakes.
Waits on one Agent share one wake, and every successful call bumps the activity again, so any caller keeps the Agent warm.
When the owner's runner was [scaled to zero](vm-runner-scale-to-zero.md), the wake starts its pod first, which adds a few seconds.

The wait is bounded, and fails at once on a start that cannot succeed, such as an owner over budget.
A wake that fails returns a typed cause, transient or hard, and each caller shows it in its own words.

A Schedule fire is the one wake nobody waits on.
The api-server commits the fire to the runtime channel's outbox, bumps the activity, and the fire is delivered once the Agent is `Ready`.
Contributions are delivered the same way, by one background worker that sends only to a `Ready` Agent.
Readiness never waits on Contributions: configuration applies in the background.

The web UI shows no sleeping state: a sleeping Agent reads as *Idle*, and its chat wakes it when shown.
One sleep gets one wake, so a failing wake is no loop.

## Hibernate

Hibernation stops an idle Agent's machine and scales its gateway to zero, to free its CPU and memory.
The disk stays, so a wake is a fresh boot of the same guest with its home directory intact.

Only the idle checker, [reclaim](vm-memory.md) or a sleep request hibernates an Agent.
The idle checker hibernates an Agent only when two independent checks agree it is quiet:

1. **The activity signals** in the Agent Store, read by the same rule that starts the Agent, so starting and stopping never disagree.
   A missing or unreadable signal keeps the Agent running.
2. **agent-runtime's idle flag.** The checker asks the machine, and the runtime answers for its own work with one yes or no.
   A probe that gets no answer never permits hibernation on its own while the runner reports the machine running.

The checker also leaves alone a machine a [runner roll](vm-runner-upgrades.md) waits on, and an [Invocation](invocations.md) target still parked for room.
Until the checker decides, a machine past its idle timeout keeps running and keeps publishing its own readiness.

### What counts as activity

Four signals keep an Agent awake, each catching what the others miss:

- **agent-runtime's idle flag** reads busy while a turn, an [Autonomous Turn](sessions.md) or queued prompts run, and while a request waits for the user.
  Kept background work, a script sub-agent, an open [Environment Link](environments.md) and a live terminal count too.
  It tracks work, not watchers.
- **Active session** counts open chat, terminal, SSH and browser connections at the api-server, so a chat merely open keeps the Agent awake.
- **Last activity** is bumped by relay traffic, an explicit wake and a Schedule fire, and the idle timeout measures from it.
  A fire whose Precheck declines puts the previous value back, so a frequent check cannot hold an Agent awake.
- **The Invocation Pin** holds an Agent that drives a running Invocation, or whose own run as a target waits to start.

Work that nothing reports is the blind spot.
A job detached with a plain `nohup` survives the user leaving, but no signal sees it, and hibernation kills it mid-job.
Work that must outlive a Session is [kept](agent-processes.md#keeping-work), and holds the Agent awake while it runs.
A running Agent held awake only by kept work shows *Background work* instead of *Idle*.

### The idle timeout

Every regular Agent sleeps on the install's idle timeout and has no window of its own.
Only an [Environment](environments.md) and an Invocation target carry an override, and `0` disables hibernation.
The clock starts when the Agent turned `Ready`, so a slow first boot is not cut short.

### Sleep and reclaim

A **Sleep** stops an Agent on request, even under an open Session, and interrupts work by design.
Until it settles, background traffic such as an open tab cannot wake the Agent; an explicit wake or a Schedule fire can.
The UI offers no Sleep action.

When the budget gate refuses a start, it may hibernate idle, unattended Agents of the same owner early to admit it ([budgets](budgets.md)).
It takes the longest idle first, only when the freed memory covers the shortfall, and only an Agent whose runtime answers idle.
A reclaimed Agent stays down until a newer activity arrives.

## Disable

A **disabled** Agent is stopped, and nothing starts it until it is enabled: no chat, terminal, SSH, Slack or Telegram message, Environment visit, connection event, Schedule fire or Invocation outcome.
A person who holds the Agent's `lifecycle` permission disables and enables it from the Agent actions menu of a sidebar row or a Home card, from the chat's agent menu, or with `dam agent disable` and `dam agent enable` ([CLI](cli.md)).
The platform enforces it, not the Agent: an Agent cannot undo its own disable.

Disabling stamps the `agent-platform.ai/disabled` mark (the store's `disabled_at`) together with a stop request, clears the session and Invocation pins, and stales the activity, so the controller stops the machine exactly as for a Sleep; the controller never reads the mark itself.
No settle-watcher runs, so the stop request stands for as long as the Agent is disabled.
Every path that would clear the stop request — an explicit wake, a Schedule poke, a workspace retry — writes nothing while the mark is set, and the write's own predicate is the mark, so a disable landing in between is never undone.
An explicit wake answers with a typed *disabled* error, and `ensureReady` fails with the *stopped* error, which says the Agent is disabled, so a channel tells its sender that the owner can enable it again.
A recurring Schedule fire is skipped and the next one armed, and a one-time task due meanwhile is recorded missed; a run asked for by hand is refused ([schedules](schedules.md)).
Spend and outage alerts leave a disabled Agent out.

Nothing about the Agent changes: its definition, Schedules, channels, Sessions and disk stay as they are.
Enabling clears both marks and leaves the activity stale, so the Agent stays stopped until its next use starts it.

The web UI leaves a disabled Agent out of the sidebar and lists it on Home under *Disabled*.
Its chat still opens, with its avatar grey, a notice that it is disabled and an *Enable* button for a person who may enable it, and a composer that takes no prompt.
The chat offers nothing that needs the stopped machine — no file tree, browser, processes, Git Changes or ways to open a session elsewhere — while its artifacts and settings, which the platform holds, stay.
A past Session does not open either, since its transcript is read from the machine; its chat says so and points to *Enable*, rather than waiting on a load that never comes.
The *Disable* and *Enable* action is also on the *Manage* list of the Agent's settings.

## Delete

The api-server deletes the Agent's definition and its rows.
The controller removes the owned parts and asks the runner to delete the machine and its disk, retrying until it can.
Sessions are files on that disk and go with it.
The api-server never touches the machine's disk.

## Guarantees

- The api-server is the only writer of an Agent's definition; the controller writes only what it observes.
- Whether an Agent runs is derived from its activity and never stored.
- A disabled Agent is never started, whatever asks; only an enable lifts it.
- `Ready` is the one answer to whether an Agent can be called.
- The idle checker hibernates only when the activity signals and agent-runtime both say idle; missing data keeps an Agent running.
- An Agent is published hibernated only after its runner confirmed the machine stopped.
- A channel reaches an Agent only through the ACP relay, never the management endpoints.
- An image pull credential never enters the machine.
- Unkept background work dies at hibernation.

## Related

- [sessions](sessions.md): what a running machine does with Sessions and prompts.
- [agent-processes](agent-processes.md): kept background work and Startup Items.
- [runtime-delivery](runtime-delivery.md): how configuration reaches a running Agent.
- [schedules](schedules.md): Schedule fires and Prechecks.
- [vm-runner](vm-runner.md), [vm-storage](vm-storage.md), [vm-memory](vm-memory.md): the machine, its disk and its memory.
- [budgets](budgets.md): the gate on a start, and early reclaim.
