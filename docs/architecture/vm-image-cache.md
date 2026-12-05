# VM image cache

Last verified: 2026-12-05

A machine can reach only its gateway, so it cannot fetch its own image.
The **node image cache** fetches each image for it, unpacks it once into a tree, and every machine of that image on the node boots that tree read-only.
It is a host directory that the install's runners on the node share, so the same few harness images are fetched once per node rather than once per owner.

## How it works

### One writer per node

The cache has exactly one writer, a per-node **image cache service**.
Runners mount the directory read-only and ask the service, over a socket inside it, for each image a machine boots.
On a miss the service fetches and unpacks the image with the pull secrets the runner forwards for that machine.
The pull Secret an Agent names is used at the Agent's place only when it carries the Agent's owner label, or none, which marks the install's own.
It answers with the tree and what the image says to run.
A runner that could write the shared directory would let an escaped guest rewrite a tree another owner's machines boot.

The service is in the boot path.
It exits when it stops serving, so the kubelet restarts it, and its pod reads Ready once the socket exists.
With it down, a runner boots only an image its own machines already hold, and refuses any other rather than booting it from the registry.
A refusal because no service answers carries a reason of its own, distinct from an unavailable image.
The api-server then holds an image update instead of blaming an image that starts fine elsewhere.

The install names the root with `imageCache.hostPath`, and the chart keeps this install's cache in a subdirectory named after its release namespace and name.
Nodes are shared, and two installs writing one directory would undo each other.
A host directory is cheaper than a `ReadWriteMany` claim, which would buy only cross-node dedup.
On OpenShift the service labels the directory so that confined runners can read it; [`etc/openshift-node-config/`](../../etc/openshift-node-config/) has the nodes create its parent.

### Entries are named by digest

A create resolves its reference to a digest and boots the tree stored under it.
Two tags of one image share a tree, and a mutable tag is never frozen at what it first named.
A pinned digest is never resolved, and a registry that cannot answer boots what the tag last resolved to.
A machine records the digest it booted, so its runner knows which tree it holds after the tag moves on.
Every read names the node's platform, so a tag resolves to that platform's image rather than a multi-arch index.

### A tree is whole or absent

A fetch unpacks into a scratch tree and only then renames it into place.
An eviction renames a tree away before it deletes it.
A writer that dies midway leaves only a scratch tree, which the next start reclaims.
After a host crash, a tree that was never flushed to disk is fetched again rather than booted.
A fetch that fails for its image is reported as an unavailable image, and a full disk as a lack of capacity.

### Eviction and preload

Eviction takes the oldest write first, down to the install's `imageCache.budget`, and never frees a tree a running machine boots from.
A runner names the digests its running machines hold every minute, and a hold lapses once nobody names it.
A stopped machine holds nothing, so a hibernated agent never keeps an image a deploy retired.
The budget bounds what the cache takes from the node's disk; it is not a quota.
A fetch estimates the unpacked size before it starts, evicts until both budget and disk have room, and stops an image that inflates past its estimate.
An image whose size cannot be read may unpack what is left under the budget, the ceiling and the disk reserve below, and is stopped there.

Held trees can keep the cache over its budget, but never past its **ceiling**, half again the budget.
A fetch is admitted only when the trees the cache holds, the fetches under way and the new tree together fit under the ceiling.
It must also leave `imageCache.minFreePercent` of the node's filesystem free, counting the fetches under way.
The kubelet evicts pods once that filesystem's free space falls under its own threshold, and evicting them frees nothing the cache wrote, so the share sits above that threshold.
Both checks and the reservation happen at once, so two fetches of one service never count the same room.
A tree still being deleted counts as free only once it is gone.
The bounds count the bytes an image streams, not the blocks its files take.
The services of other installs on the node do not see each other's fetches.
The share's margin over the kubelet's threshold absorbs both.
A fetch that fails either check, after evicting every tree nobody holds, is refused as out of capacity before it downloads anything.

A runner exists only once its owner's agents need one, so the first machine on an image would otherwise wait out the fetch.
The service therefore preloads the harness images the install ships, resolves their tags on every pass, and pins them against eviction.
It preloads with the install's default pull secrets, so a custom image, or one only a per-template secret reads, is fetched when a machine first needs it.

### Private images are checked per machine

A shared cache would hand one owner's fetch to every owner naming the image.
So an entry an anonymous read cannot reach is served only to a machine whose own pull secrets read its manifest, in a repository the entry was fetched from.
Its public proof is the exception while it stands.
A caller that names a digest in another repository proves its access by fetching from there, and that repository joins the entry's origins.
The service remembers a grant per digest and credential for as long as a tag's resolution is trusted.
A revoked pull secret can therefore still boot a tree it was granted for that long.
The check gates a boot, not a read.

An image an anonymous read reaches is **public**, and every machine boots it with no credential of its own.
The service keeps that proof for a day, then asks the entry's registry again.
A registry that cannot answer reads the same as one that refuses, so the old proof lasts one more day.
Past both, the boot is judged as one of an unknown image.

With the service unreachable, a runner boots a tree one of its own machines already holds.
That reuse stays inside one owner.

### Moving the directory

An upgrade that moves the cache directory reaches each runner only when that runner rolls, which can wait a day for a busy owner ([vm-runner-upgrades](vm-runner-upgrades.md)).
So the move takes two deploys.
The first sets `imageCache.legacyPath` to the old directory, which runs a second service over it for the runners not yet rolled.
The second, once every runner has rolled, removes the key.

### Staged images

Local development has no registry for its own images.
So the install stages each one as a tree in the same node directory, named after the image reference.
A runner boots a staged tree before it asks the service.
A staged name never looks like a digest entry, so eviction never takes one.
A reference that would turn into an entry's name is refused, since it would bypass the access check.

## Security

- The runner fetches nothing, so it holds none of the capabilities an unpack takes, and it resolves no name.
- The service is the one pod of the install that fetches.
  Its egress policy admits the public internet without the cluster's private ranges, the cluster DNS pods, and the in-cluster registries and mirror ranges an install names in `imageCache.peers` and `imageCache.egressCidrs`.
- The service unpacks with every capability dropped but those that restore an image's owners and modes.
  It skips the image's `/dev`, and refuses an entry that would land outside the tree.
- A tree keeps its setuid binaries, because a guest boots it as root on its own kernel.
  The node directory is closed to every host uid but root, so the host never runs them.
- What a runner may read on the node is not gated.
  Any runner of the install on the node, and any guest that escapes into one, reads every tree in the cache directory it mounts, other owners' private images included.
  The runner process is therefore part of the trust boundary.
- The socket does not tell runners apart, so what a caller can make the service do is bounded rather than attributed.
- The install's default pull secrets serve every owner's pull, not one owner's image.
  An image they authorize therefore boots for any owner, so they must hold only credentials for images every owner may use.

## Guarantees

- The cache has one writer per node, and runners only read it.
- A machine never boots from the registry when the cache cannot serve its image.
- A tree is either whole under its name or not there.
- Eviction never frees a tree a running machine boots from, and never a preloaded pin.
- A fetch is admitted only if the cache stays under its ceiling and the node's disk keeps `imageCache.minFreePercent` free.
- A private entry boots only for a machine whose own pull secrets reach it, once no public proof of it stands.

## Related

- [vm-runner](vm-runner.md): the runner that asks the cache for each machine's image.
- [vm-runner-upgrades](vm-runner-upgrades.md): how a runner that cannot reach the cache rolls.
- [agent-images](agent-images.md): the images the cache preloads.
- [security-and-credentials](security-and-credentials.md): where pull secrets come from.
