# Persistence

Last verified: 2026-12-02

DAM keeps its state in three durable places: Postgres, an object store, and each Agent's Machine Disk.
The platform owns Postgres and the object store, and the agent holds no credential for either.
The agent's only durable surface is its Machine Disk.
A Redis beside them holds coordination state that the platform can afford to lose.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/persistence-substrates.dark.svg">
  <img src="../diagrams/persistence-substrates.light.svg" alt="The api-server owns Postgres and holds the object store's credential, the controller writes only observations to Postgres and renders into the Kubernetes API, and the agent writes only its Machine Disk">
</picture>

## How it works

### Postgres

Postgres holds the platform's own state: anything that must answer when no agent is running.
The api-server owns the schema and is the sole writer of everything outside the controller's observations.
Migrations run when the api-server starts, one replica at a time.

The bundled instance gives each service its own login, none of them a superuser.
The api-server's login cannot reach Keycloak's database.
The controller's login owns nothing and is granted only the columns it renders and the observations it writes.
A separate superuser exists for database administration, and every statement it issues is logged.
A group role with no login lets an operator give a read-only login access to the usage views ([usage-tracking](usage-tracking.md)).

What Postgres holds, by the page that owns it:

- channel bindings, Slack installs and identity links: [channels](channels.md), [slack](slack.md#the-dm-bridge);
- the auth allow-list, API keys and the login page's testimonials: [security-and-credentials](security-and-credentials.md);
- the skills catalog and install records: [skills](skills.md);
- the activity log and the pseudonymized agent mirror: [usage-tracking](usage-tracking.md);
- the UI telemetry log: [usage-tracking](usage-tracking.md#ui-telemetry);
- the session directory, a copy of each Session's kind kept so spend stays attributable: [metrics](metrics.md);
- schedules and their firing record: [schedules](schedules.md);
- the starter kit catalog, a rebuildable cache, and each agent's onboarding checklist: [starter-kits](starter-kits.md);
- public agent profiles: [public-agent-page](public-agent-page.md);
- the attention record and session pins: [home-feed](home-feed.md);
- knowledge-base shares: [knowledge-bases](knowledge-bases.md);
- delegation records, child inheritance and child egress grants: [invocations](invocations.md);
- the spend ledger, limits, Spend Ceilings and model prices: [spend-limits](spend-limits.md).

A Slack bot token is not stored in Postgres.
It lives in a platform-owned Kubernetes Secret that only the api-server reads.

### The Agent Store

The **Agent Store** is the `control` schema: the platform's record of the fleet, which the controller reconciles from.

- A **definition** row per Agent holds what the controller renders: image, harness, limits, idle timeout and hosts.
- A **signals** row holds what changes without a new definition: last activity, the pins that keep a machine awake, a stop request, a restart.
- **Observation** tables hold what the controller sees: conditions, machine restarts and out-of-memory kills.
- A **UserBudget** row per owner overrides the install's default pool ([budgets](budgets.md)).

The split between writers is per table and column.
The api-server writes definitions, signals and budgets.
The controller writes its observation tables and a few bookkeeping columns, such as the reclaim mark, and nothing else.
A change feed tells both components of every write that matters, and they keep their view of the fleet from it.
A component that has not heard from the feed lately makes no hibernation, reclaim or collection decision.

An install that has not yet moved its fleet to Postgres still runs from the `Agent` and `UserBudget` custom resources.
The move, and its rollback window, are an operator procedure.
After the move the custom resources are frozen, and nothing writes them.

### The Kubernetes API

Platform state belongs in Postgres.
The Kubernetes API holds only what is rendered from it, and what the cluster itself owns.
Rendered objects are an Agent's gateway, its Services, certificate, ServiceAccount and policies, and one anchor ConfigMap per Agent.
The anchor owns the Agent's other objects, so deleting it cascades.
It is removed last, so a failed deletion leaves a record for the next attempt.
Events, Leases and the infrastructure an operator installs are the cluster's own.

A custom resource definition is one kind for every install in the cluster.
Nothing in it separates one install's records from another's, so platform state does not live there.
For the same reason, schedules live in Postgres and templates are read-only ConfigMaps the api-server loads at boot.

### The object store

The object store holds bulk binary data whose size, not queryability, is the point.
It holds artifact-library content ([artifact-library](artifact-library.md)), published knowledge-base snapshots ([knowledge-bases](knowledge-bases.md)) and a script sub-agent's output ([invocations](invocations.md)).
Postgres holds the reference to each blob, and the store holds no queryable state.

The store is any S3-compatible endpoint.
The chart bundles a single-node SeaweedFS so a dev cluster needs no external account, and a production install points at its own store.
The api-server holds the only credentials.
After an ownership check, it signs a short-lived link for one object and one operation.
An agent uses that link through its gateway, and a browser downloads with it directly.
The link is the authorization, so the gateway forwards a store request without asking a person.

The api-server creates its bucket in the background, so it starts while the store is down.
Until the store answers, only the features that store files fail, and they recover with no restart.

### Redis

The api-server does not start without Redis: a bundled single replica, or an external one.
Redis holds coordination and short-lived state: job queues, presence, sign-in hand-offs, pending connection secret requests, and the sign-ins and render grants of [restricted artifacts](artifact-library.md).
It also caches the spend day totals.
Losing it signs restricted viewers out and interrupts pending sign-ins.
No durable record is lost, and the periodic jobs register themselves again.

### The Machine Disk

Each Agent's machine keeps its workspace and home on one Machine Disk on its owner's runner; [vm-storage](vm-storage.md) owns it.
The agent reads and writes it freely.
The workspace holds checkouts, tool caches and what the agent produced.
The home holds the agent's memory, skills, and the harness's session store, which a re-attach reads after a restart ([sessions](sessions.md)).

agent-runtime keeps its own state files in the home too.
The **session metadata** is the platform's source of truth for each Session's mode, type and schedule ([sessions](sessions.md)).
Separate documents keep prompts that never reached the harness ([agent-lifecycle](agent-lifecycle.md)), the turns a restart interrupted, and the last result of a headless run ([cli](cli.md)).
The `replay/` directory keeps one **Replay Log** per Session, which cold opens and older pages read ([session-loading](session-loading.md)).
A Replay Log has no byte cap and goes with its Session.
Each is its own document, so a corrupt write of one cannot take another with it.

The first boot seeds the home from what the image ships there, once.
Later images never overwrite a file the user edited.
Skills shipped in the image are the exception, kept up to date skill by skill ([agent-skills](agent-skills.md)).
The root outside the home is replaced when an image of another root generation arrives ([vm-storage](vm-storage.md)).

## Lifetime

- **Restarts, hibernation and wakes** of a machine, the api-server or the controller lose nothing on any of the three.
- **Deleting an Agent** deletes its Agent Store rows, which cascade from its definition row, and the controller removes its Machine Disk.
- The api-server also runs one cleanup per kind of agent-scoped record: it deletes rows, cancels queued fires, revokes shares and fails running Invocations.
- A periodic sweep finds records whose Agent no longer exists and runs the same cleanups, so a half-done deletion ends in the same state.
- **Kept after a delete, on purpose:** library artifacts, the activity log, the soft-deleted usage row, the session directory and the spend ledger.
- The Agent's knowledge-base snapshots and its script sub-agents' output are purged from the object store.
- An Agent on a private image has its own image-pull Secret, which the api-server writes at create and removes on delete ([security-and-credentials](security-and-credentials.md)).
- **Sessions** are files on the Machine Disk, so they go with it.

## Security

The Machine Disk is shared by every session, schedule and channel prompt of one Agent.
What one turn writes is plain context for the next: model output, tool output, fetched files, and documents people attach in a bound channel.
That last writer need not be the owner, since a binding admits whoever the messenger admits.
Treat workspace contents as adversarial input: a scheduled job can plant a file that prompt-injects a later session.

The platform does not sandbox writes within the workspace.
The defence is the network: the machine reaches only its gateway, and the gateway decides credentialed egress ([security-and-credentials](security-and-credentials.md)).

## Guarantees

- The agent never reads or writes Postgres or its own record.
- The controller's database login reaches only the columns it renders and the tables it writes, never another schema or another install's database.
- The api-server holds the only standing credentials to the object store; an agent reaches an object only through a link the platform signed.
- An install with no object store cannot store artifact content: those features fail closed.
- Redis holds nothing durable; Postgres is the source of truth.
- The usage mirror stores owner identities pseudonymized; the public profile and attention record store the real identity, because they must name a person back.
- No release, chart or operator command deletes a shared custom resource definition, since another install may still read it.
- A Machine Disk survives hibernation and goes only when its Agent is deleted.

## Related

- [platform-topology](platform-topology.md): the components that read and write these stores.
- [vm-storage](vm-storage.md): the Machine Disk, the owner's claim and what survives a stop.
- [budgets](budgets.md): the UserBudget row and what it bounds.
- [security-and-credentials](security-and-credentials.md): the credential classes and the threat model.
- [observability](observability.md): the optional agent-telemetry store, outside this split.
