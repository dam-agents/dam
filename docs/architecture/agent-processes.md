# Agent processes

Last verified: 2026-12-05

Besides the platform's own processes, a running agent holds the work its agent started.
That is commands a turn waits on, jobs its harness runs in the background, jobs it detached from the harness, and commands it starts at every boot.
agent-runtime is the only component that sees the machine's process table, so it owns all of this.
It lists the work for the user in the **process inventory**, and decides which of it keeps the agent awake.

## How it works

### Reported background work

Closing a Session tears down the harness's process for it, and a harness kills its background jobs as it goes.
ACP carries no signal for work between turns, so the platform asks instead of guessing.
A Session reports its complete set of running background jobs to agent-runtime, as a level rather than start and stop events.
While that set is not empty, the runtime keeps the Session open.
An empty report ends the hold.
Reporting is optional: a harness that never reports behaves as before.
Claude Code reports from a hook its launcher writes on every start.

Holding the Session and keeping the agent awake are two separate holds.
Every reported job holds its Session open, because closing the Session would kill it.
Only a [kept](#keeping-work) job also makes the runtime report itself busy, so the idle checker cannot hibernate the machine under it ([agent-lifecycle](agent-lifecycle.md#hibernate)).
An unkept job runs on with its Session open and dies at hibernation.

Only work a harness supervises reaches its report.
A job the agent detached from the harness is invisible to the harness.
Nothing times a hold out, so an agent with kept work does not sleep until that work ends; a Sleep stops it regardless.

### Restarts wait for kept work

A new connection or a configuration change reaches a harness only when it restarts, and the restart closes every Session and kills every job the harness runs.
So a restart waits for an idle runtime.
A message still in flight on a connection the restart closed is dropped, so it cannot keep the runtime busy.
A restart that may be forced after a grace period waits as long as any kept Harness Task runs.
It runs the moment the runtime is idle and the last kept task is gone.
The inventory shows a change waiting this way, with what a restart now would stop.
Right after a user saves a setting that waits, the UI asks whether to restart now or when the tasks finish.
A harness that stopped answering is restarted regardless, since a wedged harness serves no task.

### The process inventory

The runtime sorts what runs into four kinds, one row per process tree, with its command, start time, CPU and memory:

- A **Turn Process** is a descendant of a chat harness that a running turn started.
  It is listed only while that turn runs, so helpers the harness keeps, such as MCP servers, never show.
- A **Harness Task** is a reported background job.
  It is matched to its process by the output file the harness names, never by command, so Stop never hits another task's process.
- A **Detached Process** is one re-parented to the reaper of orphans.
  Work under an attached terminal or SSH shell is listed only once it detaches.
- A **Startup Item** is a command the machine starts at every boot ([below](#startup-items)).

A machine runs one chat harness per [Harness Lease](sessions.md), and the runtime reads each the same way.
The platform's own processes are never listed: agent-runtime, the harnesses it runs, terminals and SSH servers.

A row shows the tail of the regular file its process writes its output to, when there is one.
The runtime reads only a file its scan recorded, never a path a caller names.
The scan reads a process's environment for the platform's own marks and drops the rest unread, because agents hold credentials there.
A row also says when it is a container, or a container runtime such as Docker or k3s, read from its command line alone.

Work that a scan finds gone moves to a finished history, which records the work running at a reboot as ended by hibernation.
The inventory is served on agent-runtime's tRPC surface through the per-agent relay, so a sleeping agent shows nothing until it wakes.
Watchers get change notices and read the list again.
The runtime scans more often while someone watches, but also when nobody does, so finished work is recorded either way.
The field-level contract is in [`packages/agent-runtime-api/`](../../packages/agent-runtime-api/).

The chat shows the inventory as a Processes panel beside the conversation, behind the `processes` [internal feature](features.md).
Running rows are grouped by their effect: active turns, work keeping the agent awake, and work that stops at hibernation.
A count in the chat's header shows how much runs and how much of it keeps the agent awake.
So a user who wonders why an agent stays awake finds the answer one click away.
An agent whose status would otherwise say *Idle* says *Background work* while kept work runs.

### Keeping work

Only **kept** work and an open [Environment Link](environments.md) keep the agent awake.
Everything else survives the user leaving and dies at hibernation.
Each Harness Task or Detached Process resolves who decided, in this order:

1. **The user**, through the keep switch in the panel, in either direction.
   The choice lasts for that process and wins over everything else.
2. **The agent**, with a **Keep Mark** on a Detached Process.
   `platform-keep`, a command in every agent image, starts a job detached and marks it, or marks a process that already runs.
   The mark passes down the job's environment to every descendant.
   A mark on work that runs under the chat harness is refused, since such work never detaches.
3. **The default**: a Harness Task is kept, since backgrounding it was the agent's choice, and a Detached Process is not.

A Turn Process ends with its turn and takes no decision.
The agent marks only through the runtime, from inside the machine.
Once the user has decided about a process, a later mark on it is refused with a message that names the user's choice, so the agent can ask instead.
This is not a security boundary, since the agent could kill its own work anyway, but a rule an honest agent follows.
Kept Detached Processes never hold back a harness restart, since the restart leaves them alone.
Marks and choices are keyed so a reused process id never inherits one, and they go at a new boot.

### Startup Items

A **Startup Item** is a command a machine starts at every boot, so it comes back after a hibernation, a restart and a new image.
The UI calls them **Login items**.
Each is an openrc user service of the agent's account: a script under `~/.config/rc/init.d/`, started at boot when the `default` runlevel links it.
They live in the home, the one place every boot and every image keep.
The agent writes them as plain openrc scripts.
A [starter kit](starter-kits.md) may declare some, and the runtime writes them once at create, never replacing a script the agent already has.

openrc does the work.
Every machine boots openrc, and openrc starts the user services at boot and stops them on a stop, as a login would.
It supervises each service, restarts it when it exits, runs it in `~/work` and logs its output.
A service gets the agent's environment, connection placeholders included, so `gh` and git in it act as the agent's account.
When that environment changes, the runtime restarts every running service, so a connection added or removed reaches them at once.

The panel lists every Startup Item in a section of its own, running, exited or off, with its log.
The user restarts, stops, turns off or removes one there.
**A Startup Item never keeps the agent awake**: it starts again at every wake, and work that must hold the agent awake uses a Keep Mark.

### Stop

The user can stop any listed process.
The runtime signals its whole tree to terminate, and kills what is left after a short grace.
It matches each process by its start time, so a reused process id is never hit.
A stopped Turn Process ends, and its tool call fails in front of the agent.
A stopped Harness Task is dropped from its Session's report, so a stale report cannot bring it back.

## Guarantees

- Background work keeps an agent awake only while it is kept; unkept work dies at hibernation.
- A user's keep choice wins over the agent's Keep Mark and the default.
- A configuration change waits for kept Harness Tasks before it restarts the harness, unless the user applies it now or the harness stopped answering.
- The inventory reads only output files its scan recorded, and only the platform's own marks from a process's environment.
- A Startup Item never keeps the agent awake.
- Stop never signals a process that reused a stopped process's id.

## Related

- [agent-lifecycle](agent-lifecycle.md#hibernate): the signals behind hibernation.
- [sessions](sessions.md): Harness Leases and the Sessions a harness serves.
- [environments](environments.md): the Environment Link.
- [starter-kits](starter-kits.md): Startup Items a kit declares.
- [vm-runner](vm-runner.md): how a machine boots openrc.
