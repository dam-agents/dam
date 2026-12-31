# Starter Kits

Last verified: 2026-12-31

A **Starter Kit** is a proven way of working applied to a new Agent.
It brings the connections, channels and schedules a job needs, optionally its own agent image, and an onboarding step that asks only for what the user alone can supply.
A kit is a `kit.yaml` file in git, neither an Agent nor a Template.
An Agent is a snapshot of its kit at create, plus the Kit Updates its owner starts.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/starter-kits-apply.dark.svg">
  <img src="../diagrams/starter-kits-apply.light.svg" alt="Numbered steps: a refresh job reads the kit catalogs from git and stores them; the owner applies a kit, and the api-server checks connections, creates the Agent and queues its seed, install and first session">
</picture>

## How it works

### Catalogs

The install reads several named **Kit Catalogs** through one reader, and a kit is addressed as `<catalog>/<kit>`.
The **built-in catalog** ships inside the chart, so it is versioned with the release.
An external catalog is a git repository with an index of kits pinned to refs.
A refresh job reads every catalog on a schedule, resolves each kit to a commit, and stores that resolution in Postgres.
Only that job reaches the network; every other read queries the stored resolution.

A catalog that cannot be read keeps its last good resolution, so the kit list never empties during an outage.
A kit that is read and refused, such as one the schema rejects, leaves the list.
A URL that carries a version is refused: a repository is a URL plus an optional ref.

The built-in catalog holds the **workload kits**, whose images this repository builds.
A **definition kit** lives in a repository of its own, beside the code it installs, so the kit and its code change in one commit.
An operator can switch off a built-in kit or point its image elsewhere in the chart values (`starterKits.builtin.kits.<id>`).

The catalog entry names the **Kit Publisher**, the platform team or a user, and the publisher decides which tab lists the kit.
The kit's own file cannot claim it, so a user's kit never passes as the team's.
The install features a few kits above the tabs, named by address in `starterKits.featured`; an address that names no kit is skipped.

Kits are read from public GitHub anonymously, and from at most one GitHub Enterprise host with a credential the install holds.
Only a catalog the operator placed on that host, or the built-in one, may point at it.
So the author of a public catalog can never aim the install's credential at an internal repository.

### What a kit declares

The schema in the contract package is the one source of truth, and a kit that fails it is dropped, never applied half-read.
A kit may declare:

- **Connections**: the Connection Templates or Connection Families it accepts, each required or suggested ([connections](connections.md#templates)).
- **Providers** it works best on, as a preference only: any provider its harness runs on can create the Agent.
- **Harnesses** it runs on, a **default model**, and an **avatar**.
- **Its own image**, whose sessions then have no harness choice; without one, the kit runs on the default Template.
- **Egress**: a preset and host rules, written before the first session runs and the owner's to edit afterwards.
- Whether the Agent **requires naming** a Connection, which decides the browser panel ([connections](connections.md#addressing-a-connection)).
- A **seed**: the kit's definition repository, checked out into the work directory or the home directory.
- An **install command**, run once in the new agent's workspace, inside its own sandbox.
- **Startup Items**, programs the agent runs at every boot ([agent-processes](agent-processes.md#startup-items)).
- **Schedules**, with an optional precheck; a suggested one is created disabled.
- **Channels**, as suggestions only: a channel never blocks apply.
- **External Skills** from other repositories, installed as ordinary skills from their sources ([skills](skills.md#skills-from-a-starter-kit)).
- **Bundled Skills** inside the definition, listed for display only; the harness finds them in the checkout.
- A **knowledge-base** mark, when what the kit creates is a [knowledge base](knowledge-bases.md).
- An **onboarding** choice for the first session.

The seed, install command and external skills are one setup definition.
A kit that edits the agent's own settings files must take the same lock as the platform's writers ([runtime-delivery](runtime-delivery.md#the-agent-side)).

### Apply

Apply composes existing rails, and undoes its own steps on failure rather than running as one transaction:

1. Resolve the kit at its catalog's pin.
2. Check every required Connection against what the user granted, and refuse before anything exists.
3. Create the Agent through the plain create, with the grants, env, egress, seed and the kit's version stamped on it ([agent-lifecycle](agent-lifecycle.md#create)).
   Then write the kit's egress rules and queue its install command and Startup Items.
4. Create the schedules and bind the Slack channels; a failure here deletes the new Agent.
5. Wake the Agent.
6. Install the external skills; a failure here is reported, and the Agent stays.

The seed is a fixed part of the kit, because the definition is what the kit exists to provide.
A kit can also be applied to an existing Agent; a refusal there leaves the Agent as it was.

Owners pick kits on the Starter kits page or in the Browse Kits modal, and the kit modal shows everything a kit sets up before it is applied.
The CLI lists and applies the same kits ([cli](cli.md)).

### Onboarding

The first turn of a created agent is an **Initialization Session**, delivered as an event on the [runtime channel](runtime-delivery.md#events), not a chat message.
The runtime runs it exactly once, and no browser needs to be open.
The session is a regular chat session, so the user finds it and answers what it asks.

The kit's `onboarding` field decides what the session opens with:

- Absent: a briefing the platform composes, which says to follow `ONBOARDING.md` in the checkout.
- A prompt: the kit's own text as the instruction.
- A command: a harness command the platform spells for the agent's harness.
- `false`: no session; the agent starts idle.

The briefing is composed from the Agent's state when the turn is sent, not at create.
It names the definition and its commit, each connection with whether it is connected now, the schedules and the bound channel.

An Agent from a kit with a briefing is **not fully configured** until the agent says so.
While onboarding is pending, the agent sets a checklist of what it needs from the user, ticks steps, and marks onboarding complete, with `dam kit onboarding`.
Whoever holds `schedules:manage` on the Agent may report.
The platform verifies no step; only the completion stamp counts.
Until then the scheduler **holds every recurring schedule** of that Agent: each occurrence is skipped, and the cadence goes on.
An Agent with no briefing to read, from `false` or a command, is stamped onboarded at create.

### Linked Kit

A **Linked Kit** is one kit read straight from a link to its public GitHub repository.
The owner pastes the link, and the kit modal opens at a shareable URL.
Opened from that URL, it asks before reading the repository.
The same reader resolves the kit at the default branch's head, and nothing is stored.
The modal adds a notice that nobody on the platform reviewed the kit, with its repository, commit, install command and environment.
A Linked Kit can set up nothing the user could not set up by hand on a new Agent.
Apply reads the kit again at the commit the user saw and refuses when the repository now holds a different kit.

### Kit Update

An Agent created from a kit with a seed carries a **Seed Stamp**: the seed's repository, branch and commit.
Reading the owner's update statuses compares each stamped branch's head with the stamp, so no job and no agent wake is needed.
An update is offered when the head moved, except while onboarding is pending or for a head the owner skipped.

Starting an update queues a session on the initialization rail, with a briefing of the commit range and the kit's current entry.
The user picks which upstream changes to take and decides every conflict.
The agent makes the changes with its own tools; the platform applies nothing.
The user's own changes are never committed or pushed.
The update stays pending until the agent reports it done or withdrawn, with `dam kit report-update` or `dam kit cancel-update`.
The platform reminds the agent once if the update session's turn ends with the update still pending.

## Guarantees

- The platform never reads configuration back out of an Agent's workspace, so an agent can widen nothing the platform enforces.
- A missing required connection is refused before anything is created.
- Kits are defined in git; the platform stores only their resolution, which the refresh job can rebuild.
- An unreachable catalog keeps its last good kits.
- The install's enterprise credential reads only what an operator chose to list.
- A Linked Kit is applied from the commit the user reviewed.
- A kit is applied as the resolution its page showed, its seed's commit included.
  An apply that names that resolution is refused when the version or the seed commit moved since.
- An Agent whose onboarding is pending runs no recurring schedule.
- A Kit Update never commits or pushes the user's own changes.

## Related

- [agent-lifecycle](agent-lifecycle.md#create): the plain create that apply builds on.
- [connections](connections.md): Connection Templates and families.
- [skills](skills.md): how a kit's external skills are installed.
- [schedules](schedules.md): schedules, prechecks and the onboarding hold.
- [runtime-delivery](runtime-delivery.md): the events that seed, install and open the first session.
- [cli](cli.md): kits from the command line.
