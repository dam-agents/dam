# VM runner scale to zero

Last verified: 2026-12-03

An owner whose Agents all sleep keeps no [VM runner](vm-runner.md) pod.
After the owner has been idle for a while, the controller scales the runner's Deployment to zero, and keeps everything else of it.
The next start of one of the owner's machines brings the pod back.
This keeps the number of runner pods close to the number of owners who use DAM, not of every owner who ever did.

## How it works

### Scaling down

The controller checks each runner on its periodic sweep, and when an Agent's machine stops.
It scales the runner to zero when every Agent of the owner sleeps, the newest activity of those Agents is older than `virtualization.runner.idleScaleDown`, and the runner reports every machine stopped.
The activity counts the Agent's last use and the last time its machine started or stopped.
`0` turns scaling down off, and a [host runner](vm-host-runner.md) never scales.
A runner keeps its pod while it holds a machine no Agent names, such as a deleted Agent's disk, and while a release hand-off is stalled.

Before the pod goes, the controller trims the claim through a csi-addons ReclaimSpaceJob, while the pod still mounts it.
Once nothing mounts the claim, nothing can trim it, and the blocks the guests freed would stay on the storage under it while the owner is away ([vm-storage](vm-storage.md#the-owners-claim)).
The scale-down waits for the job to end, ten minutes at most, and goes on whatever its result.
A cluster without csi-addons scales down untrimmed.

Only the pod goes.
The claim with every Machine Disk, the token, the certificate, the Service and the NetworkPolicy stay, so a wake finds every home as it was left.

### Scaling up

A wake, a Schedule fire, a new Agent and the delete of an Agent each need the pod, and each scales the runner up at once ([agent-lifecycle](agent-lifecycle.md#wake)).
The controller writes the pod it renders now, outside the [roll](vm-runner-upgrades.md#rolls), because no machine runs on it yet.
The pod runs the configured release, so no hand-off follows.

The controller makes the cold start short:

- The new pod is sized for the machines about to run, so the first start waits for no resize ([vm-memory](vm-memory.md)).
  A pod no node has room for at that size falls back to the install's request.
- The pod prefers the node the runner last ran on, whose [image cache](vm-image-cache.md) already holds the owner's images.
  The pod's own topology spread replaces the scheduler's default one, so a node's zone labels do not change where it goes.
  A runner that is up takes it at its next wake from zero or roll.
- Gateway pods prefer the node with the fewest gateways, so a node that cannot start pods holds up fewer wakes.
- The controller dials the ready pod's own address, because the mesh can keep answering the Service's name with a pod that is gone.
  The certificate it checks still names the Service.
- When the pod is ready, the Agents that should run are reconciled before the sleeping ones.

### While the runner is at zero

A runner at zero is a resting state, not a fault.
A sleeping Agent's check reads its machine stopped and leaves the pod down.
The orphan sweep neither lists its machines nor removes it as unreachable.
The upgrades leave it alone, and the unavailable-runner alert does not count it.

## Guarantees

- Scaling a runner to zero never deletes its claim or its credentials.
- A runner scales to zero only when the runner itself reports every machine stopped.
- On a cluster with csi-addons, a runner scales to zero only after a trim of its claim ended or ran for ten minutes.
- A sleeping Agent never scales a runner up.
- A start reaches only a pod that did not exist when the runner scaled up, never the pod that is going away.
- The delete of an Agent removes its disk even when the runner was at zero.

## Related

- [vm-runner](vm-runner.md): the runner, its claim and the machine API.
- [vm-runner-upgrades](vm-runner-upgrades.md): rolls and hand-offs, which skip a runner at zero.
- [agent-lifecycle](agent-lifecycle.md): wake and hibernation, and what a cold wake adds.
- [vm-memory](vm-memory.md): the runner pod's memory request and limit.
