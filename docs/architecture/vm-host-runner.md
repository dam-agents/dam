# VM host runner

Last verified: 2026-12-09

On a Mac, an install runs its agents on **one runner outside the cluster**, on the Mac's own hypervisor.
The per-owner [runner pods](vm-runner.md) would need a hypervisor nested inside the cluster's VM, which boots guests several times slower and runs only on recent Apple chips.
The host runner is the same `vm-runner` and machine API, built for the Mac.
It is a local-development shape only.

## How it works

### Turning it on

An install turns it on by naming the address pods reach the Mac at, `virtualization.runner.hostAddress`.
`cluster:install` does this on a Mac unless told to nest.
The chart renders the runner's token and asks cert-manager for its serving certificate, which names the host address.
The install copies both to the Mac and starts the runner there.
The controller trusts it through the runners' CA, as it trusts a pod.
A renewed certificate does not reach the Mac's copy, so the certificate is issued to outlast a dev cluster.

### One runner for every owner

The controller builds no runner objects: no Deployment, claim, Service, NetworkPolicy, roll or memory resize.
It writes only the usage Secret the api-server reads, so every owner's resource bars show the whole laptop.
That Secret holds the runner's one ticket key, which signs the link tickets of every owner's machines; the access decision gives a ticket only inside one account.
The runner refuses a machine that does not fit its memory, but nothing hibernates idle agents to make room.
Each machine takes the install's `virtualization.runner.machineMemoryMiB` rather than a share of a pool ([vm-memory](vm-memory.md)).

### The cluster reaches the machines on loopback

The runner listens, and publishes each machine, only on the Mac's loopback, so nothing on the LAN reaches them.
The cluster VM's user-mode network relays the host address to that loopback.
An agent's Service has no runner pod to select, so the controller writes its endpoints itself: the host address and the machine's port.

### A machine reaches its gateway through a NodePort

Guest egress leaves from the Mac, where a gateway's ClusterIP does not route.
So the controller exposes each Agent's gateway as a NodePort, and the cluster's VM forwards it to the Mac's loopback.
Allowing the loopback as a whole would open every local port, so the machine is given that one gateway port in place of an allowlist.
Its VMM denies every other destination and answers DNS itself, relaying none.
A guest therefore resolves only its gateway's name, and a tool without proxy settings has no way out.

### Images and disks

No image cache service runs beside the host runner, so it fetches nothing from a registry.
It boots only image trees the install stages onto a case-sensitive volume on the Mac, which every install's runner there shares.
The Mac's default filesystem folds names that differ only in case, and agent images carry such names.
An unprivileged unpack cannot restore the owners an image names, so the stager records the owner beside the tree.
platform-init then boots the tree on an idmapped view that shows that owner as the guest's root.
A new disk is btrfs from the runner image's template, and the guest kernel and platform-init are the runner image's, as in a pod.
The runner links the libkrun of the pinned smolvm release and loads that copy alone.

### Lifecycle

The runner is a process on the Mac, not a supervised service.
Stopping it stops its machines, and the controller's sweep starts them again once it is back.
Nothing restarts it after the Mac reboots: `cluster:host-runner` starts it again.
`cluster:stop` stops this install's runner, and `cluster:delete` stops every runner serving the VM it deletes and removes their machines.
Each install has its own host runner, directory, token, certificate and port, set by `virtualization.runner.hostPort`.
Machines live under a short directory in the user's home, because a Mac limits the length of a unix socket path.
The orphan sweep collects machines no Agent names, and the host runner itself is never removed.
A Mac has no `/proc`, so the runner finds a VMM that outlived its stop through the kernel's process list.
It signals that process by a handle the kernel gave it, never by a pid that may have been reused.

## Security

The host runner gives up the boundaries a runner pod has.

- One runner serves every owner, so there is no per-owner boundary.
  A guest that escapes its hypervisor reaches every owner's machines and the Mac itself, as the user who started the runner.
- No kernel gate stands behind smolvm's egress filter, since a Mac process has no NetworkPolicy.
- The forwarded NodePort is open to any process on the Mac, which can use a gateway's credentials: the same trust as the laptop's own user.

## Guarantees

- The runner and its machines listen only on the Mac's loopback.
- A machine's one destination is its own gateway's port, and it resolves no other name.
- The host runner never fetches an image; it boots only staged trees.

## Related

- [vm-runner](vm-runner.md): the runner pods this replaces on a Mac.
- [vm-image-cache](vm-image-cache.md): staged trees and the node cache.
- [vm-memory](vm-memory.md): how a machine is sized.
- [credential-gateway](credential-gateway.md): the gateway a machine reaches.
