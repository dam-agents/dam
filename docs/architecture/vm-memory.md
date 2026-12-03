# VM memory

Last verified: 2026-12-02

An owner's machines share the memory of their [runner](vm-runner.md), counted by what they use rather than by their sizes.
That memory is the owner's **pool**, and their agents have no size of their own.
The pool is the install's runner memory limit, `virtualization.runner.resources.limits.memory`, unless the owner's [UserBudget](budgets.md) sets `memory`.
Its `cpu` caps the runner's CPU limit the same way.

## How it works

### The pool changes in place

The controller reads each owner's UserBudget before it creates a claim or starts a machine, and on each memory pass.
On the custom resources a pass asks the controller's watch first and reads only a changed budget.
It resizes the running runner pod's memory and CPU limits in place, so a changed pool restarts no machine.
A raised pool is the limit at once.
A lowered one is the target of admission and reclaim at once.
The limit itself comes down only as running machines stop, since a limit under them would have the kernel kill one.

A pool the controller has not read is unknown, and the install's default does not stand in for it.
Until it is read, the controller creates no claim and no runner for that owner, changes no size, and decides no reclaim.
A pool read once is kept when a later read fails.

### Every machine may grow to half the pool

A machine's size is half of what its runner hands out, whatever the Agent's definition declares.
One agent can then use most of the pool, while a runaway guest meets its own OOM killer before it takes the kernel over the runner's limit.
Every machine gets the install's `virtualization.runner.machineCPUs`, which are threads of the runner, so an idle machine costs nothing.
The controller keeps the pod's CPU limit at the running machines' vCPUs plus one machine's worth, never above the owner's CPU pool.
The [host runner](vm-host-runner.md) has no pool, so there each machine takes `virtualization.runner.machineMemoryMiB`.
A new size reaches a running machine at its next start.

A machine's size is the most its guest can see.
The host commits only the pages the guest touches, and the guest hands freed pages back, so an idle agent holds a few hundred MiB.

### A machine boots small and grows

A guest kernel sets up every page of its RAM before it runs anything, which is slow under nested virtualization.
So the runner boots each machine at a **warm-up floor**, `virtualization.runner.bootMiB`, and grows it to its size as soon as the start returns.
Readiness does not wait for the grow.
A machine that cannot grow is recorded, and boots whole from then on.
On a Linux runner, libkrun places guest RAM so a host with transparent huge pages set to `always` backs it with huge pages.
That makes nested boots several times faster.

### How a machine is counted

The runner reads the resident memory of each running machine's VMM at every health probe.
The owner sees the same figures on the home dashboard ([budgets](budgets.md)).
A running machine counts at that use plus a headroom, `virtualization.runner.headroomMiB`, and never more than its size.
A machine warming up counts at least at the warm-up floor for a fixed time after its boot, since the harness grows into its memory in the first minute.
A machine the runner refused counts as nothing, and a machine whose state cannot be read counts only when a VMM may still hold it.
Admission, the committed-memory metric and the pod's memory request all count the same way.

### Admission

A start is admitted while every machine's count, the start's own count and a reserve fit under the runner's limit.
Otherwise the runner refuses it with the shortfall named, and the Agent is parked as [budgets](budgets.md) describes.
An owner may therefore run more machines than their sizes add up to.

The runner also admits only the memory the node granted its pod.
The pod's limit is the whole pool, but the scheduler reserves only its request, which follows what the machines use.
So the controller passes the node's grant on every ensure, and the runner admits against the smaller of grant and limit.
A start that does not fit waits while the controller asks the node to resize the pod, and the Agent reads as waiting for the node.
While a start waits, the ask counts what the runner itself counts, if that is more.
When the node cannot grant the whole demand, the controller asks for one more machine's worth, so the waiting starts can go in waves.
A node that cannot report its grant holds the start until a named failure ends the wait.
A cluster without in-place resize sets no such ceiling.

A restart of a machine the runner already counts is not an admission.
It is checked against the pool limit alone, because its boot replaces memory it already holds.

### The scheduler reserves what the machines use

The controller keeps the runner pod's memory request, resized in place, at the machines' counts plus the reserve, in coarse steps.
The request rises a step as soon as the counts need it, and falls only once they are well below, so drift does not resize the pod on every pass.
With no machine to run, the request is the install's own.
A node that defers or refuses the resize leaves the pod as it is, and each of the owner's Agents carries a condition saying so.

### Room is freed from the owner's own idle agents

A refused start, or an owner whose counted memory nears the runner's limit, hibernates that owner's own idle agents.
They follow the rules [budgets](budgets.md) gives: unattended, hibernation enabled, idle past a floor, and saying it is idle when asked.
The longest-idle go first, and only when the agents chosen cover the whole shortfall.
A start that freed room this way reads as waiting for memory, not as refused, and that wait is bounded.
After the owner's runner restarts, a start refused for room is read as waiting out the warm-up wave instead, and no agent is hibernated for it.
No other owner's agent is ever touched.

The controller asks each owner's runner about its machines on a short interval, in one usage read.
That read is what pressure is judged from and what moves the pod's request between reconciles.

### Pressure

Every second the runner reads its working set off its cgroup, the figure the kernel kills by, against its limit.
Near the limit it reports pressure, and the controller runs a reclaim for that owner at once.
Under pressure the reclaim may free less than the whole need, since some memory beats none.
When no candidate says it is idle, it hibernates the candidates that did not answer, as a last resort.
An agent that answered busy is never hibernated.

### Guests give back cold memory

A guest keeps the files it read cached, and the host counts that cache as the machine's.
Every minute platform-init hands part of the guest's inactive memory to the kernel's proactive reclaim, and the freed pages return to the host.
Guests swap to compressed zram, so cold process memory is reclaimed too.
Each pass asks for more while what it took stays away, and backs off once the agent reads its pages back.
An idle agent's cache and heap go within a few minutes, while a busy agent keeps the memory it uses.

### What can still go wrong

A harness that grows faster than the runner can count or free memory can still take the runner over its limit.
The kernel then kills the process in the runner's cgroup that holds the most memory.
Each VMM raises its own OOM score to the maximum, so the kernel takes one machine rather than the runner that holds them all.
The runner cannot lower its own score, since its pod runs in a user namespace.
The killed machine restarts with a reason that says it ran out of memory, and the owner's other machines keep running.

A cgroup with `memory.oom.group` set kills every process in the pod for one process's memory.
The kubelet sets it on cgroup v2 unless its `singleProcessOOMKill` setting is true.
Until a node sets that, one machine's memory takes down every machine of its owner.
The runner reads the setting on every sample, says on its console when it changes, and raises a critical alert.

When the kernel kills the runner itself, every agent whose machine held memory on it is told, for a while after the kill.
The owner also gets one Slack direct message naming those agents ([budgets](budgets.md#resource-alerts)).

## Guarantees

- An owner's machines draw only on that owner's pool, and a reclaim hibernates only that owner's agents.
- A pool change restarts no machine.
- A pool the controller has not read changes no size and creates no runner.
- No machine grows past half of what its runner hands out.
- A runner admits no new start past the memory the node granted it.
- A machine the runner refused holds nothing in any count.
- An agent that answers busy is never hibernated for memory.
- A memory kill takes one machine, not its runner, while the node leaves `memory.oom.group` off.

## Related

- [budgets](budgets.md): the owner's pools, parking and reclaim rules.
- [vm-runner](vm-runner.md): the runner, its machine API and its kill reasons.
- [vm-storage](vm-storage.md): the owner's storage pool.
- [agent-lifecycle](agent-lifecycle.md): hibernation and wake.
- [observability](observability.md): the runner's memory metrics and alerts.
