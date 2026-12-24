# VM runner

Last verified: 2026-12-24

A **VM Runner** is the pod that runs one owner's agents, each as a microVM of its own.
There is one runner per owner: the controller creates it for the first Agent, [scales it to zero](vm-runner-scale-to-zero.md) while idle, and removes it with the last.
Inside it, smolvm boots the machines and `vm-runner` serves the machine API the controller drives.
A local cluster on a Mac runs one [host runner](vm-host-runner.md) outside the cluster instead.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../diagrams/machine-and-runner.dark.svg">
  <img src="../diagrams/machine-and-runner.light.svg" alt="One runner pod per owner holds a machine per agent; platform-init mounts the Machine Disk and starts agent-runtime, which runs the harness; the controller drives the runner's machine API, and the machine's only way out is its gateway">
</picture>

## How it works

### The runner and its claim

For each owner the controller builds a Deployment, a volume claim, a Service, a NetworkPolicy, a token and a serving certificate.
The claim holds every **Machine Disk** of that owner ([vm-storage](vm-storage.md)).
The chart's runner ServiceAccount owns the runner objects, so an uninstall collects them.
The claim is the one object left without an owner, so deleting that account cannot take every user's disks at once.
An uninstall keeps the claims, their namespace and the running gateways; the chart values describe the clean-up.
The serving certificate comes from a CA that signs runner certificates alone, and the controller trusts a runner through that CA only.

### The machine API

The controller calls the runner over TLS with the runner's token, one persistent machine per Agent:

- **ensure** sends the machine's whole desired shape and power state, in full on every reconcile;
- **status** says what the machine is doing and why it is not ready;
- **delete** removes the machine and its disk;
- **usage** and **pressure** report memory, CPU and storage ([vm-memory](vm-memory.md));
- **release** and **image-cache** serve the [upgrades](vm-runner-upgrades.md).

The runner keeps only the latest ensure per machine, and one worker converges it one action at a time.
A health prober asks each guest whether it answers; a guest that stays quiet is restarted.
The controller long-polls each running machine's status, so a change requeues its Agent at once.
The messages and states of this API are golden JSON documents in [`packages/vm-runner/contract/`](../../packages/vm-runner/contract/), which the tests on both sides round-trip.

### Inside a machine

The guest is the agent's own image, booted as a VM and run as root, since the VM is the isolation boundary.
A machine can host what a pod cannot, such as a container runtime or a whole cluster.

Each machine gets a read-only **share** with the MITM CA, the record of what the image runs, and **platform-init**.
platform-init is the guest's init: it sets up the network, mounts the Machine Disk and boots the image on an overlay over the image tree.
It then starts the image's entrypoint and supervises it, restarting it after a growing delay when it exits.
Because the platform does the mounting, any image keeps its agent's home ([vm-storage](vm-storage.md)).

A stop sends the workload SIGTERM, waits, then syncs and freezes the disk.
A guest that does not confirm is powered off anyway.

A change to the env, the MITM CA, the image or the egress allowlist restarts the same machine, keeping its disk and port.
A new image is fetched before the old machine is touched, so a failed pull leaves it running.
A new memory or disk size waits for the machine's next start.

### Images

A machine can reach only its gateway, so it cannot fetch its own image.
A per-node **image cache service** fetches and unpacks each image once; every machine of that image boots the same tree read-only ([vm-image-cache](vm-image-cache.md)).
An image that names nothing to run is refused, and so is one the cache cannot serve.

### Network

A machine reaches the network with no proxy settings.
Its egress allowlist is one address, its paired gateway's ClusterIP.
smolvm relays every guest DNS query to the gateway's resolver, which answers each public name with the gateway's own address.
Names no public resolver could answer are refused, so a cluster inside the machine keeps its own Services.
The gateway then routes the connection by SNI or Host and checks egress before it dials ([credential-gateway](credential-gateway.md)).
The private, carrier-grade-NAT and link-local ranges are marked local, so a client that honours the marking reaches them directly.

The runner publishes each guest's agent port on a port of its pod, and the agent's Service maps onto it.
A port it cannot bind is retried until it binds, while the machine runs.
Its NetworkPolicy admits callers only from the api-server, the controller and the metrics collector.

### The App Link

The runner joins machines over vsock, with nothing through the pod network.
It joins two only on a link ticket from the api-server ([sub-agents](sub-agents.md#entering-a-sub-agents-machine)).
It accepts a ticket once, signed with its ticket key, and only from the machine the ticket names.

### Admission and placement

A machine is admitted against its owner's memory pool ([vm-memory](vm-memory.md)) and against the owner's claim ([vm-storage](vm-storage.md#the-owners-claim)).
An evicted runner stops every agent of its owner.
So the runner pod runs under a PriorityClass above the gateway pods', set by `virtualization.runner.priority`, which never preempts anything to place a runner.

### Install preflight

The chart refuses values the controller cannot use.
The controller checks the cluster at startup and periodically: a node with the virtualization devices, the runner ServiceAccount, and usable values.
A **problem** is named on every Agent whose runner is not ready, and a **warning** is logged only.

### Runner lifecycle

An Agent's reconcile, its delete and the orphan sweep take the same per-owner lock, so they never interleave.
The sweep removes a machine only when a fresh read of the owner's Agents and the controller's cache both fail to name it, and only while the Agent Store answers.
It waits a grace period first, since a read of the fleet can come back empty for a while.
It removes the runner and its claim only when the owner has no Agent and the runner lists no machine.
An unreachable runner of an owner with no Agents is removed, but its claim is kept and marked for an operator.
The sweep also writes each runner's usage Secret, which the api-server reaches it with, so a runner that no reconcile builds again still gets its ticket key.

A runner told to stop first stops each running machine cleanly.
A replacement pod serves only once the old process has exited, and a start refuses a disk that a surviving VMM still holds.

When a runner's node is lost, its pod keeps the claim, and the replacement waits on the attach.
The controller does not break that deadlock, because a second VMM on the same disks is unrecoverable.
An operator fences the node, then taints it out of service, and the claim moves to a ready node ([node loss](../notes/vm-runner-node-loss.md)).

An Agent is published hibernated only once the runner reports its machine stopped, since a wake trusts the first health answer ([agent-lifecycle](agent-lifecycle.md)).
A machine the kernel killed for memory, or a seccomp filter killed, restarts with a reason that says so.

## Security

The boundary between agents is per owner, not per agent.
One owner's machines share their runner, its claim and its credentials, so an escaped guest reaches that owner's other machines and no other owner's.

- smolvm confines each VMM with Landlock to its own machine's files, checks its syscalls against an allowlist, and serves the agent root and image tree read-only.
  `virtualization.runner.seccomp` sets that filter to `enforce` (the default), `audit` or `off`.
- The runner pod runs in a user namespace: uid 0 in the pod is an unprivileged uid on the node.
- The runner adds one capability, DAC_OVERRIDE, so its VMMs can serve image files an image keeps from root.
  It drops every other capability, cannot gain one through exec, and runs under the runtime's default seccomp profile.
  AppArmor stays unconfined, because the runtime's default profile keeps every guest from booting.
- The runner reaches `/dev/kvm` only as a device-plugin resource, never as a privileged pod, and stays off the ambient mesh.
- smolvm enforces the egress allowlist in the very VMM an escaped guest would own.
  So the kernel gates are the runner's NetworkPolicy, which admits egress only to its owner's gateway pods, and each gateway's ingress policy.
  That policy admits only the gateway's own agent and its owner's runner.
  A gateway is therefore never a container of the runner pod.
- The runner resolves no name, so its policy opens no DNS port, which would be a channel out for an escaped guest.

## Guarantees

- In a cluster, each owner has at most one runner pod, and it runs that owner's machines alone.
- A runner pod adds no capability but DAC_OVERRIDE and never runs privileged.
- A runner pod dials nothing but its own owner's gateways.
- A machine's only network destination is its paired gateway.
- A stop or a delete always ends the machine.
- A stop keeps the Machine Disk: the home, and the root's changes while the image keeps its root generation.
  Memory and processes are lost, so a wake is a fresh boot.
- Two VMMs never boot from one disk.
- Only the orphan sweep deletes a claim, and only when its owner has no Agent and its runner no machine.
- A machine is never booted from the registry when the image cache cannot serve its image.
- A failed image pull leaves the running machine as it was.

## Related

- [vm-host-runner](vm-host-runner.md): the one runner on a Mac.
- [vm-runner-upgrades](vm-runner-upgrades.md): how a new runner reaches running machines.
- [vm-storage](vm-storage.md): the Machine Disk and the owner's claim.
- [vm-memory](vm-memory.md): the owner's memory pool and admission.
- [vm-image-cache](vm-image-cache.md): how images reach a machine.
- [agent-images](agent-images.md): what runs inside the machine.
