use std::collections::{BTreeSet, HashMap, HashSet};
use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex, TryLockError};
use std::time::{Duration, Instant, SystemTime};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tokio_util::sync::CancellationToken;

use crate::cache::{
    self, digest_path, entry_digest, pinned_digest, repository, Entry, PARTIAL_PREFIX, PULL_TIMEOUT,
};
use crate::fetch::{
    self, cache_full, first_lines, host_platform, unusable, ANONYMOUS, RESOLVE_TIMEOUT,
};
use crate::files;
use crate::launch::{launch_from_config, read_launch, ImageLaunch, LAUNCH_FILE};
use crate::state::is_image_ref;
use crate::{elapsed_ms, locked};

// UNIT_BOUNDARY_DESCRIPTION: the one writer of an image cache directory: the node's image cache service, or the runner that owns its claim. It resolves a reference to a digest, fetches and unpacks that digest once for every machine of it, and evicts inside a budget. What it has to remember between requests — what a tag resolved to, which entries anyone may boot, which entries machines are running, what each entry weighs, what fetches are under way — is in this process's memory, because no other process writes the directory and so none has to read it. The one fact kept on disk is where each tree came from, because a later caller's access is checked against it.
pub struct ImageCache {
    config: CacheConfig,
    opened: Instant,
    memory: Mutex<Memory>,
    measuring: Mutex<()>,
    fetching: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    // UNIT_BOUNDARY_DESCRIPTION: how many fetches run, against FETCHES, and how many wait for one to end, against FETCH_WAITERS.
    fetches: Mutex<(usize, usize)>,
    fetch_ended: Condvar,
    // UNIT_BOUNDARY_DESCRIPTION: the bytes of the trees an eviction has renamed away and not yet deleted, credited only where an eviction plans room: admission counts what the filesystem reports free, so a fetch is refused until a pending deletion has finished and statvfs shows the bytes.
    reclaiming: Arc<AtomicU64>,
    // UNIT_BOUNDARY_DESCRIPTION: how many trees an eviction has renamed away and not yet deleted, for the retry decision: deleting a tree gives back inodes whether or not it frees a block.
    deletions: Arc<AtomicU64>,
    // UNIT_BOUNDARY_DESCRIPTION: how many such deletions have finished since this cache opened, for the retry decision: one that finished during a pass frees inodes the pass's two figures both missed, so the filesystem is asked again rather than the fetch refused.
    deleted: Arc<AtomicU64>,
    // UNIT_BOUNDARY_DESCRIPTION: where a test stands in the window an eviction holds between its held check and the rename that takes the tree away, so it can prove a hold arriving there is not acknowledged for a tree that goes. Nothing installs one in production.
    #[cfg(test)]
    retiring: Mutex<Option<Box<dyn Fn() + Send>>>,
    // UNIT_BOUNDARY_DESCRIPTION: where a test stands at the point a hold takes the memory lock, so it can prove the hold reached that lock before an eviction that renames a tree away resumes: a hold that checked a tree before the lock would be told about a tree that is still there.
    #[cfg(test)]
    at_hold: Mutex<Option<Box<dyn Fn() + Send>>>,
    // UNIT_BOUNDARY_DESCRIPTION: where a test stands at the start of a pass that makes room for a fetch, after the pass has read what is pending and before it asks the filesystem, so it can prove a deletion finishing in that window is waited for rather than refused. Nothing installs one in production.
    #[cfg(test)]
    at_pass: Mutex<Option<Box<dyn Fn() + Send>>>,
    // UNIT_BOUNDARY_DESCRIPTION: how many resolves found their digest's gate taken and waited for it, so a test can tell a caller is waiting on another's fetch rather than about to take the gate itself.
    #[cfg(test)]
    gate_waits: AtomicU64,
}

pub const ROOTFS_DIR: &str = "rootfs";

// UNIT_BOUNDARY_DESCRIPTION: the record beside a tree of where it came from: the platform it was unpacked for, and every repository a fetch of it was proven from. Runners never read it; the writer checks a caller's access against it.
pub const ORIGIN_FILE: &str = "origin.json";

// UNIT_BOUNDARY_DESCRIPTION: how long a tag's resolution is trusted without asking the registry again.
pub const REF_FRESH: Duration = Duration::from_secs(10 * 60);

// UNIT_BOUNDARY_DESCRIPTION: how long an image proven public is served to every caller without asking a registry again. A proof outlives every other thing the cache remembers on purpose: the platform's own images are public, they are what a node boots all day, and asking on every boot would put a registry read in the boot path of every machine. A proof is asked about again after this, and a repository that turned private is then served for at most one more `PUBLIC_GRACE`.
pub const PUBLIC_FRESH: Duration = Duration::from_secs(24 * 60 * 60);

// UNIT_BOUNDARY_DESCRIPTION: how long a public proof past `PUBLIC_FRESH` is honoured when the registry cannot answer it again. A registry that times out reads the same here as one that refuses, so a read that fails cannot tell a private repository from an unreachable one, and a public image must still boot for a caller with no credential. The window is what keeps that from lasting: past both, the proof is dropped and the boot is judged as one of an image nothing is known about.
pub const PUBLIC_GRACE: Duration = Duration::from_secs(24 * 60 * 60);

// UNIT_BOUNDARY_DESCRIPTION: the longest one resolve may take, from the request to the answer: every registry read and probe it makes, and the fetch, share this one deadline. A resolve that waits for another caller's fetch of the same digest waits inside it too, since that fetch started earlier under a deadline of its own. The runner's client waits a little longer than this, so a slow service is told apart from a lost one.
pub const RESOLVE_DEADLINE: Duration = Duration::from_secs(PULL_TIMEOUT.as_secs() + 5 * 60);

// UNIT_BOUNDARY_DESCRIPTION: the most fetches of different images the service runs at once. Each is a registry stream piped into tar inside the service's one memory limit, 1 GiB by default, so how many run together is bounded on the node whatever number of runners and images ask. A cache hit takes no slot, and neither does a second caller of a digest being fetched that the first fetch serves.
pub const FETCHES: usize = 4;

// UNIT_BOUNDARY_DESCRIPTION: how long a fetch past FETCHES waits for one to end, never past its own deadline, and how many may wait at once. A burst of new images on a cold node then fetches in turn rather than fail; only a cache that stays busy that long, or more waiters than this, is refused as out of room. A refusal is the last resort because a runner of an earlier release reads it as its owner being out of memory. The waiters are capped because each holds a blocking thread, which the hold renewals share, and its digest's gate.
pub const FETCH_WAIT: Duration = Duration::from_secs(if cfg!(test) { 10 } else { 60 });
pub const FETCH_WAITERS: usize = if cfg!(test) { 1 } else { 16 };

// UNIT_BOUNDARY_DESCRIPTION: the most digests one hold may name. A runner names only what its own machines boot, which is a few dozen at most; the cap bounds what one caller can make the service remember.
pub const HOLDS_PER_CALL: usize = 1024;

// UNIT_BOUNDARY_DESCRIPTION: how long the preload waits before it fetches a digest again after the fetch failed: PRELOAD_RETRY after the first failure, doubled after each next one, up to PRELOAD_RETRY_MAX. A fetch streams the whole image and keeps nothing when it fails, so an image that cannot unpack would otherwise be downloaded again on every pass.
pub const PRELOAD_RETRY: Duration = Duration::from_secs(5 * 60);
pub const PRELOAD_RETRY_MAX: Duration = Duration::from_secs(6 * 60 * 60);

fn preload_retry(failures: u32) -> Duration {
    PRELOAD_RETRY
        .saturating_mul(1 << failures.saturating_sub(1).min(16))
        .min(PRELOAD_RETRY_MAX)
}

// UNIT_BOUNDARY_DESCRIPTION: the most a node cache may hold, counting the fetches under way and the one being admitted: its budget and half again. Holds keep a tree from eviction, and every runner of the install on the node may hold or resolve any digest over that install's socket, so without a ceiling one compromised runner could fill the node's disk with trees nobody may evict.
pub fn node_fetch_ceiling(budget: i64) -> Option<u64> {
    let budget = u64::try_from(budget).ok().filter(|b| *b > 0)?;
    Some(budget.saturating_add(budget / 2))
}

// UNIT_BOUNDARY_DESCRIPTION: the least a fetch may unpack, whatever its layers are taken to unpack to. A tar stream pads every file and the whole stream, so an image of a few small files streams many times what its layers weigh compressed.
pub const UNPACK_MIN: u64 = 16 << 20;

// UNIT_BOUNDARY_DESCRIPTION: how long a hold keeps an entry from eviction after the holder last named it. A runner names every digest its machines boot at least once a minute, so a hold lapses only for a runner that has stopped, and its machines stopped with it.
pub const HOLD_LEASE: Duration = Duration::from_secs(5 * 60);

// UNIT_BOUNDARY_DESCRIPTION: how the cache is opened. `pins` are references held for as long as the cache is open: the harness images the service preloads. The cache is shared by owners, so an entry that was not proven readable without credentials is served only to a caller whose own credentials read it where it came from. `hold_grace` is how long after opening nothing is evicted, which gives every runner time to name what it holds again after the service restarts and forgets. `fetch_ceiling` is the size past which a fetch is refused, and `min_free_percent` the share of the directory's filesystem a fetch must leave free in bytes, and must find free in inodes to start.
pub struct CacheConfig {
    pub dir: PathBuf,
    pub budget: i64,
    pub crane: String,
    pub pins: Vec<String>,
    pub lifetime: CancellationToken,
    pub ref_fresh: Duration,
    pub public_fresh: Duration,
    pub public_grace: Duration,
    pub hold_lease: Duration,
    pub hold_grace: Duration,
    pub fetch_ceiling: Option<u64>,
    pub min_free_percent: u64,
}

#[derive(Default)]
struct Memory {
    refs: HashMap<String, (String, Instant)>,
    public: HashMap<String, Instant>,
    private: HashMap<String, Instant>,
    granted: HashMap<(String, String), Instant>,
    holds: HashMap<String, Instant>,
    entries: HashMap<PathBuf, Entry>,
    in_flight: u64,
    measured: bool,
    unflushed: Vec<PathBuf>,
    preload_failures: HashMap<String, (u32, Instant)>,
    pins_over_budget: Option<(u64, i64)>,
}

// UNIT_BOUNDARY_DESCRIPTION: what a machine of a reference boots: the digest its tree is stored under, and what the image says to run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Resolved {
    pub digest: String,
    pub launch: ImageLaunch,
}

// UNIT_BOUNDARY_DESCRIPTION: what a fetch cost when a resolve had to make one: how long it ran, whether it worked, the size of each entry the trim after it evicted, and what the cache held after that trim.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Fetched {
    pub ms: u64,
    pub ok: bool,
    #[serde(default)]
    pub freed: Vec<u64>,
    #[serde(default)]
    pub used: Option<u64>,
}

// UNIT_BOUNDARY_DESCRIPTION: the answer to one resolve. `fetched` is set when the entry was not cached, so the runner can count a hit, a miss and the fetch. `unreachable` is set only by a client that never reached the cache, which is the one failure where a runner may still boot a tree it already holds.
pub struct Lookup {
    pub resolved: anyhow::Result<Resolved>,
    pub fetched: Option<Fetched>,
    pub unreachable: bool,
}

impl Lookup {
    pub fn failed(e: anyhow::Error) -> Self {
        Self {
            resolved: Err(e),
            fetched: None,
            unreachable: false,
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the image cache as a runner uses it: the node's service at the other end of a socket, or, in a test, the cache in the test's own process. `hold` names every digest the runner's machines boot, and must be called again within HOLD_LEASE to keep them.
pub trait Images: Send + Sync {
    fn resolve(&self, reference: &str, auths: &[String]) -> Lookup;
    fn hold(&self, digests: &BTreeSet<String>) -> anyhow::Result<()>;
    // UNIT_BOUNDARY_DESCRIPTION: whether the service behind this runner can be reached now. The controller asks it before holding a changed runner pod back for a busy agent: a runner that cannot reach the service boots only trees one of its own machines already holds. A writer, and a runner with no service to ask, need nothing of anyone and answers reachable.
    fn reach(&self) -> crate::api::RunnerImageCache {
        crate::api::RunnerImageCache::default()
    }
    // UNIT_BOUNDARY_DESCRIPTION: called as the runner closes, once nothing fetches any more. Only a writer has trees to flush.
    fn flush(&self) {}
}

// UNIT_BOUNDARY_DESCRIPTION: what one eviction pass did: the size of each image it removed, and what the cache held after it, when it was weighed against a budget at all.
#[derive(Debug, Default)]
pub struct Trim {
    pub freed: Vec<u64>,
    pub used: Option<u64>,
}

// UNIT_BOUNDARY_DESCRIPTION: where a tree came from. An empty platform is a tree an older writer unpacked before this was recorded: it is taken to be this host's, and it has no repository any caller's access can be checked against until a fetch proves one.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Origin {
    pub platform: String,
    pub repositories: BTreeSet<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unflushed: Option<String>,
}

// UNIT_BOUNDARY_DESCRIPTION: the host's boot, as the kernel names it. A tree unpacked without a flush is recorded with the boot it was written in: while the host stays up the kernel serves its data from memory, so only a crash of the host can lose it, and a crash means another boot. Hosts without a boot ID flush each tree as it is unpacked.
fn boot_id() -> Option<String> {
    let id = fs::read_to_string("/proc/sys/kernel/random/boot_id").ok()?;
    Some(id.trim().to_string()).filter(|id| !id.is_empty())
}

fn read_origin(entry: &Path) -> anyhow::Result<Origin> {
    match files::read_regular(&entry.join(ORIGIN_FILE))? {
        Some(encoded) => Ok(serde_json::from_slice(&encoded)?),
        None => Ok(Origin::default()),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the launch and origin of a complete cache entry this host can boot, or nothing. A tree with no launch record beside it, or one whose records do not parse, is not complete; neither is one whose `rootfs` is gone or is no directory, which a hold never pins and a resolve fetches again, and a `rootfs` that cannot be read at all is an error rather than an incomplete tree, since replacing it would take a tree a machine may be booting; neither is one written in an earlier boot and never flushed, whose files a host crash may have cut short; and one unpacked for another platform is not this host's: a claim that moved to a node of another architecture holds trees of the old one, and a pinned index digest names both. A record that cannot be read at all is an error, since fetching again would not fix the disk.
pub fn cached_entry(entry: &Path) -> anyhow::Result<Option<(ImageLaunch, Origin)>> {
    match fs::metadata(entry.join(ROOTFS_DIR)) {
        Ok(rootfs) if rootfs.is_dir() => {}
        Ok(_) => return Ok(None),
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    }
    let unparsable = |e: &anyhow::Error| e.downcast_ref::<serde_json::Error>().is_some();
    let launch = match read_launch(entry) {
        Ok(Some(launch)) => launch,
        Ok(None) => return Ok(None),
        Err(e) if unparsable(&e) => return Ok(None),
        Err(e) => return Err(e),
    };
    let origin = match read_origin(entry) {
        Ok(origin) => origin,
        Err(e) if unparsable(&e) => return Ok(None),
        Err(e) => return Err(e),
    };
    if !origin.platform.is_empty() && origin.platform != host_platform() {
        return Ok(None);
    }
    if origin.unflushed.is_some() && origin.unflushed != boot_id() {
        return Ok(None);
    }
    Ok(Some((launch, origin)))
}

// UNIT_BOUNDARY_DESCRIPTION: whether a cached tree may be reused without a fetch: `Granted`, or `Unproven` when the caller names the digest in a repository it was never fetched from and its credentials read none it was. An unproven caller fetches the digest from its own repository, which is what proves the registry gives it those bytes.
enum Reuse {
    Granted,
    Unproven,
}

// UNIT_BOUNDARY_DESCRIPTION: what a fetch learned before it downloads anything: what the image says to run, the credential the registry accepted, and the size it is taken to unpack to, with the estimate it is fetched again at should it unpack past that size.
struct Prepared {
    launch: ImageLaunch,
    auth: String,
    unpacked: Option<(u64, u64)>,
}

impl ImageCache {
    // UNIT_BOUNDARY_DESCRIPTION: opens the directory as its only writer. A scratch tree already there was left by a writer that died, mid-fetch or mid-eviction, so it is removed now, and so is every tree an earlier layout nested in a subdirectory, which this writer counts and evicts nothing of. A directory mounted read-only, as the staged trees are, opens too: nothing is written there until a fetch, and that fetch fails with a message naming the directory.
    pub fn open(config: CacheConfig) -> Self {
        let _ = fs::create_dir_all(&config.dir);
        cache::reclaim_scratch(&config.dir);
        cache::reclaim_old_layout(&config.dir);
        Self {
            config,
            opened: Instant::now(),
            memory: Mutex::new(Memory::default()),
            measuring: Mutex::new(()),
            fetching: Mutex::new(HashMap::new()),
            fetches: Mutex::new((0, 0)),
            fetch_ended: Condvar::new(),
            reclaiming: Arc::default(),
            deletions: Arc::default(),
            deleted: Arc::default(),
            #[cfg(test)]
            retiring: Mutex::new(None),
            #[cfg(test)]
            at_hold: Mutex::new(None),
            #[cfg(test)]
            at_pass: Mutex::new(None),
            #[cfg(test)]
            gate_waits: AtomicU64::new(0),
        }
    }

    #[cfg(test)]
    fn dir(&self) -> &Path {
        &self.config.dir
    }

    // UNIT_BOUNDARY_DESCRIPTION: moves every public proof `by` into the past, so a test sees one lapse without waiting out a window measured in hours.
    #[cfg(test)]
    pub(crate) fn age_public(&self, by: Duration) {
        for at in locked(&self.memory).public.values_mut() {
            *at -= by;
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: moves every hold `by` into the past, so a test sees a hold lapse without waiting out a lease that a fetch on a loaded host could outlast.
    #[cfg(test)]
    pub(crate) fn age_holds(&self, by: Duration) {
        for at in locked(&self.memory).holds.values_mut() {
            *at -= by;
        }
    }

    fn digest_entry(&self, digest: &str) -> PathBuf {
        digest_path(&self.config.dir, digest)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the digest a machine created now from this reference should boot. A pinned reference is never resolved, because it cannot move. A tag resolved within `fresh` is answered from memory; otherwise the registry is asked with each of the caller's credentials in turn, for this host's platform. A registry that cannot answer gives the digest the tag last resolved to, so an outage boots what was cached before; a tag never resolved here is refused with what the registry said.
    fn digest_for(
        &self,
        reference: &str,
        fresh: Duration,
        auths: &[String],
        deadline: Instant,
    ) -> anyhow::Result<String> {
        if let Some(digest) = pinned_digest(reference) {
            return Ok(digest.to_string());
        }
        let known = locked(&self.memory).refs.get(reference).cloned();
        if let Some((digest, at)) = &known {
            if at.elapsed() < fresh {
                return Ok(digest.clone());
            }
        }
        let known = known.map(|(digest, _)| digest);
        if self.config.crane.is_empty() {
            return known.ok_or_else(|| {
                unusable(format!(
                    "{} was never resolved here, and this cache has no crane to ask the registry",
                    logged(reference)
                ))
            });
        }
        let mut last = String::new();
        let answer = fetch::in_turn(auths).iter().find_map(|auth| {
            match fetch::crane_output(
                &self.config.crane,
                "digest",
                &[reference],
                auth,
                fetch::within(RESOLVE_TIMEOUT, deadline),
                &self.config.lifetime,
            ) {
                Ok(out) => Some(String::from_utf8_lossy(&out).trim().to_string())
                    .filter(|digest| cache::is_digest(digest)),
                Err(e) => {
                    last = format!("{e:#}");
                    None
                }
            }
        });
        let Some(digest) = answer else {
            let Some(known) = known else {
                return Err(unusable(format!(
                    "resolving {}: {}",
                    logged(reference),
                    first_lines(&last)
                )));
            };
            tracing::warn!(image = %logged(reference), digest = %known, "image cache: the registry could not resolve a tag, so it boots the digest the tag last resolved to");
            return Ok(known);
        };
        locked(&self.memory)
            .refs
            .insert(reference.to_string(), (digest.clone(), Instant::now()));
        Ok(digest)
    }

    // UNIT_BOUNDARY_DESCRIPTION: resolves a reference, fetches its digest when the cache lacks it, and holds the entry for the caller once it is on disk and before the answer goes back, so no eviction can take it between this answer and the caller's next hold. A resolve that fails holds nothing. Two callers after one missing digest fetch it once: the second waits for the first and then finds it cached. A cached entry is checked against the caller's credentials. A tree that is incomplete, or was unpacked for another platform, is fetched again.
    pub fn resolve_with(&self, reference: &str, auths: &[String], fresh: Duration) -> Lookup {
        if !is_image_ref(reference) || reference.contains("..") {
            return Lookup::failed(unusable(format!(
                "{:?} is not an image reference",
                logged(reference)
            )));
        }
        let deadline = Instant::now() + RESOLVE_DEADLINE;
        let digest = match self.digest_for(reference, fresh, auths, deadline) {
            Ok(digest) => digest,
            Err(e) => return Lookup::failed(e),
        };
        let repo = repository(reference);
        let pinned = format!("{repo}@{digest}");
        let entry = self.digest_entry(&digest);
        let gate = self.fetch_gate(&digest);
        let _fetching = match gate.try_lock() {
            Ok(held) => held,
            Err(TryLockError::Poisoned(held)) => held.into_inner(),
            Err(TryLockError::WouldBlock) => {
                #[cfg(test)]
                self.gate_waits.fetch_add(1, Ordering::Relaxed);
                locked(&gate)
            }
        };
        let cached = match self.cached(&entry) {
            Ok(cached) => cached,
            Err(e) => {
                return Lookup::failed(e.context(format!("reading the cached launch of {digest}")))
            }
        };
        let incomplete = cached.is_none();
        if let Some((launch, origin)) = cached {
            match self.may_reuse(repo, &digest, &origin, auths, deadline) {
                Ok(Reuse::Granted) => {
                    self.hold_one(&digest);
                    return Lookup {
                        resolved: Ok(Resolved { digest, launch }),
                        fetched: None,
                        unreachable: false,
                    };
                }
                Ok(Reuse::Unproven) => {}
                Err(e) => return Lookup::failed(e),
            }
        }
        if incomplete && entry.is_dir() {
            if let Ok(size) = cache::dir_size(&entry) {
                if let Some(weighed) = locked(&self.memory).entries.get_mut(&entry) {
                    weighed.size = size;
                }
            }
        }
        if self.config.crane.is_empty() {
            return Lookup::failed(unusable(format!(
                "{} is not cached, and this cache has no crane to fetch it with",
                logged(reference)
            )));
        }
        let slot = match self.fetch_slot(deadline) {
            Ok(slot) => slot,
            Err(why) => {
                tracing::warn!(
                    image = pinned.as_str(),
                    why,
                    "image cache: refusing to fetch"
                );
                return Lookup::failed(cache_full(format!(
                    "{why}, so {pinned} cannot be fetched there now"
                )));
            }
        };
        let started = Instant::now();
        let prepared = match self.prepare(&pinned, auths, deadline) {
            Ok(prepared) => prepared,
            Err(e) => {
                return Lookup {
                    resolved: Err(e),
                    fetched: Some(Fetched {
                        ms: elapsed_ms(started),
                        ..Fetched::default()
                    }),
                    unreachable: false,
                }
            }
        };
        let (need, estimate) = prepared
            .unpacked
            .map(|(need, estimate)| (need.max(UNPACK_MIN), estimate.max(UNPACK_MIN)))
            .unwrap_or_default();
        let mut room = Trim::default();
        let reserved = match self.reserve(need, deadline, &mut room) {
            Ok(reserved) => reserved,
            Err(e) => return Lookup::failed(e),
        };
        let mut fetched = self.fetch(
            &pinned,
            &entry,
            &digest,
            &prepared,
            reserved.bytes,
            deadline,
        );
        let left = reserved.bytes;
        drop(reserved);
        if need == 0
            && self.unknown_size_cap().is_some_and(|cap| left < cap)
            && fetched.as_ref().is_err_and(|e| e.is::<fetch::OverCap>())
        {
            fetched = Err(cache_full(format!(
                "{pinned} has no size the image cache could read, and it unpacks to more than the {left} bytes the node's image cache had left for it, less than the half of its {} bytes budget an image of no known size may take",
                self.config.budget
            )));
        }
        if estimate > need && fetched.as_ref().is_err_and(|e| e.is::<fetch::OverCap>()) {
            tracing::warn!(
                image = pinned.as_str(),
                need,
                estimate,
                "image unpacked past its gzip trailers, fetching it again at the estimate"
            );
            fetched = self
                .reserve(estimate, deadline, &mut room)
                .and_then(|_reserved| {
                    self.fetch(&pinned, &entry, &digest, &prepared, estimate, deadline)
                });
        }
        let mut report = Fetched {
            ms: elapsed_ms(started),
            ok: fetched.is_ok(),
            freed: room.freed,
            used: room.used,
        };
        drop(slot);
        let resolved = fetched.map(|launch| {
            self.hold_one(&digest);
            let trim = self.evict(Some(&entry));
            report.freed.extend(trim.freed);
            report.used = trim.used;
            Resolved { digest, launch }
        });
        Lookup {
            resolved,
            fetched: Some(report),
            unreachable: false,
        }
    }

    fn fetch_gate(&self, digest: &str) -> Arc<Mutex<()>> {
        let mut fetching = locked(&self.fetching);
        fetching.retain(|_, gate| Arc::strong_count(gate) > 1);
        fetching.entry(digest.to_string()).or_default().clone()
    }

    // UNIT_BOUNDARY_DESCRIPTION: a slot among FETCHES, waited for up to FETCH_WAIT and never past the deadline, as one of at most FETCH_WAITERS; once either runs out, why not. A free slot on entry is taken without checking the deadline so an idle cache lets the registry call report an image failure; a caller that had to wait checks the deadline before taking a slot, and a waiter whose wait ran out takes a slot that is free by then if its deadline has not passed.
    fn fetch_slot(&self, deadline: Instant) -> Result<FetchSlot<'_>, String> {
        let mut fetches = locked(&self.fetches);
        if fetches.0 < FETCHES {
            fetches.0 += 1;
            return Ok(FetchSlot(self));
        }
        if fetches.1 >= FETCH_WAITERS {
            return Err(format!(
                "the node's image cache is fetching {FETCHES} images, the most it fetches at once, and {FETCH_WAITERS} other fetches already wait for one of them to end"
            ));
        }
        let until = (Instant::now() + FETCH_WAIT).min(deadline);
        fetches.1 += 1;
        loop {
            let now = Instant::now();
            if now >= deadline {
                fetches.1 -= 1;
                return Err(
                    "the request's deadline passed before the image cache could start its fetch"
                        .to_string(),
                );
            }
            let Some(left) = until.checked_duration_since(now).filter(|d| !d.is_zero()) else {
                fetches.1 -= 1;
                return Err(format!(
                    "the node's image cache is fetching {FETCHES} images, the most it fetches at once, and no slot came free for this one while it waited"
                ));
            };
            fetches = self
                .fetch_ended
                .wait_timeout(fetches, left)
                .unwrap_or_else(|e| e.into_inner())
                .0;
            if Instant::now() < deadline && fetches.0 < FETCHES {
                *fetches = (fetches.0 + 1, fetches.1 - 1);
                return Ok(FetchSlot(self));
            }
        }
    }

    fn hold_one(&self, digest: &str) {
        locked(&self.memory)
            .holds
            .insert(digest.to_string(), Instant::now());
    }

    // UNIT_BOUNDARY_DESCRIPTION: the launch and origin of a complete tree this host can boot, or nothing (see cached_entry).
    fn cached(&self, entry: &Path) -> anyhow::Result<Option<(ImageLaunch, Origin)>> {
        cached_entry(entry)
    }

    // UNIT_BOUNDARY_DESCRIPTION: a cache hit is a boot the registry never saw, so an entry that is not known to be public is served only after a registry still gives it to the caller where it came from: an anonymous read of one of its origin repositories first, which marks it public, then each of the caller's credentials against each origin in turn. The repository the caller names is never what is asked, because anyone can name any digest under a registry of their own that answers every read. A caller whose repository is not an origin and whose credentials read none is unproven rather than refused, and fetches the digest itself. It fails closed: a registry that cannot be reached refuses the boot. What is known to be public is kept in memory only, so after a restart every entry is checked once again, and for `public_fresh`: a proof is asked about again after that, and a registry that cannot answer keeps it for `public_grace` more before the boot is judged as one of an image nothing is known about. A boot the registry granted is remembered per digest and credential, and an anonymous read that failed per digest, each for `ref_fresh`: a fleet of creates on one private image then asks the registry once. A failed anonymous read only moves that read after the caller's credentials; it is never what refuses a boot, since a read that timed out reads the same as one refused, and a public image must still boot for a caller with no credential; and a revoked pull secret still boots a tree it was granted for that long, as a tag boots what it last resolved to.
    fn may_reuse(
        &self,
        caller_repo: &str,
        digest: &str,
        origin: &Origin,
        auths: &[String],
        deadline: Instant,
    ) -> anyhow::Result<Reuse> {
        let proven = locked(&self.memory).public.get(digest).copied();
        if proven.is_some_and(|at| at.elapsed() < self.config.public_fresh) {
            return Ok(Reuse::Granted);
        }
        let fresh = self.config.ref_fresh;
        let keys: Vec<(String, String)> = auths
            .iter()
            .map(|auth| {
                (
                    digest.to_string(),
                    hex::encode(Sha256::digest(auth.as_bytes())),
                )
            })
            .collect();
        let known_private = {
            let mut memory = locked(&self.memory);
            memory.granted.retain(|_, at| at.elapsed() < fresh);
            memory.private.retain(|_, at| at.elapsed() < fresh);
            if keys.iter().any(|key| memory.granted.contains_key(key)) {
                return Ok(Reuse::Granted);
            }
            memory.private.contains_key(digest)
        };
        let crane = &self.config.crane;
        let lifetime = &self.config.lifetime;
        let named = format!("{caller_repo}@{digest}");
        if crane.is_empty() {
            return Err(unusable(format!(
                "{named} is cached, and this cache has no crane to check the caller may read it"
            )));
        }
        let origins: Vec<String> = origin
            .repositories
            .iter()
            .map(|repo| format!("{repo}@{digest}"))
            .collect();
        let anonymous = || {
            let public = origins
                .iter()
                .any(|at| fetch::readable(crane, at, ANONYMOUS, deadline, lifetime));
            let mut memory = locked(&self.memory);
            if public {
                memory.public.insert(digest.to_string(), Instant::now());
            } else {
                memory.private.insert(digest.to_string(), Instant::now());
            }
            public
        };
        // UNIT_BOUNDARY_DESCRIPTION: a stale public proof is asked about again even where a failed read marked the digest private, since that mark says a read failed and not that the image is private.
        if (proven.is_some() || !known_private) && anonymous() {
            return Ok(Reuse::Granted);
        }
        if let Some(at) = proven {
            if at.elapsed() < self.config.public_fresh + self.config.public_grace {
                return Ok(Reuse::Granted);
            }
            locked(&self.memory).public.remove(digest);
        }
        if let Some(key) = auths.iter().zip(keys).find_map(|(auth, key)| {
            origins
                .iter()
                .any(|at| fetch::readable(crane, at, auth, deadline, lifetime))
                .then_some(key)
        }) {
            locked(&self.memory).granted.insert(key, Instant::now());
            return Ok(Reuse::Granted);
        }
        if proven.is_none() && known_private && anonymous() {
            return Ok(Reuse::Granted);
        }
        if origin.repositories.contains(caller_repo) {
            return Err(unusable(format!(
                "{named} is cached from a private registry, and this machine's pull credentials cannot read its manifest"
            )));
        }
        Ok(Reuse::Unproven)
    }

    fn prepare(
        &self,
        reference: &str,
        auths: &[String],
        deadline: Instant,
    ) -> anyhow::Result<Prepared> {
        let crane = &self.config.crane;
        let lifetime = &self.config.lifetime;
        let started = Instant::now();
        let (config, auth) = fetch::read_config(crane, reference, auths, deadline, lifetime)
            .inspect_err(|_| {
                tracing::warn!(
                    image = reference,
                    duration_ms = elapsed_ms(started),
                    "image config fetch failed"
                );
            })?;
        let launch = launch_from_config(&config)
            .map_err(|e| unusable(format!("reading the config of {reference}: {e:#}")))?;
        let unpacked = fetch::unpacked_size(crane, reference, &auth, deadline, lifetime);
        Ok(Prepared {
            launch,
            auth,
            unpacked,
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: what statvfs reports of the cache's filesystem — its bytes free, its size, and its inodes — with the share of its bytes a fetch must leave free, or a refusal when it cannot be asked while there is a share to keep: a filesystem that answers nothing cannot show that it has that share of its inodes free, so no fetch is admitted on it, and the refusal is one the caller retries as it does any other lack of room. With no share to keep there is no inode question to refuse on, and only a snapshot that cannot be read leaves the bytes unchecked: one that answers still bounds the fetch by the room it reports. It is the one snapshot a fetch reads both shortages from. An evicted tree still being deleted is not in the free figure until it is gone: statvfs already reports the part of it that is gone, so adding all of it again would lend the same bytes twice. Its ceiling: a fetch under way counts at its whole reservation against this, though what it has written is already out of the free figure, so near the reserve a fetch is refused up to that much early; tracking how far each unpack has got would remove it.
    fn disk(&self) -> anyhow::Result<Option<(fetch::Space, u64)>> {
        let Some(space) = fetch::disk_space(&self.config.dir) else {
            if self.config.min_free_percent == 0 {
                return Ok(None);
            }
            tracing::warn!(
                min_free_percent = self.config.min_free_percent,
                "image cache: refusing to fetch, the filesystem could not be asked about its room"
            );
            return Err(cache_full(format!(
                "the filesystem holding the image cache could not be asked how much room it has, so it could not be verified that at least {}% of its inodes were free at admission, and nothing is admitted until it answers",
                self.config.min_free_percent
            )));
        };
        Ok(Some((
            space,
            space
                .size
                .div_ceil(100)
                .saturating_mul(self.config.min_free_percent),
        )))
    }

    // UNIT_BOUNDARY_DESCRIPTION: evicts before a fetch, so the tree it unpacks fits the budget, the ceiling and the filesystem: unheld entries go, oldest first, until the cache is inside what its budget and the ceiling leave, and until the filesystem has `need` to spare past its reserve and the fetches under way, counting trees still being deleted as gone; a disk already under its reserve is short of the gap too. Those targets are worked out once, before anything is deleted: the trees are weighed first, so what the cache holds is the figure the target moves from, and only then are the bytes a deletion has not yet given back and the filesystem's own snapshot read, so needing room is planned against the node as it is now and one pass takes what all of the targets need rather than one and then another. A fetch that still does not fit is refused by admit. A pass that saw a deletion finish reads the filesystem again rather than refusing, since the inodes it freed are in neither figure the pass took. A cache with no budget evicts nothing, here as everywhere. The entry being fetched is never taken, since the resolve holds its gate. A filesystem short of inodes refuses the fetch before anything is deleted for room that fetch may not get.
    fn make_room(&self, need: u64) -> anyhow::Result<Trim> {
        if self.config.budget <= 0 {
            return Ok(Trim::default());
        }
        let in_flight = locked(&self.memory).in_flight;
        let mut budget = self.config.budget.saturating_sub_unsigned(need);
        if let Some(ceiling) = self.config.fetch_ceiling {
            let under = ceiling.saturating_sub(need).saturating_sub(in_flight);
            budget = budget.min(i64::try_from(under).unwrap_or(i64::MAX));
        }
        self.measure()?;
        let used = self.used();
        let deleting = self.reclaiming.load(Ordering::Relaxed);
        let space = self.disk()?;
        if let Some((space, _)) = space {
            self.check_inodes(&space)?;
        }
        let short = space.and_then(|(space, reserve)| {
            reserve
                .saturating_add(in_flight)
                .saturating_add(need)
                .checked_sub(space.free.saturating_add(deleting))
        });
        if let Some(short) = short {
            budget = budget.min(used.saturating_sub(short).max(1) as i64);
        }
        Ok(self.evict_to(None, budget.max(1)))
    }

    // UNIT_BOUNDARY_DESCRIPTION: refuses a fetch while fewer than `min_free_percent` of the filesystem's inodes are free, where it counts them: the share has to be there at admission, and it is a lack of capacity, since nothing the cache evicts is chosen for its inodes. It is a threshold and not a reserve of one: the inodes a fetch's own unpack will take are not kept back for it, and that unpack may leave the filesystem under the share.
    fn check_inodes(&self, space: &fetch::Space) -> anyhow::Result<()> {
        let Some((free, total)) = space.inodes else {
            return Ok(());
        };
        let percent = u128::from(self.config.min_free_percent);
        if u128::from(free) * 100 >= percent * u128::from(total) {
            return Ok(());
        }
        tracing::warn!(
            free,
            total,
            min_free_percent = self.config.min_free_percent,
            "image cache: refusing to fetch, fewer inodes are free than a fetch needs to start"
        );
        Err(cache_full(format!(
            "the filesystem holding the image cache has {free} of its {total} inodes free, and a fetch is admitted only while at least {}% of them are free; nothing the cache evicts is chosen for its inodes",
            self.config.min_free_percent
        )))
    }

    // UNIT_BOUNDARY_DESCRIPTION: makes room for a fetch and admits it, and does both again while the last pass evicted something or an evicted tree was being deleted at any point of it, until the resolve's deadline: another fetch admitted between this one's eviction and its admission can leave it short of room that evicting more would give, and an evicted tree counts as free only once its delete is done. A fetch of unknown size (`need` 0) makes room for the half of the budget it may take, and is refused as an image this cache cannot serve, before anything is evicted, when that half is under the least an unpack is taken to stream: no eviction could make such an image fit. It is refused only once nothing more can be evicted and no deletion is pending, and a refusal read before any eviction, such as a filesystem short of inodes, waits a pending deletion out the same way rather than starting one. A pending deletion is counted, not measured in bytes, because deleting a tree can free inodes without freeing a block.
    fn reserve(
        &self,
        need: u64,
        deadline: Instant,
        trim: &mut Trim,
    ) -> anyhow::Result<Reservation<'_>> {
        if need == 0 {
            if let Some(cap) = self.unknown_size_cap().filter(|cap| *cap < UNPACK_MIN) {
                tracing::warn!(
                    cap,
                    budget = self.config.budget,
                    "image cache: refusing to fetch an image of no known size, its share of the budget is under the least an unpack is taken to stream"
                );
                return Err(unusable(format!(
                    "the image cache's budget of {} bytes leaves {cap} for an image whose size could not be read, less than the {UNPACK_MIN} bytes an unpack of one is taken to stream, so this cache cannot serve it",
                    self.config.budget
                )));
            }
        }
        let room_for = match need {
            0 => self.unknown_size_cap().unwrap_or_default(),
            need => need,
        };
        loop {
            let deleted = self.deleted.load(Ordering::Relaxed);
            let deleting = self.deletions.load(Ordering::Relaxed) > 0;
            #[cfg(test)]
            if let Some(hook) = locked(&self.at_pass).take() {
                hook();
            }
            let mut evicted = false;
            let refused = match self.make_room(room_for) {
                Ok(more) => {
                    evicted = !more.freed.is_empty();
                    trim.freed.extend(more.freed);
                    trim.used = more.used;
                    match self.admit(need) {
                        Ok(reserved) => return Ok(reserved),
                        Err(refused) => refused,
                    }
                }
                Err(refused) => refused,
            };
            let deleting = deleting || self.deletions.load(Ordering::Relaxed) > 0;
            let deleted = deleted != self.deleted.load(Ordering::Relaxed);
            if !(evicted || deleting || deleted) || Instant::now() >= deadline {
                return Err(refused);
            }
            if deleting {
                std::thread::sleep(Duration::from_millis(50));
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the most an image whose size could not be read may take: half the budget, when the cache has one. An image past it is refused, and so is one whose half is under UNPACK_MIN, rather than unpacked unbounded or with its cap rounded above what the budget leaves.
    fn unknown_size_cap(&self) -> Option<u64> {
        let budget = u64::try_from(self.config.budget).ok().filter(|b| *b > 0)?;
        Some(budget / 2)
    }

    // UNIT_BOUNDARY_DESCRIPTION: admits one fetch of a tree taken to unpack to `need` bytes, counted with every fetch already under way at what it reserved. A `need` of zero is an image whose size could not be read: it reserves what is left, under half the budget, the ceiling and the disk's reserve, and is capped at that, so it fails as too large rather than pass either bound, and is refused only when less than UNPACK_MIN is left. The filesystem must keep `min_free_percent` of itself free after all of them, and that share is reserved for the bytes: the kubelet evicts pods once the node's disk passes its own threshold, and evicting them frees nothing the cache wrote. A fetch is refused while fewer than that share of the filesystem's inodes are free too, where it counts them, and that is a check rather than a reserve: an unpack may spend those inodes, since what it will take is not known before it runs, and an inode shortage evicts nothing, as no tree is weighed in inodes. A node cache must stay under its ceiling with all of them, the new tree included. The three checks and the reservation are made under one lock and from one snapshot of the filesystem, so fetches that start together cannot each be admitted on the same room. Only a cache whose every other tree is held, or a tree larger than what the held ones leave, fails the ceiling, so that refusal is logged as an error for the operator. What this reserves is released when the returned reservation is dropped, once the entry is weighed in or the fetch has failed.
    fn admit(&self, need: u64) -> anyhow::Result<Reservation<'_>> {
        self.measure()?;
        let mut memory = locked(&self.memory);
        let in_flight = memory.in_flight;
        let used: u64 = memory.entries.values().map(|e| e.size).sum();
        let space = self.disk()?;
        let room = space
            .map(|(space, reserve)| space.free.saturating_sub(reserve).saturating_sub(in_flight));
        if let Some((space, _)) = space {
            self.check_inodes(&space)?;
        }
        let need = match need {
            0 => [
                self.unknown_size_cap(),
                room,
                self.config
                    .fetch_ceiling
                    .map(|ceiling| ceiling.saturating_sub(used).saturating_sub(in_flight)),
            ]
            .into_iter()
            .flatten()
            .min()
            .map_or(0, |left| left.max(UNPACK_MIN)),
            need => need,
        };
        if let Some(room) = room {
            if room < need {
                tracing::warn!(
                    need,
                    room,
                    in_flight,
                    min_free_percent = self.config.min_free_percent,
                    "image cache: refusing to fetch, the filesystem would be left with less than its reserve free"
                );
                return Err(cache_full(format!(
                    "the image needs about {need} bytes unpacked, and the filesystem holding the image cache has {room} to spare once it keeps {}% of itself free and counts the {in_flight} bytes other fetches have reserved",
                    self.config.min_free_percent
                )));
            }
        }
        if let Some(ceiling) = self.config.fetch_ceiling {
            if used.saturating_add(in_flight).saturating_add(need) > ceiling {
                tracing::error!(
                    bytes = used,
                    in_flight,
                    need,
                    budget = self.config.budget,
                    ceiling,
                    "image cache: refusing to fetch, the image would take the cache past its ceiling and every tree left in it is held"
                );
                return Err(cache_full(format!(
                    "the image needs about {need} bytes unpacked, and the node's image cache holds {used} bytes that running machines or the preload hold and is fetching {in_flight} more; with this image it would pass its ceiling of {ceiling} bytes, half again its budget of {}, so the image cannot be fetched there now",
                    self.config.budget
                )));
            }
        }
        memory.in_flight = in_flight.saturating_add(need);
        Ok(Reservation {
            cache: self,
            bytes: need,
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: fetches an image into the entry `cached` and unpacks it. `reference` names a digest, so the tree is the image that digest names even if a tag moves while the fetch runs. What the image says to run and where it came from are written beside the tree, and the launch record's presence is what marks the entry complete. The tree is not flushed: a flush of each file is one call per file, and one of the whole filesystem stalls every machine disk on it. Its origin names the boot it was written in instead, so a host crash before the kernel wrote it out leaves an entry the next boot fetches again rather than serves. The layers come with the credential that read the config. An entry fetched anonymously, or one an anonymous read also reaches, is public: any caller may boot it. What the unpacked tree weighs in blocks is what the cache charges for it from here on, and it is not set against what admission reserved: that was the stream it unpacked, so a tree of small files can finish above the ceiling.
    fn fetch(
        &self,
        reference: &str,
        cached: &Path,
        digest: &str,
        prepared: &Prepared,
        need: u64,
        deadline: Instant,
    ) -> anyhow::Result<ImageLaunch> {
        let crane = &self.config.crane;
        let lifetime = &self.config.lifetime;
        let scratch = Scratch::new(&self.config.dir).map_err(|e| written(e, "a scratch tree"))?;
        let rootfs = scratch.path().join(ROOTFS_DIR);
        files::create_dir(&rootfs, 0o755).map_err(|e| written(e, "a scratch tree"))?;
        let cap = Some(need).filter(|n| *n > 0);
        let started = Instant::now();
        fetch::unpack(
            crane,
            reference,
            &rootfs,
            &prepared.auth,
            cap,
            deadline,
            lifetime,
        )?;
        files::write(
            &scratch.path().join(LAUNCH_FILE),
            &serde_json::to_vec(&prepared.launch)?,
            0o644,
        )
        .map_err(|e| written(e, "the launch record"))?;
        let boot = boot_id();
        let origin = Origin {
            platform: host_platform(),
            repositories: [repository(reference).to_string()].into(),
            unflushed: boot.clone(),
        };
        files::write(
            &scratch.path().join(ORIGIN_FILE),
            &serde_json::to_vec(&origin)?,
            0o644,
        )
        .map_err(|e| written(e, "the origin record"))?;
        let public = prepared.auth.is_empty()
            || prepared.auth == ANONYMOUS
            || fetch::readable(crane, reference, ANONYMOUS, deadline, lifetime);
        if boot.is_none() {
            sync_filesystem(scratch.path()).map_err(|e| written(e, "the unpacked tree"))?;
        }
        let size = cache::dir_size(scratch.path()).map_err(|e| {
            cache_full(format!(
                "the node's image cache could not weigh the tree it unpacked: {e}"
            ))
        })?;
        tracing::info!(
            image = reference,
            duration_ms = elapsed_ms(started),
            bytes = size,
            public,
            "image unpacked into the cache"
        );
        let installed = self.install(scratch, cached, &origin)?;
        let mut memory = locked(&self.memory);
        if boot.is_some() {
            memory.unflushed.push(cached.to_path_buf());
        }
        let weighed = Entry {
            path: cached.to_path_buf(),
            size,
            modified: SystemTime::now(),
        };
        if installed {
            memory.entries.insert(cached.to_path_buf(), weighed);
        } else {
            memory
                .entries
                .entry(cached.to_path_buf())
                .or_insert(weighed);
        }
        if public {
            memory.public.insert(digest.to_string(), Instant::now());
        }
        Ok(prepared.launch.clone())
    }

    // UNIT_BOUNDARY_DESCRIPTION: renames a finished scratch tree into place. The one writer holds the entry's fetch gate, so what is already there is one of three things. Nothing: the rename is the whole of it. A complete tree of this host's platform, which a caller that had to prove its access fetched again: that tree stays, the fetched copy is dropped, and the caller's repository joins its origins. Anything else — a tree with no launch record, or one unpacked for another platform — is one no machine on this host can be booting, so it is moved aside whole and deleted, and the rename is tried again. A stale tree is never left in place to be served as the new one. It says whether the tree under the entry is the fetched copy, which the caller weighs in, or the one that was already there, whose weight is the one to keep: a caller that proved its access elsewhere gets its repository joined to that tree, and the copy it unpacked is dropped.
    fn install(&self, scratch: Scratch, entry: &Path, origin: &Origin) -> anyhow::Result<bool> {
        for _ in 0..2 {
            match fs::rename(scratch.path(), entry) {
                Ok(()) => {
                    sync_dir(&self.config.dir).map_err(|e| written(e, "the cache directory"))?;
                    return Ok(true);
                }
                Err(e) if matches!(e.raw_os_error(), Some(libc::EEXIST | libc::ENOTEMPTY)) => {}
                Err(e) => return Err(written(e, "the new entry")),
            }
            match self.cached(entry)? {
                Some((_, existing)) => {
                    return self.add_origins(entry, existing, origin).map(|()| false)
                }
                None => {
                    tracing::warn!(entry = %entry.display(), "image cache: replacing a tree that is incomplete or of another platform");
                    let aside = self
                        .discard(entry)
                        .map_err(|e| written(e, "a stale entry"))?;
                    sync_dir(&self.config.dir).map_err(|e| written(e, "a stale entry"))?;
                    drop(aside);
                }
            }
        }
        Err(anyhow::anyhow!(
            "{} could not be put in place: the directory kept one there",
            entry.display()
        ))
    }

    fn add_origins(&self, entry: &Path, existing: Origin, fetched: &Origin) -> anyhow::Result<()> {
        let mut merged = existing.clone();
        merged
            .repositories
            .extend(fetched.repositories.iter().cloned());
        if merged == existing {
            return Ok(());
        }
        let next = entry.join(format!("{ORIGIN_FILE}.new"));
        files::write(&next, &serde_json::to_vec(&merged)?, 0o644)
            .map_err(|e| written(e, "the origin record"))?;
        fs::rename(&next, entry.join(ORIGIN_FILE)).map_err(|e| written(e, "the origin record"))?;
        sync_dir(entry).map_err(|e| written(e, "the origin record"))?;
        Ok(())
    }

    // UNIT_BOUNDARY_DESCRIPTION: takes an entry out of the cache in one step: it is renamed to a scratch name, which no lookup matches, and the scratch that comes back deletes the tree when it is dropped. A writer killed while deleting leaves a scratch tree, reclaimed when the cache is next opened — never a half-deleted tree under the entry's own name, which would be served as complete. An entry already gone gives nothing. The rename is not flushed here: a caller flushes it where it does not hold the lock a hold waits on.
    fn discard(&self, entry: &Path) -> io::Result<Option<Scratch>> {
        let aside = Scratch::new(&self.config.dir)?;
        match fs::rename(entry, aside.path()) {
            Ok(()) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e),
        }
        Ok(Some(aside))
    }

    // UNIT_BOUNDARY_DESCRIPTION: flushes the filesystem once, as the writer closes, and then records every tree unpacked since opening as flushed, so a host that reboots cleanly keeps them. The flush stalls the machine disks on the same filesystem once per writer, not once per fetch. A writer that dies without closing leaves its trees to be fetched again only if the host crashed too. Its ceiling: after a host crash, every image fetched since the writer last closed is fetched again; a periodic flush pass would bound that.
    pub fn flush(&self) {
        let unflushed = std::mem::take(&mut locked(&self.memory).unflushed);
        if unflushed.is_empty() {
            return;
        }
        if let Err(e) = sync_filesystem(&self.config.dir) {
            tracing::warn!(error = %e, "image cache: flushing the cache's filesystem");
            return;
        }
        for entry in unflushed.iter().filter(|entry| entry.is_dir()) {
            let flushed = read_origin(entry).and_then(|origin| {
                let origin = Origin {
                    unflushed: None,
                    ..origin
                };
                Ok(files::write(
                    &entry.join(ORIGIN_FILE),
                    &serde_json::to_vec(&origin)?,
                    0o644,
                )?)
            });
            if let Err(e) = flushed {
                tracing::warn!(entry = %entry.display(), error = %format!("{e:#}"), "image cache: recording a tree as flushed");
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: holds each digest for another HOLD_LEASE. A hold only ever extends: a caller cannot drop what another holds, so a runner that sends a short list, or a wrong one, never frees a tree another owner's machine runs from. Only a digest whose tree is on disk, `rootfs` and all, is held, and a call naming more than HOLDS_PER_CALL is refused whole, so what callers can make the service remember is bounded by what the directory holds. The trees are read, and every digest found stamped with one time taken after the last read, under the memory lock an eviction renames a tree away under: a hold is never recorded for a tree being retired, and one is never stamped with the moment before a read that outlasted its lease. A call naming a digest whose tree is gone holds the rest and fails, since that machine's image has to be resolved again before it is safe.
    pub fn hold(&self, digests: &BTreeSet<String>) -> anyhow::Result<()> {
        anyhow::ensure!(
            digests.len() <= HOLDS_PER_CALL,
            "a hold names {} digests, more than the {HOLDS_PER_CALL} one call may",
            digests.len()
        );
        #[cfg(test)]
        {
            if let Some(hook) = &*locked(&self.at_hold) {
                hook();
            }
        }
        let mut memory = locked(&self.memory);
        let mut present = Vec::new();
        let mut gone = Vec::new();
        for digest in digests {
            if cache::is_digest(digest) && self.digest_entry(digest).join(ROOTFS_DIR).is_dir() {
                present.push(digest);
            } else {
                gone.push(logged(digest));
            }
        }
        let now = Instant::now();
        for digest in present {
            memory.holds.insert(digest.clone(), now);
        }
        anyhow::ensure!(
            gone.is_empty(),
            "the image cache holds no tree of {}",
            gone.join(", ")
        );
        Ok(())
    }

    // UNIT_BOUNDARY_DESCRIPTION: what eviction must spare: every hold still inside its lease, and the digest each pin last resolved to. Lapsed holds are forgotten here.
    fn held(&self, memory: &mut Memory) -> BTreeSet<PathBuf> {
        let lease = self.config.hold_lease;
        memory.holds.retain(|_, at| at.elapsed() < lease);
        let mut held: BTreeSet<PathBuf> =
            memory.holds.keys().map(|d| self.digest_entry(d)).collect();
        for pin in &self.config.pins {
            let digest = pinned_digest(pin)
                .map(str::to_string)
                .or_else(|| memory.refs.get(pin).map(|(digest, _)| digest.clone()));
            if let Some(digest) = digest {
                held.insert(self.digest_entry(&digest));
            }
        }
        held
    }

    // UNIT_BOUNDARY_DESCRIPTION: what the pins resolved so far weigh, once each has its tree in the directory, and whether that is more than the budget. A pin is spared from eviction for as long as the cache is open, so a budget below their total is one no pass can end inside: the trees stay, and the cache takes more of the node's disk on every deploy that moves a pin. Says so once per figure; the figure is forgotten by a whole pass that ends inside the budget, not by a prefix of one, since every pass starts again at the first pin.
    fn pins_outweigh_budget(&self, pinned: &HashSet<String>) -> bool {
        if self.config.budget <= 0 {
            return false;
        }
        let _ = self.measure();
        let bytes: u64 = {
            let memory = locked(&self.memory);
            pinned
                .iter()
                .filter_map(|digest| memory.entries.get(&self.digest_entry(digest)))
                .map(|entry| entry.size)
                .sum()
        };
        if bytes <= self.config.budget as u64 {
            return false;
        }
        self.say_pins_over_budget(bytes);
        true
    }

    // UNIT_BOUNDARY_DESCRIPTION: says the over-budget figure the first time it is given and not again, so a pass that ends at the same figure as the last one says nothing. Returns whether it said it.
    fn say_pins_over_budget(&self, bytes: u64) -> bool {
        let mut memory = locked(&self.memory);
        if memory.pins_over_budget == Some((bytes, self.config.budget)) {
            return false;
        }
        memory.pins_over_budget = Some((bytes, self.config.budget));
        tracing::error!(
            bytes,
            budget = self.config.budget,
            "image cache: the pinned images alone are larger than the budget, so no pass can end inside it; raise virtualization.imageCache.budget above the pinned set"
        );
        true
    }

    // UNIT_BOUNDARY_DESCRIPTION: forgets the figure the over-budget report last gave, so a pass that ends inside the budget lets a later one say it again. Only a complete pass may call this: a pass that stopped at the first pin it could not hold weighed a prefix of the pins, not their total.
    fn forget_pins_over_budget(&self) {
        locked(&self.memory).pins_over_budget = None;
    }

    // UNIT_BOUNDARY_DESCRIPTION: what a complete pass leaves behind: the remembered figure goes only when every pin the pass resolved fits inside the budget. A pass can complete while the cache is over it — a pin waiting out its fetch retry is skipped, and its tree is still on disk — so what fits is weighed over every pin the pass resolved, not over the ones it happened to weigh on the way through.
    fn forget_if_pins_fit(&self, pinned: &HashSet<String>) {
        if !self.pins_outweigh_budget(pinned) {
            self.forget_pins_over_budget();
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: weighs every entry already in the directory, once, the first time the cache needs its size. The trees are walked outside the memory lock, so a hold or a resolve never waits on the walk; an entry written since opening was weighed as it was written and keeps that weight. A tree whose walk fails leaves the scan incomplete and is not recorded as weighed at nothing: the caller gets the error and the next call walks the trees again. The walk is tried twice because an eviction renames a tree away while it runs, which that walk reads as a tree it cannot weigh; a second failure is the answer.
    fn measure(&self) -> anyhow::Result<()> {
        if locked(&self.memory).measured {
            return Ok(());
        }
        let _measuring = locked(&self.measuring);
        if locked(&self.memory).measured {
            return Ok(());
        }
        let found = cache::entries(&self.config.dir)
            .or_else(|_| cache::entries(&self.config.dir))
            .map_err(|e| {
                cache_full(format!(
                    "the node's image cache could not weigh the trees it holds: {e}"
                ))
            })?;
        let mut memory = locked(&self.memory);
        for entry in found {
            memory.entries.entry(entry.path.clone()).or_insert(entry);
        }
        memory.measured = true;
        Ok(())
    }

    fn used(&self) -> u64 {
        let _ = self.measure();
        locked(&self.memory).entries.values().map(|e| e.size).sum()
    }

    // UNIT_BOUNDARY_DESCRIPTION: trims the cache to its budget, oldest write first, sparing what is held. The victims are chosen under the memory lock from the weights kept there, and deleted outside it. Nothing is evicted during the grace after opening, while runners have not yet named what they hold again. Goes over budget rather than free an image something is running from.
    pub fn evict(&self, keep: Option<&Path>) -> Trim {
        self.evict_to(keep, self.config.budget)
    }

    fn evict_to(&self, keep: Option<&Path>, budget: i64) -> Trim {
        let _ = self.measure();
        let mut trim = Trim::default();
        let chosen = {
            let mut memory = locked(&self.memory);
            if self.opened.elapsed() < self.config.hold_grace {
                Vec::new()
            } else {
                let held = self.held(&mut memory);
                let all = memory.entries.values().cloned().collect();
                cache::choose(all, keep, budget, &held)
            }
        };
        for victim in chosen {
            if !self.remove(&victim) {
                continue;
            }
            tracing::info!(
                image = %victim.path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                bytes = victim.size,
                "image cache: evicted an image to stay inside the budget"
            );
            trim.freed.push(victim.size);
        }
        if self.config.budget > 0 {
            let used = self.used();
            trim.used = Some(used);
            if used > self.config.budget as u64 {
                tracing::warn!(
                    bytes = used,
                    budget = self.config.budget,
                    "image cache: over its stated budget, and every image left is one a machine is running from or a pin"
                );
            }
        }
        trim
    }

    // UNIT_BOUNDARY_DESCRIPTION: takes one chosen entry out of the cache, with the entry's fetch gate taken so no resolve reads the tree while it goes. A resolve of the digest that comes after waits on the gate, then finds the entry gone and fetches it again. An entry a resolve is reading now, or one held since it was chosen, is passed over: a resolve holds its digest before it lets go of the gate, so a hold is either seen here or its resolve still has the gate. The check, the rename, its bookkeeping and the victim's size counted as being reclaimed all happen under the memory lock a hold is recorded under, so a hold that arrives midway reads the tree as gone instead of pinning one being retired, and no fetch between the rename and the delete fails to see either the tree or its pending deletion. That rename is flushed once the lock is let go, so a hold waits out no fsync. The tree is renamed away under the gate and deleted after it is let go, on a thread of its own, so the resolve or pass that chose it does not wait out a delete of every file of an image; until it is gone, eviction counts its size as free so it does not evict again for the same room, and admission waits for it. An entry that cannot be renamed away stays, whole, and is counted as it was.
    fn remove(&self, victim: &Entry) -> bool {
        let Some(digest) = entry_digest(&victim.path) else {
            return false;
        };
        let gate = self.fetch_gate(&digest);
        let Ok(resolving) = gate.try_lock() else {
            return false;
        };
        let aside = {
            let mut memory = locked(&self.memory);
            if self.held(&mut memory).contains(&victim.path) {
                return false;
            }
            #[cfg(test)]
            {
                if let Some(hook) = &*locked(&self.retiring) {
                    hook();
                }
            }
            let aside = match self.discard(&victim.path) {
                Ok(aside) => aside,
                Err(e) => {
                    tracing::warn!(image = %digest, error = %e, "image cache: evicting an image");
                    return false;
                }
            };
            memory.entries.remove(&victim.path);
            memory.public.remove(&digest);
            memory.private.remove(&digest);
            memory.granted.retain(|(granted, _), _| *granted != digest);
            if aside.is_some() {
                self.reclaiming.fetch_add(victim.size, Ordering::Relaxed);
                self.deletions.fetch_add(1, Ordering::Relaxed);
            }
            aside
        };
        drop(resolving);
        if aside.is_some() {
            if let Err(e) = sync_dir(&self.config.dir) {
                tracing::warn!(image = %digest, error = %e, "image cache: flushing an evicted entry");
            }
        }
        if let Some(aside) = aside {
            let reclaiming = self.reclaiming.clone();
            let deletions = self.deletions.clone();
            let deleted = self.deleted.clone();
            let size = victim.size;
            std::thread::spawn(move || {
                drop(aside);
                reclaiming.fetch_sub(size, Ordering::Relaxed);
                deletions.fetch_sub(1, Ordering::Relaxed);
                deleted.fetch_add(1, Ordering::Relaxed);
            });
        }
        true
    }

    // UNIT_BOUNDARY_DESCRIPTION: one preload pass over the pins. Each tag is resolved again on every pass, so a tag that moved is fetched under its new digest and the pin moves with it; the old digest's tree is then held only by the machines still running it. The pass stops as soon as the pins it has are larger than the budget, because a pin cannot be evicted and fetching the rest would only take more of the node's disk; the service says so and names the value that fixes it. A pass that stops that way retires nothing: a pin it never reached keeps the retry wait its own last fetch earned, and the reported figure stays remembered. A digest whose fetch failed is not fetched again until its retry wait is over; a fetch refused before it started, for lack of room, waits for nothing, since it downloaded nothing; the wait belongs to the digest, so a tag that moves to a fixed image is fetched on the next pass. The directory is trimmed every pass, not only after a fetch, because the cache outlives every runner that fetched into it.
    pub fn preload(&self, auths: &[String]) {
        let mut pinned = HashSet::new();
        let mut stopped = false;
        for reference in &self.config.pins {
            if self.config.lifetime.is_cancelled() {
                return;
            }
            let deadline = Instant::now() + RESOLVE_DEADLINE;
            let digest = if is_image_ref(reference) && !reference.contains("..") {
                self.digest_for(reference, Duration::ZERO, auths, deadline)
            } else {
                Err(unusable("not an image reference".to_string()))
            };
            let digest = match digest {
                Ok(digest) => digest,
                Err(e) => {
                    tracing::warn!(image = %logged(reference), error = %format!("{e:#}"), "image cache: preloading an image this install ships");
                    continue;
                }
            };
            pinned.insert(digest.clone());
            if let Some((failures, at)) = locked(&self.memory).preload_failures.get(&digest) {
                if at.elapsed() < preload_retry(*failures) {
                    continue;
                }
            }
            let lookup = self.resolve_with(reference, auths, Duration::MAX);
            let mut memory = locked(&self.memory);
            match lookup.resolved {
                Ok(_) => {
                    memory.preload_failures.remove(&digest);
                }
                Err(e) if lookup.fetched.is_none() => {
                    tracing::warn!(image = %logged(reference), error = %format!("{e:#}"), "image cache: preloading an image this install ships");
                }
                Err(e) => {
                    let failures = memory
                        .preload_failures
                        .get(&digest)
                        .map_or(1, |(n, _)| n + 1);
                    memory
                        .preload_failures
                        .insert(digest, (failures, Instant::now()));
                    tracing::warn!(image = %logged(reference), error = %format!("{e:#}"), failures, retry_s = preload_retry(failures).as_secs(), "image cache: preloading an image this install ships");
                }
            }
            drop(memory);
            if self.pins_outweigh_budget(&pinned) {
                stopped = true;
                break;
            }
        }
        if !stopped {
            self.forget_if_pins_fit(&pinned);
            locked(&self.memory)
                .preload_failures
                .retain(|digest, _| pinned.contains(digest));
        }
        self.evict(None);
    }
}

impl Images for ImageCache {
    fn resolve(&self, reference: &str, auths: &[String]) -> Lookup {
        self.resolve_with(reference, auths, self.config.ref_fresh)
    }

    fn hold(&self, digests: &BTreeSet<String>) -> anyhow::Result<()> {
        ImageCache::hold(self, digests)
    }

    fn flush(&self) {
        ImageCache::flush(self);
    }
}

fn logged(reference: &str) -> String {
    reference.replace(['\n', '\r'], " ")
}

// UNIT_BOUNDARY_DESCRIPTION: a write into the cache that failed. A full disk or an exhausted quota is a capacity problem, reported as the runner being out of room rather than as a boot to retry; anything else says what was being written.
fn written(e: io::Error, what: &str) -> anyhow::Error {
    if matches!(e.raw_os_error(), Some(libc::ENOSPC | libc::EDQUOT)) {
        return cache_full(format!(
            "the image cache ran out of disk writing {what}: {e}"
        ));
    }
    anyhow::anyhow!("writing {what} into the image cache: {e}")
}

// UNIT_BOUNDARY_DESCRIPTION: flushes the whole filesystem holding `path`: every file of every unpacked tree at once, which is one call where a sync of each file would be one per file. On Linux it reports a write the disk failed. Elsewhere there is no syncfs, and sync(2) flushes every filesystem and reports nothing, so a failed write is not caught there; only a runner on a developer's Mac builds that arm.
#[cfg(not(target_os = "linux"))]
fn sync_filesystem(path: &Path) -> io::Result<()> {
    fs::File::open(path)?;
    rustix::fs::sync();
    Ok(())
}

#[cfg(target_os = "linux")]
fn sync_filesystem(path: &Path) -> io::Result<()> {
    Ok(rustix::fs::syncfs(fs::File::open(path)?)?)
}

fn sync_dir(path: &Path) -> io::Result<()> {
    fs::File::open(path)?.sync_all()
}

// UNIT_BOUNDARY_DESCRIPTION: a running fetch's slot among FETCHES, given back when dropped, on every path out of a resolve including a panic. Every waiter is woken, not one: a waiter past its time leaves without taking the slot, and a wake-up it alone took would leave the others asleep beside a free slot.
struct FetchSlot<'a>(&'a ImageCache);

impl Drop for FetchSlot<'_> {
    fn drop(&mut self) {
        locked(&self.0.fetches).0 -= 1;
        self.0.fetch_ended.notify_all();
    }
}

// UNIT_BOUNDARY_DESCRIPTION: bytes a fetch in flight has reserved against a node cache's ceiling, given back when it is dropped.
struct Reservation<'a> {
    cache: &'a ImageCache,
    bytes: u64,
}

impl Drop for Reservation<'_> {
    fn drop(&mut self) {
        let mut memory = locked(&self.cache.memory);
        memory.in_flight = memory.in_flight.saturating_sub(self.bytes);
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a tree that is no entry: an unpack in progress, or an evicted entry on its way out. It is named apart from any finished entry and dot-prefixed so the cache patterns never count it. It removes itself when dropped — on every path out of a fetch, including a cancelled one — and a tree a killed process left is reclaimed when the cache is next opened.
struct Scratch(PathBuf);

impl Scratch {
    fn new(parent: &Path) -> io::Result<Self> {
        fs::create_dir_all(parent)?;
        Ok(Self(files::create_unique_dir(
            parent,
            PARTIAL_PREFIX,
            0o777,
        )?))
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[cfg(test)]
#[path = "imagecache_tests.rs"]
mod tests;
