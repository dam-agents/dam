# VM image cache

Last verified: 2026-12-07

A machine reaches only its gateway, so it cannot fetch its own image.
The **node image cache** fetches each image for it, unpacks it once into a tree, and every machine of that image on the node boots that tree read-only.
The install's runners on a node share this host directory, reusing the same tree while it remains cached.

## How it works

### One writer per node

The cache has exactly one writer, a per-node **image cache service**.
Runners mount it read-only and ask the service, over a socket inside it, for each image a machine boots.
On a miss it fetches and unpacks the image with the pull secrets the runner forwards.
An Agent's pull Secret is used only if it carries that owner's label or none, marking the install's own.
A runner that could write the directory would let an escaped guest rewrite a tree another owner's machines boot.

The service is in the boot path: it exits when it stops serving, so the kubelet restarts it, and its pod reads Ready once the socket exists.
When the service is unreachable, the runner can use a digest recorded by one of its running or stopped machines.
That boot succeeds only if the selected tree and its launch record are still on disk.
An explicit cache refusal never uses this fallback, and every other non-staged image fails.
A refusal because no service answers carries its own reason, so the api-server holds an image update instead of blaming an image that starts fine elsewhere.

The install names the root with `imageCache.hostPath`, and the chart keeps this install's cache at `<hostPath>/<release namespace>/<release name>`.
Nodes are shared, and two installs writing one directory would undo each other.
On OpenShift the service labels the directory for confined runners; [`etc/openshift-node-config/`](../../etc/openshift-node-config/) has nodes create its parent.

### Entries are named by digest

A create resolves its reference to a digest and boots the tree under it.
Two tags of one image share a tree, and a mutable tag is never frozen at its first name.
A pinned digest is never resolved, and a failed tag lookup falls back to the last known digest, if any.
A machine records the digest it booted, so its runner knows which tree it holds after a tag moves.
Every read names the node's platform, so a tag resolves to its image, not a multi-arch index.

### A tree is whole or absent

A fetch unpacks into a scratch tree, then renames it into place.
An eviction renames a tree away before it deletes it.
A writer that dies midway leaves a scratch tree, which the next start reclaims.
A tree that lacks its `rootfs` is fetched again, not served.
After a host crash, a tree never flushed to disk is fetched again rather than booted.
A fetch that fails for its image is an unavailable image, a full disk a lack of capacity.

### Eviction and preload

Eviction takes the oldest write first, down to `imageCache.budget`, and never frees a tree a machine boots from.
A runner names the digests its machines hold every minute, and a hold lapses once nobody names it.
A hold is taken under the lock an eviction renames a tree under, so it is never acknowledged for a tree that goes.
A hold naming a tree the cache lacks fails, and its call holds the rest.
A stopped machine holds nothing, so a hibernated agent never keeps an image a deploy retired.
A fetch estimates what it will unpack, evicts until budget and disk have room, and stops an image that inflates past it.
An image whose size cannot be read may take at most half the budget.
It unpacks what is left under the ceiling and the disk reserve below.
A cache whose half is under the least an unpack streams refuses it before evicting, as an image it cannot serve.
An image that unpacks past that half is an image problem.
One that unpacks past a cap the room left cut down is a lack of room on the node.

Held trees can keep the cache over its budget, and its **ceiling** is half again that.
Admission counts the trees, fetches under way and a fetch's estimated bytes, not its blocks.
A finished tree's blocks are charged unrechecked at install, so small files can finish above it.
It must also leave `imageCache.minFreePercent` of the filesystem free for the fetches under way, as their reserved bytes.
Free inodes need only meet that percentage at admission: checked, not reserved, an unpack can spend them, and a shortage evicts nothing.
Keep `imageCache.minFreePercent` above the kubelet's free-space and inode thresholds.
Evicting pods frees nothing the cache wrote.
A tree still being deleted is not free space: a fetch that needs it waits, and admission counts what is free.
Checks and the reservation happen at once: two fetches never share room.
The bounds weigh blocks: a tree's own directory counts, a hardlink once, nothing followed.
A fetch failing a check, with nothing to evict, is refused out of capacity before download.

A runner exists only once its owner's agents need one.
The service therefore preloads the harness images the install ships, resolves their tags on every pass, and pins them against eviction.
It preloads with the install's default pull secrets, so a custom image, or one only a per-template secret reads, is fetched on demand.

### Private images are checked per machine

A shared cache would hand one owner's fetch to every owner naming the image.
So an entry an anonymous read cannot reach is served only to a machine whose own pull secrets read its manifest, in a repository the entry came from.
Its public proof is the exception while it stands.
A caller naming a digest in another repository proves its access by fetching from there, and that repository joins the entry's origins.
The service remembers a grant per digest and credential while a tag's resolution is trusted.
A revoked pull secret still boots a tree it was granted for that long.
The check gates a boot, not a read.

An image an anonymous read reaches is **public**, and every machine boots it without a credential.
The service keeps that proof for a day, then asks the entry's registry again.
An unreachable registry reads like a refusal, so the old proof lasts one more day.
Past both, the boot is judged as one of an unknown image.

A tree a runner boots with the service unreachable stays in one owner.

### Moving the directory

An upgrade that moves the cache directory reaches each runner only when it rolls, which can wait a day for a busy owner ([vm-runner-upgrades](vm-runner-upgrades.md)).
So the move takes two deploys.
The first sets `imageCache.legacyPath` to the old directory, which runs a second service over it for runners not yet rolled.
The second, once every runner has rolled, removes the key.

### Staged images

Local development has no registry for its own images.
So the install stages each one as a tree in the node directory, named after the image reference.
A runner boots a staged tree before it asks the service.
A staged name never looks like a digest entry, so eviction never takes one.
A reference that would turn into an entry's name is refused, since it would bypass that check.

## Security

- The runner fetches nothing, so it holds none of the capabilities an unpack takes, and it resolves no name.
- The service is the install's only pod that fetches.
  Its egress policy admits the public internet without the cluster's private ranges, the cluster DNS pods, and the in-cluster registry an install names in `imageCache.peers`.
  A mirror outside the cluster on an address the policy excludes needs its range in `imageCache.egressCidrs`.
- The service retains only the capabilities needed to unpack the image, including writing into read-only directories, skips `/dev`, and refuses entries outside the tree.
- A tree keeps its setuid binaries, because a guest boots it as root on its own kernel, but the node directory is closed to every host uid but root.
- Nothing gates what a runner reads on the node.
  Any runner of the install, and any guest that escapes into one, reads every tree in the cache it mounts, other owners' private images included.
  The runner process is therefore part of the trust boundary.
- The socket does not tell runners apart, so what a caller can make the service do is bounded, not attributed.
- The install's default pull secrets serve every owner's pull.
  An image they authorize boots for any owner, so they must hold only credentials for images every owner may use.

## Guarantees

- One writer serves the cache, and runners only read it.
- A machine never boots from the registry when the cache cannot serve its image.
- A tree is either whole under its name or not there.
- Eviction never frees a tree a running machine boots from, nor a preloaded pin.
- A private entry boots only for a machine whose own pull secrets reach it, once no public proof of it stands.

## Related

- [vm-runner](vm-runner.md): the runner that asks the cache for each machine's image.
- [vm-runner-upgrades](vm-runner-upgrades.md): how a runner that cannot reach the cache rolls.
- [agent-images](agent-images.md): the images the cache preloads.
- [security-and-credentials](security-and-credentials.md): where pull secrets come from.
