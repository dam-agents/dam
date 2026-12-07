# Per-user resource budgets

Last verified: 2026-12-05

A **Budget** is a per-user pool of memory, CPU and storage that the user's agents share: the limits of their [VM runner](vm-runner.md).
The cluster has a fixed compute pool, and without a pool per user the first users to start agents could starve everyone else.
A Budget constrains starting a machine, never running one.
It bounds compute and storage only; model spend has its own Spend Ceiling ([spend-limits](spend-limits.md)).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/budgets-blocked-start.dark.svg">
  <img src="../diagrams/budgets-blocked-start.light.svg" alt="A wake reaches the controller, the owner's runner refuses the start for memory, and the controller either hibernates the owner's idle agents and starts again, or parks the Agent as OverBudget and retries">
</picture>

## How it works

### What is counted

An Agent has no size of its own.
Its machine draws on its owner's runner and may grow to half its memory ([vm-memory](vm-memory.md)).
So the Budget bounds the pool, not a sum of sizes.

- **Memory** is the runner's memory limit.
  Machines count by what they use, so an owner may run more machines than their sizes add up to.
  The runner refuses a start that does not fit.
- **CPU** is the runner's CPU limit, which follows the running machines up to the owner's CPU pool.
  A start is never refused for CPU, since short CPU only slows agents down.
- **Storage** is the owner's claim, which every Machine Disk grows into ([vm-storage](vm-storage.md)).
  A create is refused once the claim is nearly full.

Each agent's gateway pod is outside the runner and not counted.
It is a uniform per-agent overhead that operators price into the install.

### The pool

The install's defaults live under `virtualization.runner` in the chart.
A **UserBudget** overrides them for one user: one row per owner, with an optional `cpu`, `memory` and `storage`.
Each field falls back to the default on its own, and a budget with no field set does not exist.
The schema validates the quantities, so a malformed pool is refused rather than read as zero.

Budgets are operator-managed, with no self-service path.
A platform operator sets them in the Operator tab of Settings or with `dam budget`, and needs no cluster access.
The api-server writes the row and records who changed it and when.
The controller reads it from the Agent Store ([persistence](persistence.md)), so it enforces the one record the api-server owns.

### Enforcement at start

Enforcement lives in the controller and the owner's runner, at the start of a machine.
Every wake path ends in the controller's one admission: the UI, terminal relays, channels, the scheduler and a bare activity stamp.
No api-server path can bypass it.
Kubernetes offers no per-user primitive for this, since all agents share one namespace.

The controller reconciles all of one owner's agents on the same worker, one at a time.
So two starts of the same owner never race for the same room.
Different owners reconcile in parallel, and a change a person waits for goes ahead of background re-checks, even across a controller restart.

When the runner refuses a start for the owner's memory, the controller first tries to make room ([below](#reclaiming-room)).
If it cannot, the Agent is **parked**: its gateway scales to zero and it reads `OverBudget`.
The condition carries the controller's own sentence: how much of the owner's memory is in use and how much more the start needs.

A parked Agent starts by itself once room frees, whatever woke it.
A retry tick re-checks parked agents, so a controller restart or a runner roll that brings many agents back needs nobody to press Start again.
An over-budget Invocation queues until room frees ([invocations](invocations.md)).
If a parked Agent's activity window lapses, it becomes an ordinary sleeping Agent.

Some waits read as a start in progress rather than a refusal.
The node may not have granted the runner the room yet, a restarted runner may be warming its machines up, or a reclaim may be freeing memory.
The Agent then names what it waits for, and a wake waits rather than fails.

A machine already running is never re-checked.
A pool that falls is met by admission and reclaim, never by eviction.
Creates are refused only for storage; a create the memory pool cannot start lands parked.
A cache or port refusal parks and hibernates nothing; the runner's sentence is published.

### Reclaiming room

Before it publishes a refusal, the controller hibernates the owner's own **unattended idle** agents early, longest idle first, then asks the runner again.
The room a start needs is usually held by agents the owner has finished with, waiting out their idle timeout.
Every start path gets this, schedules and channel wakes included, where nobody is present to free room by hand.
The same rules bound the passes that free memory on their own, when an owner's memory runs high or the runner signals pressure ([vm-memory](vm-memory.md)).

Four rules bound a reclaim:

- **Unattended only.** An Agent with a session pin, an active Invocation, or a driver waiting on its result is never a candidate.
  Neither is an Agent set never to hibernate.
  Candidates are probed like any hibernation, and only one that reports itself idle is taken.
- **An idle floor.** Nothing is reclaimed that was used moments ago, with a shorter floor when a blocked start asks.
- **Enough, or nothing.** The candidates must cover the shortfall before any is touched, so no agent sleeps for a start that fails anyway.
  A runner's own memory pressure is the exception: it hibernates what it can, since an out-of-memory kill would be worse.
- **A reclaimed agent stays down.** It is marked as having spent its last activity, and only newer activity wakes it, through admission like any start.
  That is what stops two agents from evicting each other in turn.

Each victim is read again just before it sleeps.
One that gained a pin, fresh activity or a stop request meanwhile is left running.

A reclaim is neither asked nor announced.
It only hibernates an agent sooner than its own timer would, which the agent's settings already allow.
The agent shows as idle and wakes on its next use.
Its risk is hibernation's existing blind spot, work the agent never reported, arriving earlier.
The escape is the same: disable hibernation on agents whose real work runs outside a session.

### What callers see

The api-server turns `OverBudget` into a typed wake failure that fails fast, so the UI, relays and the scheduler all show the same sentence.
A wake counts a refusal as its own only when it saw the refusal appear, or the refusal outlasts a short grace.
So an earlier attempt's refusal never fails a new one.
A channel reply goes to whoever wrote in, who need not be the owner.
It says only that the owner's agents are using all their room, never the owner's figures.
A scheduled fire on a parked agent records a failed fire, and its event is delivered again once room frees.

### The resource card

The home dashboard shows memory, CPU and storage as bars, with each agent's share as a segment, largest first.
Each pool has a warning and a critical level, defined once so the dashboard, the create refusal and the alerts agree.
For CPU, the level is congestion: the share of recent time its agents waited for a CPU.
At warning, the card says what to do: delete agents no longer in use, or have them clean their disks.
At critical it says what the platform does: idle agents sleep for memory, and new agents are refused for storage.
The card links to the operator's budget-request page when the install names one.
A start the controller parks raises a dialog that names the cause and points to the agent list.

Users free room by deleting an agent or letting it hibernate ([agent-lifecycle](agent-lifecycle.md)).
Only deleting an agent, or having it delete files, frees storage, since a stopped machine keeps its disk.

### Resource alerts

An owner hears about a severe problem in a Slack direct message, even with the web app closed ([channels](channels.md)).
The platform sends one when shared storage is so full that no agent can be created, and again when writes fail.
It also sends one when the runner was killed for running out of memory.
Each message names the figures or the agents affected, and what to do.

The api-server evaluates alerts unattended, on one replica at a time.
Messages are limited, so an owner near a threshold is not messaged at every reading.
A message goes out only after a write of the alert's next state wins, so two evaluations never send it twice.
A user who never linked Slack gets no message.

## Guarantees

- A Budget limits starting a machine; a running machine is never stopped because a pool fell.
- Every start goes through the controller's admission; no api-server path bypasses it.
- A reclaim only ever hibernates the same owner's agents, so no owner's demand touches another owner's agents.
- A reclaim takes only unattended idle agents, and only when they free enough room.
- A reclaimed agent wakes only on newer activity.
- One UserBudget per user: a second row for the same owner is refused.
- A channel reply never shows the owner's figures to someone else.

## Related

- [vm-memory](vm-memory.md): how a runner admits machines and what pressure does.
- [vm-storage](vm-storage.md): the owner's claim and its levels.
- [vm-runner](vm-runner.md): the runner a Budget sizes.
- [agent-lifecycle](agent-lifecycle.md): hibernation, waking and deleting.
- [spend-limits](spend-limits.md): the separate ceiling on model spend.
- [persistence](persistence.md): where the UserBudget row lives.
