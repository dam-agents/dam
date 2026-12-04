# VM storage

Last verified: 2026-12-04

Each machine keeps one disk, its **Machine Disk**, on its owner's [VM runner](vm-runner.md), and all of an owner's disks sit on one claim.
The disk holds the agent's home and the changes the agent made to its image's root, so both survive sleep, restarts and new images.
This page says what the disk holds, what survives a stop, and how the runner keeps the owner's claim from filling.

## How it works

### The disk

A machine has no volume claim of its own, and one disk.
The disk is sparse and may grow to the owner's whole storage pool: their [UserBudget](budgets.md)'s `storage`, else the install's value.
So the owner's disks take what they write, not what they could hold.
A disk grows at the machine's next start and never shrinks.
It survives hibernation, restarts and a new image, and goes with the Agent when it is deleted.

The runner makes each disk once, as btrfs at its full size, before any guest has touched it.
The disk holds the agent's home, the root's upper layer, and the platform's own state beside them, such as the guest's boot log.
The home is `HOME`, which is fixed, and it is the one path the disk keeps apart from the root.
An Agent whose mounts ask to persist a path outside `HOME` is refused, because a machine cannot keep it.

### Mounting is the platform's job

The runner gives every machine **platform-init** as its init, from a read-only share, not from the image.
platform-init claims the disk and refuses to boot when the disk did not attach.
It seeds `HOME` once from whatever the image ships there, bind-mounts it, and starts the image's own entrypoint.
platform-init is linked statically and needs nothing from the image, so any image keeps its agent's home.
Everything platform-init runs as root comes from the share or from itself, never from `HOME`, which is the agent's to write.

A disk that holds a filesystem is never formatted at boot.
A disk platform-init cannot mount fails the boot with the reason on the machine's console, and stays as it was for the next start.
The first time a guest answers, the runner records that its disk holds a home.
A later boot that finds the record but no home stops, rather than seeding a fresh home that would look healthy.

### The root persists per generation

Everything outside `HOME` is the image's root: an overlay over the image, whose upper layer is on the disk.
That layer is kept across stops, restarts and new images, for as long as the images share a **root generation**.
A generation is a key an image declares in its environment, and the runner compares it whole.
The default image names one, and an image the platform builds on it appends its own segment.
An image changes its key only when a change would break an older root.
Any other key boots onto an empty upper layer, so what must outlast that belongs under `HOME`.
The runner names the boot's image in the share, and the disk records the image of the root it holds.
A boot that cannot read either record stops with the reason on the machine's console.
It leaves the kept root as it is: a record it cannot read says nothing about the image.

Nothing the platform writes at boot lands in the kept root, since a file written there would hide every later image's copy.
So the CA bundle is built under `/run`, and the entry that maps the `agent` login to uid 0 is in a layer platform-init builds in memory at every boot.
`/tmp` and `/var/tmp` are empty on every boot.

### Caches and a full home

Caches share the disk with the agent's work.
When the disk runs short, or the runner marks the owner's claim short, platform-init deletes the oldest entries from `HOME`'s `.cache` and `.npm`.
An entry goes whole or not at all, and one used in the last few minutes stays.
Nothing is ever deleted from `/tmp` or `/var/tmp`, since a tool may keep work there.
A boot with no space left first deletes what earlier boots set aside, and then stops with a console line saying the home is full.
The runner reports a full home and its fix: more storage.
platform-init passes the blocks the agent frees on to the runner's volume, so they stop counting against the owner.

### The owner's claim

One claim per owner holds every Machine Disk and the runner's bookkeeping, and it is created at the owner's pool.
It grows in place when the pool rises, and is never shrunk.
The image trees are on the node, not on the claim ([vm-image-cache](vm-image-cache.md)).

The disks are sparse, so together they can promise more than the claim holds.
A guest would see its own disk as free while the claim under it fills.
So the runner measures the claim by the blocks its own files take, against those plus what the filesystem still gives it.
When use climbs, it asks each running guest to give back its share of cache, and stops asking once use is back down.

A block a guest frees becomes a hole in its disk, which frees it in the claim's filesystem.
The storage under the claim gets it back only through a trim of that filesystem.
The runner has no right to trim it, and a trim the storage schedules reaches only a mounted claim.
So the controller trims the claim right before it scales an idle runner to zero ([scale to zero](vm-runner-scale-to-zero.md)).

### Restoring a claim

The claim holds smolvm's database, which records every machine, beside the machines' directories and disks.
The runner treats a machine directory that no database record owns as left over from a delete.
It deletes that directory, disk and home included, when it next creates or deletes a machine under that name, so a new Agent never boots on a deleted one's home.
So a claim is restored whole, with the database and the disks from the same copy.
A machine directory restored without its database record is deleted at the runner's next create or delete under that name.

### The runner holds each guest to the claim's room

At each look, the runner grants every running guest all the room left in the claim above a reserve.
platform-init sizes the guest's btrfs to what it has written plus that room, so `df` in the guest reads the room the claim has.
Unnamed files platform-init keeps open hold back the rest of the disk, and a file in the guest's `/run` explains them.
The claim is overcommitted on purpose: agents that write at once may each write the whole room before the next look, and the reserve absorbs them.
A burst faster than that fills the claim, and every guest's writes then wait for room, as below.
A guest that has used up its room may still write a small floor, so it can free its own files.
A write past it fails inside the guest as on any full disk, and the claim stays writable for the owner's other agents.

### Refusals

Past 90% used, the runner creates and grows no machine.
Past 95%, where guests' writes start to fail, it starts and restarts no machine either.
Between the two, an owner whose agents all sleep can still wake one to clean it up.
Each refusal says how full the storage is and how to free it.
A refused start parks the Agent until space frees, while a running machine is never stopped for storage, since that would free nothing.
The api-server refuses a new Agent once the claim is 90% used, and shows the owner which machine's disk fills it ([budgets](budgets.md)).
The owner also gets a Slack direct message past each threshold ([budgets](budgets.md#resource-alerts)).

### A write with no room waits

A failed write reaches a guest as an I/O error, and btrfs then turns the filesystem read-only.
So the runner's libkrun holds a guest write that the claim has no room for, and retries it until it fits, as QEMU does by default.
The guest's I/O waits, and continues with nothing lost once the claim has room again.
A stop of the machine ends the wait.
A flush is never retried, since a second fsync could report data written that the host dropped.

## Guarantees

- A machine has one disk, and only `HOME` and the root's upper layer of its generation survive a stop.
- The disk goes with the Agent on delete.
- A disk that holds a filesystem is never formatted at boot.
- A boot never seeds a fresh home onto a disk that held one.
- Nothing from `HOME` is ever run by platform-init.
- Nothing the platform writes at boot lands in the kept root.
- A boot that cannot read the image generation record never clears the kept root.
- Cache eviction deletes only from `HOME`'s `.cache` and `.npm`, and only whole entries.
- A storage refusal never stops a running machine.
- A guest write the claim has no room for waits instead of failing as a broken disk.

## Related

- [vm-runner](vm-runner.md): the runner that makes and guards the disks.
- [vm-memory](vm-memory.md): the owner's memory pool, beside this storage pool.
- [budgets](budgets.md): the owner's storage pool and its alerts.
- [agent-images](agent-images.md): what the image puts in `HOME` and the root.
- [persistence](persistence.md): where the platform keeps every kind of state.
