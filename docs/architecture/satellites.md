# Satellites

Last verified: 2026-12-02

A **Satellite** is an MCP server on a machine outside the cluster, reached through a queue the machine polls.
It lets an Agent call tools on a host it has no other way to reach, such as a machine whose firewall admits nothing inbound.
A worker beside the tools claims work over ordinary outbound HTTPS, calls the tools and reports back.
The Agent sees each granted Satellite's tools on the platform MCP server it already has.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/satellites-job.dark.svg">
  <img src="../diagrams/satellites-job.light.svg" alt="The worker long-polls the api-server; an Agent's tool call becomes a Job in Postgres; the worker claims it, calls the tool, renews its lease and reports; the api-server wakes the Agent with the outcome">
</picture>

## How it works

### Three kinds of worker

The user starts a worker with the [CLI](cli.md), in one of three forms:

- `dam satellite mcp` serves any MCP server, which the worker starts or reaches on the machine.
  Its tools are offered as they come.
- `dam satellite shell` serves a **Command Surface**: a few permitted command shapes, one usage line each.
  It becomes a one-tool MCP server whose single `run` tool takes the command to run.
- `dam satellite files` serves one directory, mounted in each granted Agent's machine under `/mnt/sat/<name>`.
  It offers no tools ([Files as a mount](#files-as-a-mount)).

Making the Command Surface a small MCP server, rather than a separate concept, keeps the platform out of the business of understanding commands.
It forwards a tool call and stores an outcome, and only the machine reads the arguments.

The Command Surface is text the user passes when starting the worker, not a file, so nothing can drift between what the user wrote and what the machine enforces.

### Why a queue

The machine polls, and nothing is pushed to it.
A queue gives three properties:

- **No replica pinning.** Any api-server replica can serve the worker or the Agent.
- **Outcomes outlive both ends.** A Job survives the worker dying, the Satellite going offline and the Agent hibernating.
- **It crosses corporate proxies.** Proxies in front of such zones often forbid WebSocket upgrades, and plain HTTPS gets through.

MCP is the contract between the platform and a Satellite, but not the transport: the worker's small protocol of claim, heartbeat and report carries MCP calls and results.

### Concepts

- **Satellite**: a named tool surface or file tree, scoped to its owner.
  Two people who want the same machine run one worker each, so every call stays attributable to a real person.
- **Snapshot**: the server's copy of the Satellite's tool list, replaced on each connect.
  It is a claim by the Satellite, not a platform guarantee.
- **Job**: one tool call, shown as `gpu-box#7`.
- **Satellite Grant**: an Agent's permission to reach a Satellite, which decides whether its tools are registered or its tree mounted.

### Command Patterns

A pattern is a usage line, and its grammar is the security boundary.
The **first token must be a literal**: a pattern that lets the caller choose the program is a shell, not an allowlist.

Two rules constrain what a match may carry:

- A matched argument may not begin with `-` where the caller chose its first character, unless it follows a literal `--`.
- No matched argument may carry a `..` segment.
  A regular expression may widen what an argument says, never where it points.

### Admission

A Job is accepted only when a worker will pick it up within a poll interval.
There is **no backlog**: a call that would exceed the Satellite's concurrency limit is refused with a reason, not queued.
The count and the insert share one transaction, so two calls arriving together cannot both slip under the limit.

Admission checks only what the platform knows from the Snapshot: the Satellite is online and not draining, offers the tool, and has room.
It does not read the arguments.
A call the machine will refuse is admitted and refused there, one round trip later.

### Jobs

A Job runs under a lease the worker renews, and ends done, interrupted or cancelled.
A worker that dies cannot report, so a Job whose lease lapses is marked interrupted: its outcome is unknown.
Cancellation is cooperative: the platform asks on the poll and records what comes back.
**Jobs are never retried**, because nothing can judge a tool call safe to repeat.

A quick call returns its outcome at once; a slower one returns the Job reference, and the Agent is woken with the outcome later.
An outcome the Agent has not been told about is never dropped by age.
An Agent its user stopped is not woken for an outcome: the turn waits for the next deliberate wake.

### Staying connected

A worker is meant to run for weeks unwatched, and retries forever, with growing, jittered waits, so machines returning after an outage do not arrive together.

A reconnect is a registration of the same name, not a second Satellite.
It replaces the Snapshot and keeps the Satellite's Grants and Jobs, so an Agent sees the same tools before and after a drop.
Each registration has an identity, and a worker names it on every call.
So a worker whose Satellite was removed or registered again is refused, and cannot undo the owner's removal or settle another machine's Jobs.

The machine's own MCP server is restarted only when it exited, so a reconnect never kills work in progress.
An outcome that could not be reported is sent again once the platform answers, which covers any drop shorter than the Job's lease.

### Files as a mount

A file tree has no tools and no Jobs.
Its Agent sees one directory per granted Satellite under `/mnt/sat`, served by a mount inside the Agent's own machine.
Each call the mount cannot answer from its cache becomes a **File Operation** on a channel of its own beside Jobs.
Operations are taken by the worker's ordinary claim, in turn across Agents, so one Agent's walk cannot starve another's read.

**Grants are checked on every operation**, because the mount itself enforces nothing.
A revoked grant, an offline Satellite, or a change to a read-only tree is refused before the machine is asked.
The worker is read-only unless the user started it writable.
A writable tree has no trash and no undo.

Every operation is confined to the root on the machine as well: no path, link or swapped file leads outside it.

The record for a file tree is a **summary**: one line per Agent, Satellite and minute, with counts of operations, files and bytes, and never a path.
So nothing on the platform says which file an Agent read, wrote or deleted.

## Security

**The machine decides what may run on it, and nothing else does.**
The api-server never reads an argument, because a Satellite may be any MCP server and only that server knows what its arguments mean.
A shell worker matches every call against its Command Surface before it runs anything, and never runs it through a shell.
A command or MCP server inherits the worker's own environment.

Anything an Agent can call is callable by a prompt-injected Agent.
Connecting an arbitrary MCP server widens that surface to whatever the server exposes, which is why grants stay deliberate.
The platform stores every call, its verdict and its outcome on the Job row, so the record does not depend on the machine reporting honestly.

A worker signs in with an API key carrying the **serve scope**, which covers only what serving needs.
It confers no rights over Agents or credentials, and it is not bound to one Agent: a Satellite serves every Agent granted to it.
So a serve key is trusted by every Agent granted any Satellite of that owner, which is the reason to mint one per machine.

Revoking a grant, deleting a Satellite and deleting an Agent share one rule: **revocation stops dispatch and reads, never execution.**
Queued Jobs are cancelled, and running ones run on, on a machine the platform cannot reach.
Stopping a running command is the job of whoever is at the machine.

## Surfaces

Satellites are a pre-release surface, and the CLI marks the `dam satellite` group experimental.
The UI shows Satellites only once one has connected: running a worker is the opt-in.
After that, the Connections page lists each Satellite with whether it is online, and an Agent's Connections catalog lists it under MCP servers, where a grant is given.

The worker's log is its interface: the parsed Command Patterns, where to add the machine to an Agent, and one line per call and outcome.

Each Satellite's tools are registered under its name, such as `gpu_box__run`, so a tool needs no Satellite argument the model could get wrong.
A running harness lists tools once, when it starts, so a new grant of a tool surface shows only after a restart.
A file tree's mount follows grants while the Agent runs, with nothing restarted.

## Guarantees

- The platform never connects to a Satellite's machine: the worker reaches out.
- A Job is admitted only when there is room, and is never retried.
- A revoked grant stops dispatch at once, and never kills running work.
- A stale worker of a removed or replaced registration is refused before it runs anything.
- No record on the platform names a file path a Satellite's mount touched.

## Related

- [cli](cli.md): the client that runs the worker.
- [connections](connections.md): where a Satellite is granted to an Agent.
- [mcp-connections](connections.md#mcp-servers): MCP servers an Agent reaches over the network instead.
- [security-and-credentials](security-and-credentials.md): API keys and scopes.
