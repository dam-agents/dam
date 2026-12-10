# Invocations

Last verified: 2026-12-09

An **Invocation** is a run-once request from one Agent to another.
A **Driver** asks a **target** to do one piece of work and return one result that matches a JSON Schema the Driver supplied.
For a script, the result is its exit code and output.
The common target is a freshly spawned *temporary agent* that exists for that one task and is reaped soon after its Invocation ends.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/invocations-spawn.dark.svg">
  <img src="../diagrams/invocations-spawn.light.svg" alt="A Driver spawns a target with a task, a schema and a setup; the api-server checks the provider and admission, creates the target and queues its seed, install and task; the target runs one Session and reports its result, which the api-server validates before it reaps the target and answers the Driver's wait">
</picture>

## How it works

A Driver reaches Invocations two ways:

- A **script**, a loop an agent wrote to fan work out and gather results, uses the [Driver SDK](#driver-sdk) over the agent's own HTTP surface.
- An agent handing off one piece of work mid-task uses the [sub-agent tools](#sub-agent-tools) on its platform MCP server, without writing code.

Either way the caller is the authenticated agent on the path, and no request body names the Driver.

### Spawning

A target is set up like an Agent created from a [starter kit](starter-kits.md).
The spawn carries an **Agent Setup**, the part of a kit that decides what an Agent is and has: a repository to seed, an install command, env, disk and skills.
The spawn's prompt is the target's first and only turn.
Its seed and its install are queued ahead of the task, so the Session opens on a ready workspace (step 3).

A spawn names a harness from the install's catalog, or brings an image of its own.
It may name the model, as `<provider>/<model id>`, and the harness's settings, so a Driver can put one task to two models.
The calling Session's sub-agent settings outrank the spawn's own choice.
An unset choice then comes from the Session's own model on the same harness, else from the harness defaults.
A spawn on a routed provider that ends with no model is refused at once.

**Provider Inheritance.** A target runs on one of its Driver's model providers, and a spawn never names one.
The target gets the Driver's Connection for the provider its model names, else the first its harness can run on.
A harness none of the Driver's providers can run is refused before anything is created (step 2).

**Connections and network.** A spawn says which of the Driver's connections its target holds: all of them kept in step (`parent`), a copied list, or none of them, the default.
By default a target has no egress identity of its own and runs under its Driver's network rules.
A spawn may give it egress of its own, open or scoped.
**A child never reaches more than its Driver unless the owner agreed**: an allow rule that goes past the Driver's own rules waits for the owner's approval.
The owner can agree once, with a switch on the Driver's network access page, and only the switch of the chain's root Agent counts.
No Driver enters its target's machine: a link between machines opens only for a stored parent, which a target does not have ([sub-agents](sub-agents.md#entering-a-sub-agents-machine)).

**Admission.** A target shares its owner's [memory pool](vm-memory.md), so a start that does not fit waits for room.
That wait does not count against its deadline.
A spawn whose root Driver is at a [spend limit](spend-limits.md) is refused.

### Outcomes

The target calls the `report_result` tool, and the api-server validates the value against the stored schema, for shape only, never truth (steps 5 and 6).
The target is reaped once its last model calls have ended, within a bounded time.

Each task in a target is a **run** with its own time limit and result.
A spawn with neither prompt nor script makes a **clean slate**: a target set up and idle, which its Driver gives runs.
A spawn with `keep` leaves a **kept sub-agent** asleep with its disk after the result, until its keep expiry.
A kept target takes several runs at once and continues its conversation in each.
Clean slates, kept targets and a child's own egress come with the Environments [feature](features.md).

A failed Invocation carries the platform's reason, because the target is gone by the time the Driver looks:

- **Setup failed**: a seed, install, skill or model setting did not land.
  There is no retry: the Driver can spawn again.
- **Run failed**: the target can no longer report a result, such as when its turn ended without one or its harness exited, and it fails at once.
- **Deadline**: the Driver's liveness deadline passed, counted from the target's start.
- **Restart**: the target's machine restarted, so its one-shot turn cannot resume.
- **Driver Cascade**: deleting a Driver fails its running Invocations and reaps every target below it.
- **Stopped**: the owner or the Driver stopped it, with a reason the user reads.

Every way a target goes passes through **one reap path**, and a sweep finishes any reap that did not land.

### Asking the owner

A sub-agent's run can end on a question, through the `ask_owner` tool, with options and what it goes on with when nobody answers.
The run then waits in a state of its own: it no longer keeps its Driver awake, its time limit stops, and the target sleeps with its disk.
No reap takes a target that waits on a question.
**Only the owner answers**, in the Driver's chat or from a Slack card; the Driver has no tool to answer.
With no answer by the deadline, the sub-agent's own default answers, so no sub-agent waits forever.
The answer starts the next run in the same Session.

### Script runs

A spawn can carry a shell command where a prompt would go, with the same setup.
The target runs the command once in the workspace, and no model call runs, so a script needs no provider.
The target keeps stdout and stderr whole and uploads them to the object store through links only the api-server mints.
Exit zero is done, and anything else fails the Invocation with the exit code.
The Driver reads each stream once, and an unread stream is deleted after a while.
Without an object store, a script spawn is refused.

### The delegation record

The Invocation record outlives its target.
It keeps what the target was given and what it returned for as long as the **root Driver** exists: the first Agent up the chain that is not a target.
The target's conversation is copied to the root Driver's volume as read-only history, best effort, and the copy **never wakes the root**.
From a finished target, the user can continue in a new chat that starts from its prompt and result ([sessions](sessions.md)).

### The Invocation Pin

A Driver often waits on its sub-agents from a detached script that no activity signal sees.
So while an Agent drives at least one running Invocation, it carries the **Invocation Pin**, which the idle checker and early reclaim both honour ([agent-lifecycle](agent-lifecycle.md#hibernate)).
A target whose run waits to start carries the same pin, so it is not put to sleep before it starts.
Only a spawn or a run sets the pin, and a periodic reconcile only releases it.
**A Sleep wins**: it clears the pin, and the Agent stays down while its sub-agents finish.

## Sub-agent tools

The platform MCP server offers every agent the everyday case:

- **spawn_subagent** takes what the SDK's spawn takes and returns the id at once.
- **await_subagents** waits on ids, as a long poll that returns when one ends or after a few minutes.
- **fetch_subagent_output** saves a script's stream to a file in the agent's machine.
- **list_harnesses** and **list_connections** say what a spawn could use.

An outcome nobody waited for is delivered to the Driver as a turn, in the Session that spawned it, and wakes a sleeping Driver.
**A stop wins over the wake**: a Driver its user stopped is not woken for an outcome.
Script spawns are never delivered as turns, since the SDK polls.

Most harnesses have their own in-machine subagents, which start in seconds and cost nothing extra.
So the tool steers the model there, and a call must name its `needs`, such as another harness.
The server refuses a need the request does not bear out.

## Driver SDK

Every agent image carries the Driver SDK in JS and Python, with one surface and no dependencies.
Reads retry transient errors, but a spawn is sent once, because a duplicate would be a second target.
The HTTP routes are the contract and the clients stay thin: [`packages/driver-sdk/`](../../packages/driver-sdk/), [`packages/driver-sdk-py/`](../../packages/driver-sdk-py/).

## Guarantees

- The Driver is always the authenticated caller, never a name in a request.
- A target runs on one of its Driver's providers, and a spawn never names one.
- A child never reaches more than its Driver unless the owner agreed.
- A result is checked for shape against its schema, never for truth.
- Every way a target goes passes through one reap path.
- Only the owner answers a sub-agent's question.
- Capturing a target's conversation never wakes the root Driver.
- A Sleep wins over the Invocation Pin, and a stop wins over an outcome's wake.

## Related

- [starter-kits](starter-kits.md): the Agent Setup a spawn shares with kits.
- [agent-lifecycle](agent-lifecycle.md#hibernate): the pin among the signals that keep an Agent awake.
- [security-and-credentials](security-and-credentials.md): a child's own egress.
- [environments](environments.md): the feature behind kept targets.
- [runtime-delivery](runtime-delivery.md): the trigger, script and outcome events.
- [spend-limits](spend-limits.md): spend attributed to the root Driver.
