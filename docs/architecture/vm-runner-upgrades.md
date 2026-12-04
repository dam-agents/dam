# VM runner upgrades

Last verified: 2026-12-04

A change to the [runner](vm-runner.md) reaches owners whose machines are running in one of two ways.
A **roll** restarts the runner pod, which reboots every machine of that owner.
A **hand-off** swaps a new runner release into the running pod, and reboots no machine.
A release that declares its machines must reboot onto it rolls the pod instead.
Both spread across owners a few at a time, so one broken release cannot stop every agent at once.

## How it works

### Rolls

A runner pod's machines are its processes, so a pod restart reboots them all.
The controller records a hash of the pod it rendered on each runner and leaves a runner alone while the hash is unchanged.
The hash leaves out what the controller changes on a running pod in place: the memory and CPU limits and requests.
It also leaves out the PriorityClass and the topology spread, which a runner takes at its next wake from zero or roll.
None of those alone rolls a runner.
A published chart pins the runner image by digest, and a rebuild that changes nothing keeps the digest, so it rolls nothing.

A changed runner rolls only while fewer runners than the roll width are mid-roll.
The width is a count, `virtualization.runner.rollout.maxConcurrent`, or a share of the install's runners, `maxConcurrentPercent`.
A runner is mid-roll until its new pod is ready and every machine that was ready before is ready again.
A machine whose Agent no longer asks to run is not waited for, and `settleTimeout` bounds the wait for the rest.
The idle checker leaves the machines a roll waits on awake, so the roll sees each one come back on the new pod.
A new owner's runner is created at once, since there is nothing of theirs to protect.
A runner [scaled to zero](vm-runner-scale-to-zero.md) is not rolled either: its next start renders the pod fresh, on the configured release.
That start takes the configured release at once and outside the roll width, since it reboots no machine.

A roll ends the turn an agent is in, so a changed runner first waits for its owner's agents to be idle.
The controller asks each ready machine whether it is idle, and a machine that does not answer counts as idle.
A roll of a changed pod template waits the same way when the machines cannot all be read, and past `idleWait` it rolls with the machines it could not see.
A release-driven roll ignores an unreadable inventory and rolls.
Only a roll onto a release whose machines must reboot bypasses the busy-agent wait; a runtime release that rolls still waits for the busy machines it can see.
A runner with a busy agent holds no place, and other owners roll meanwhile.
`idleWait`, a day by default, bounds that wait, so an owner who is never idle still gets the release.

### A broken release halts the fleet

A new pod that is still not ready at the settle timeout is a broken release, not a slow machine.
That roll is marked stalled, keeps its place, and the release goes no further.
`stalledTimeout` bounds the hold, but only while another owner's runner is ready on the same pod template.
A peer needs a ready replica of its current revision, and the marker a wake writes is not part of what it must share.
Past it, the next owner rolls, so one owner's stall does not freeze every upgrade.
With no ready peer the fleet stays halted, because every runner the roll reached would fail the same way.

A few states no release can cause are skipped instead of halting.
They are a claim held by Multi-Attach, an old pod on a lost node, and an admission refusal while a ready peer runs the same template.
Each is reported as an error, and other owners keep rolling.

A metric gives the age of the roll held longest, and names no owner.
Rolls advance as agents reconcile and on a periodic sweep, so owners whose agents all sleep still roll.
A runner is asked about its machines only on its own owner's turn, so a runner that stops answering holds up only its own owner.

### Hand-offs

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/vm-runner-upgrades-hand-off.dark.svg">
  <img src="../diagrams/vm-runner-upgrades-hand-off.light.svg" alt="The controller names a release, the loader checks it, closes the old runner with its machines running, starts the new runner, which adopts them; a release that exits within a minute is replaced by the old one">
</picture>

Most runner changes touch the runner process, not the VMMs it started, so they need no pod restart.
A **runner release** is the runner, the two guest binaries it copies into every machine's share (platform-init and platform-runc), and the **loader** that supervises it.
Each release also carries the **runtime** it was built against: smolvm, the guest kernel, libkrun, the image tooling and the base image's libc.
A machine's init is therefore always the release that wrote its share.

The **stager** is a DaemonSet that copies the release the chart's runner image carries into a node directory, `virtualization.runner.releaseHostPath`.
It is the only writer there, and keeps the newest few releases in the install's own subdirectory.
Runner pods mount the directory read-only, so an escaped guest cannot replace a release another owner's runner takes next.
A chart upgrade replaces every stager pod at once.
The stager runs at the node-critical priority, as the image cache does.
On a node at its pod limit, its new pod then wins the slot the old one freed.
If another pod took the slot first, the stager preempts lower-priority pods there, which can be a runner pod.

The loader is the runner pod's entrypoint.
The controller names a release over the runner's machine API, and the runner passes the name to its loader (steps 1 and 2).
The loader copies the release into the pod and checks that it starts there (3).
It then asks the runner to close but leave every machine running (4 and 5).
It starts the new release, taking on that release's own loader first when it carries one (6).
The new runner reads each machine's record, finds its VMM alive and publishes its port again (7).
The machine API is down for seconds, and connections open through a published port drop.

A release that exits within a minute of taking over is held as **failed**, and the loader goes back to the release it replaced (9).
The loader also reaps every VMM whose runner exited, and records how it died for the runner that adopts it.

### A release is checked before it runs

The image carries a manifest of each file's digest, and a published chart pins that manifest's digest.
The loader checks the release it copied against both, and holds a mismatch as one the stager has not reached.
A chart rendered from git pins neither, and runs a release unchecked.

### Machines keep the runtime they booted

A handed-off machine keeps running on the runtime it booted, and moves to the new one at its next boot.
A runtime error, or a quiet guest, on such a machine reboots it onto the runner's own runtime.
A fix a running guest needs, such as a new guest kernel or platform-init, would wait for that.
So a release declares a **reboot key**, written by the image build from [`packages/vm-runner/reboot-id`](../../packages/vm-runner/reboot-id).
A runner refuses a release whose key differs from the one it runs, and holds it as `reboot`.
The owner's runner pod then rolls onto that release, rebooting its machines.
That roll does not wait for idle agents, and the controller reports the busy agents it rolled past.
A release whose runner does not load in the pod, such as one on a newer libc, rolls the pod too.

### What the controller does

The controller names the configured runner image to each runner, as many at a time as the roll width.
A hand-off ends no turn, so it does not wait for idle agents, but it takes a place in the same roll as a pod roll.
The controller records the release it named on the runner's Deployment, so a restarted controller resumes from there.
A runner is mid-hand-off until it reports the release running and every machine that was ready before is ready again.
A release held as failed, a refused ensure, or no settling within the settle timeout marks the hand-off stalled.
A stalled hand-off keeps its place until the configured image changes, or an operator removes the stall mark.
Time spent waiting for the stager to reach the node does not count.
A hand-off that waits for its node's stager past the settle timeout is logged and counted, and keeps its place in the roll.
What the loader is given, what the controller names, and what the runner reports are held in [`packages/vm-runner/contract/`](../../packages/vm-runner/contract/).

## Guarantees

- No more runners than the roll width roll or hand off at once.
- A change the controller applies to a running pod in place never rolls it.
- A hand-off reboots no machine; only a roll does.
- A broken release halts where it failed and goes no further.
- A release held as failed is never rolled onto.
- Every pod roll but a reboot-key roll waits for the owner's agents to be idle, for at most `idleWait`.
- The stager is the only writer of the release directory, and runner pods only read it.
- A staged release runs only where its bytes are the ones the controller named; an install that pins no digest runs it unchecked.
- A machine boots the platform-init of the release that wrote its share.

## Related

- [vm-runner](vm-runner.md): the runner pod and its machine API.
- [vm-image-cache](vm-image-cache.md): the node cache a runner must reach.
- [agent-lifecycle](agent-lifecycle.md): the idle checker that rolls wait on.
- [observability](observability.md): the roll metrics and Events.
