# Case studies

Last verified: 2026-12-11

A **Case Study** is a sanitized, plain-English, one-page account an agent writes about itself.
It says what use case the agent serves, how it uses the platform, and where the platform got in the way.
The agent-case-study skill writes it from the agent's real history, inside the agent's own machine.
The platform stores one **Edition** per agent per week, which the owner reads and releases, and which the platform team reads only once released.

## How it works

The subsystem has three parts:

- **The skill**, shipped in every agent image, mines the agent's history, sanitizes it and writes the account.
- **The case-studies module** of the `api-server` stores the editions and serves their reads.
- **Consent, scheduling and processing** live elsewhere; this subsystem only guarantees that a pending edition stays with its owner until the owner releases it.

### The skill

The skill ships in the image's staged skills ([skills](skills.md)) and is used in place rather than copied onto the agent's disk.
It sits off every skill path, so no harness discovers it on its own, it costs no context on other turns, and it cannot trigger itself.
It runs only when something names its path: the weekly schedule task, or a command shim.
The schedule task is a thin pointer, so the behavior lives in the skill that the running image ships.

The skill reads the platform's session index for which sessions ran and what started them.
It finds each harness's own transcripts by probing the machine's files, because nothing in the machine names the harness.

### Editions

An Edition is identified by its agent and its week, the Monday (UTC) of the week it was submitted, from the server clock.
Submitting again in the same week replaces that week's edition and resets it to **Pending**.
An edition moves through these states:

- **Pending**: what a submission writes, visible to the owner only.
- **Released**: the owner's **Release**, an explicit consent event, and the only state the platform team reads.
- **Hidden** and **Deleted**: reserved for opting out and withdrawing; a deleted edition is a tombstone until it is purged.
  An edition whose stored state is unknown is treated as hidden, which keeps it off every inspector read without destroying it.

The skill also publishes the owner's own copy to the [artifact library](artifact-library.md).
That copy is not a second record: the edition is replaced on resubmission, while the artifact keeps a version history for the owner.

While an edition is pending, the owner's copy is the draft.
An edit the owner makes there is what the owner reads and what a release publishes.
Releasing freezes the text, and later edits to the artifact never change what the platform team read.
An artifact that cannot stand in for the draft, such as one that is gone or too large, falls back to the submitted text.

Attribution is stamped by the server.
The agent submits with `dam case-study submit` and reads its baseline with `dam case-study baseline`.
Each names the Agent, the one it runs in by default.
Submitting takes `artifacts:manage` on that Agent, so a parent, which holds no such permission on its sub-agent, submits nothing for it.
A [Restricted Agent](restricted-agents.md#what-only-a-person-publishes) submits nothing.
The harness image comes from the Agent's definition at submission.
The caller declares only the content, its window and an artifact.
Editions carry no owner of their own; the owner comes from the Agent Mirror ([usage-tracking](usage-tracking.md)).

### Who reads an edition

- **The owner** lists, reads and releases their agents' editions, including those of agents since deleted.
- **The platform team** reads released editions through endpoints gated by the inspector role, the same role that gates usage analytics.
- **The submitting agent** reads its own latest earlier edition, as the owner approved it, to say what changed since.
  It treats that edition as a baseline for the difference, never as a source.
- **Agents whose owner is an inspector** list and read released editions with `dam case-study released`.
  This is the read path for a future processing system, because an agent reaches no database and holds no platform token.

The inspector check for that command reads a role flag that the platform records when the owner authenticates.
That record is kept even when activity tracking is off, so the gate works on every install.
A grant or a revocation takes effect at the owner's next authenticated request, and the command follows at its next call.

Every submission, release and inspector read is security-logged.

### Retention

A daily job purges editions whose week ended longer ago than `apiServer.caseStudies.retentionDays`.
Withdrawn editions go sooner, after `apiServer.caseStudies.tombstoneGraceDays`.
Editions age by the week they cover, so a resubmission does not reset the clock and a release does not extend it.
Editions outlive their agent on purpose: withdrawal is an owner's act, not a side effect of deleting an agent.

## Guarantees

- A pending edition never leaves the owner's boundary; every inspector read goes through one service that serves only released editions.
- Release is the consent event, and new content always returns to Pending.
- Nothing an agent does can make content visible to the platform team.
- The agent id, the week and the harness image are stamped by the server, never declared by the agent.
- Released text is frozen, so an edit after release never changes what an inspector read.
- The skill is invoked, never discovered: it is off every skill path.
- An edition carries no cost figure, so nothing consent-gated depends on spend ([metrics](metrics.md)).

## Related

- [skills](skills.md): the staged skills the image ships.
- [artifact-library](artifact-library.md): the owner's copy and its version history.
- [usage-tracking](usage-tracking.md): the inspector role, the actor roles and the Agent Mirror.
- [schedules](schedules.md): the weekly schedule that runs the skill.
