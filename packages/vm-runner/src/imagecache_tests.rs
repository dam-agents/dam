use super::*;
use crate::api::{REASON_CACHE_UNREACHABLE, REASON_IMAGE_UNAVAILABLE};
use crate::cacheapi::{self, CacheClient};
use crate::fetch::{failure_reason, statvfs_of};

// TEST_OVERVIEW: the image cache's one writer, the node service. It resolves a reference to a digest, fetches that digest once for every caller, holds what callers name so eviction spares it, and on a shared cache serves a privately fetched entry only to a caller whose credentials read it. The node service reaches runners over a Unix socket, and the end-to-end tests drive that socket in-process.

// UNIT_BOUNDARY_DESCRIPTION: a crane that answers the four questions the cache asks — which digest a tag names, what an image says to run, what its manifest says it weighs, and what its filesystem holds — and logs each call. A tag's digest is a hash of its repository, the platform asked for and the contents of `moved`, so a test moves a tag by writing that file; `registry-down` makes every resolution fail. The manifest is `manifest` when a test wrote one, and otherwise one layer of no media type that weighs what `size` says; every token crane is asked for is `Bearer t0k`. An export waits while `hold-export` exists, fails while `export-fails` does, and carries a file of as many zeros as `inflate` says.
const PUBLIC_CRANE: &str = r#"#!/bin/sh
here="$(dirname "$0")"
echo "$@" >> "$here/crane.log"
case "$1" in
  digest)
    if [ -f "$here/registry-down" ]; then echo 'connection refused' >&2; exit 1; fi
    moved=$(cat "$here/moved" 2>/dev/null)
    printf 'sha256:%s\n' "$(printf '%s%s%s' "${2%@*}" "$4" "$moved" | sha256sum | cut -c1-64)"
    exit 0;;
  config) printf '{"config":{"Entrypoint":["/entry"],"Cmd":["serve"]}}'; exit 0;;
  manifest)
    if [ -f "$here/manifest" ]; then cat "$here/manifest"; exit 0; fi
    printf '{"config":{"size":1},"layers":[{"size":%s}]}' "$(cat "$here/size" 2>/dev/null || echo 1)"; exit 0;;
  auth) printf 'Authorization: Bearer t0k'; exit 0;;
esac
while [ -f "$here/hold-export" ]; do sleep 0.1; done
if [ -f "$here/export-fails" ]; then echo 'unexpected EOF' >&2; exit 1; fi
d=$(mktemp -d); echo rootfs > "$d/hello"
if [ -f "$here/inflate" ]; then head -c "$(cat "$here/inflate")" /dev/zero > "$d/bomb"; fi
tar -cf - -C "$d" .; rm -rf "$d"
"#;

// UNIT_BOUNDARY_DESCRIPTION: three registries holding one private image. quay.io/x/vm answers only the credential `c2VjcmV0`, mirror.io/x/vm only `b3RoZXI=`, and attacker.io answers every manifest read from anyone with the image's digest, while holding none of its bytes.
const ORIGIN_CRANE: &str = r##"#!/bin/sh
here="$(dirname "$0")"
echo "$@" >> "$here/crane.log"
auth=$(cat "$DOCKER_CONFIG/config.json" 2>/dev/null)
case "$2" in
  quay.io/x/vm*) case "$auth" in *c2VjcmV0*) ;; *) echo UNAUTHORIZED >&2; exit 1;; esac;;
  mirror.io/x/vm*) case "$auth" in *b3RoZXI=*) ;; *) echo UNAUTHORIZED >&2; exit 1;; esac;;
  attacker.io/*) if [ "$1" = digest ]; then echo sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff; exit 0; fi; echo 'MANIFEST_UNKNOWN' >&2; exit 1;;
esac
case "$1" in
  digest) echo sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff; exit 0;;
  config) printf '{"config":{"Cmd":["serve"]}}'; exit 0;;
  manifest) exit 1;;
esac
d=$(mktemp -d); echo rootfs > "$d/hello"; tar -cf - -C "$d" .; rm -rf "$d"
"##;

// UNIT_BOUNDARY_DESCRIPTION: a registry that answers only a caller holding the credential `c2VjcmV0`, anonymous reads included.
const PRIVATE_CRANE: &str = r##"#!/bin/sh
here="$(dirname "$0")"
echo "$@" >> "$here/crane.log"
auth=""
if [ -n "$DOCKER_CONFIG" ]; then auth=$(cat "$DOCKER_CONFIG/config.json"); fi
case "$auth" in *c2VjcmV0*) ;; *) echo UNAUTHORIZED >&2; exit 1;; esac
case "$1" in
  digest) echo sha256:ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff; exit 0;;
  config) printf '{"config":{"Cmd":["serve"]}}'; exit 0;;
esac
d=$(mktemp -d); echo rootfs > "$d/hello"; tar -cf - -C "$d" .; rm -rf "$d"
"##;

const CREDENTIAL: &str = r#"{"auths":{"quay.io":{"auth":"c2VjcmV0"}}}"#;
const OTHER: &str = r#"{"auths":{"quay.io":{"auth":"b3RoZXI="}}}"#;
const IMAGE: &str = "quay.io/x/vm:1";

struct Fixture {
    dir: crate::testdir::TempDir,
}

impl Fixture {
    fn new(name: &str, crane: &str) -> Self {
        let this = Self {
            dir: crate::testdir::TempDir::new(&format!("imagecache-{name}")),
        };
        this.crane(crane);
        this
    }

    fn crane(&self, script: &str) {
        crate::testdir::exec_script(&self.dir.path().join("crane"), script);
    }

    fn cache(&self, tune: impl FnOnce(&mut CacheConfig)) -> ImageCache {
        let mut config = CacheConfig {
            dir: self.dir.path().join("images"),
            budget: 1 << 40,
            crane: self.dir.path().join("crane").to_string_lossy().into_owned(),
            pins: Vec::new(),
            lifetime: CancellationToken::new(),
            ref_fresh: Duration::from_secs(600),
            public_fresh: PUBLIC_FRESH,
            public_grace: PUBLIC_GRACE,
            hold_lease: HOLD_LEASE,
            hold_grace: Duration::ZERO,
            fetch_ceiling: None,
            min_free_percent: 0,
        };
        tune(&mut config);
        ImageCache::open(config)
    }

    fn calls(&self, op: &str) -> usize {
        fs::read_to_string(self.dir.path().join("crane.log"))
            .unwrap_or_default()
            .lines()
            .filter(|l| l.starts_with(&format!("{op} ")))
            .count()
    }
}

fn resolved(lookup: Lookup) -> Resolved {
    lookup.resolved.expect("the image resolves")
}

// TEST_SCENARIO: the handful of images nearly every owner runs is fetched once per cache. The first resolve fetches and unpacks the image and says so; the second answers from the tree already there, with the same digest and launch, and runs no fetch.
#[test]
fn an_image_is_fetched_once_for_every_caller() {
    let f = Fixture::new("once", PUBLIC_CRANE);
    let cache = f.cache(|_| {});

    let first = cache.resolve(IMAGE, &[]);
    assert!(first.fetched.as_ref().is_some_and(|f| f.ok));
    let first = resolved(first);
    assert_eq!(first.launch.entrypoint, ["/entry"]);
    assert!(cache
        .digest_entry(&first.digest)
        .join(ROOTFS_DIR)
        .join("hello")
        .exists());

    let second = cache.resolve(IMAGE, &[]);
    assert!(second.fetched.is_none(), "a cached image was fetched again");
    assert_eq!(resolved(second).digest, first.digest);
    assert_eq!(f.calls("export"), 1);
    assert!(!fs::read_dir(cache.dir())
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().starts_with(PARTIAL_PREFIX)));
}

// TEST_SCENARIO: two runners creating machines of one uncached image at once must not download it twice. The second caller waits for the first fetch and then finds the tree cached.
#[test]
fn two_callers_after_one_missing_image_fetch_it_once() {
    let f = Fixture::new("concurrent", PUBLIC_CRANE);
    let cache = Arc::new(f.cache(|_| {}));
    let callers: Vec<_> = (0..2)
        .map(|_| {
            let cache = cache.clone();
            std::thread::spawn(move || cache.resolve(IMAGE, &[]).resolved.is_ok())
        })
        .collect();
    for caller in callers {
        assert!(caller.join().unwrap());
    }
    assert_eq!(f.calls("export"), 1);
}

// UNIT_BOUNDARY_DESCRIPTION: waits for `done` to hold, failing the test after a while rather than hanging it.
fn until(what: &str, done: impl Fn() -> bool) {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        assert!(Instant::now() < deadline, "{what} never happened");
        std::thread::sleep(Duration::from_millis(10));
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a cache whose filesystem has room for anything, so neither the host's disk nor the reserve can refuse a fetch.
fn roomy(f: &Fixture, tune: impl FnOnce(&mut CacheConfig)) -> ImageCache {
    let cache = f.cache(tune);
    fetch::seed_statvfs(
        cache.dir(),
        vec![statvfs_of(1 << 40, 1 << 41, Some((1 << 20, 1 << 20)))],
    );
    cache
}

// UNIT_BOUNDARY_DESCRIPTION: a roomy cache with FETCHES fetches of distinct images held in their export, every slot taken.
fn saturated(f: &Fixture) -> (Arc<ImageCache>, Vec<std::thread::JoinHandle<Lookup>>) {
    let cache = Arc::new(roomy(f, |_| {}));
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let exports = f.calls("export");
    let running = (0..FETCHES)
        .map(|i| {
            let cache = cache.clone();
            std::thread::spawn(move || cache.resolve(&format!("quay.io/x/vm{i}:1"), &[]))
        })
        .collect();
    until("every held fetch reaching its export", || {
        f.calls("export") == exports + FETCHES
    });
    assert_eq!(locked(&cache.fetches).0, FETCHES);
    (cache, running)
}

// UNIT_BOUNDARY_DESCRIPTION: runs `resolve` on a thread of its own and waits for its answer, failing the test rather than hanging it should the resolve wait on the held fetches.
fn answered(cache: &Arc<ImageCache>, reference: &'static str) -> Lookup {
    let cache = cache.clone();
    let resolve = std::thread::spawn(move || cache.resolve(reference, &[]));
    until("the resolve being answered", || resolve.is_finished());
    resolve.join().unwrap()
}

// TEST_SCENARIO: each fetch is a registry stream piped into tar inside the service's one memory limit, so only FETCHES different images unpack at once on a node. One more waits for a fetch to end and is refused once FETCH_WAIT passes with every fetch still running, as out of room, before it reads the image from the registry. Each fetch gives its slot back when it ends, whether it worked or failed.
#[test]
fn only_so_many_images_are_fetched_at_once() {
    let f = Fixture::new("fetch-limit", PUBLIC_CRANE);
    fs::write(f.dir.path().join("export-fails"), "").unwrap();
    let (cache, running) = saturated(&f);
    let configs = f.calls("config");

    let waiter = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve("quay.io/x/extra:1", &[]))
    };
    until("the waiting fetch being answered", || waiter.is_finished());
    let waited = waiter.join().unwrap();
    assert_eq!(
        f.calls("config"),
        configs,
        "a fetch past the limit read the image from the registry"
    );
    assert!(waited.fetched.is_none());
    let refused = waited.resolved.expect_err("a fetch past the limit ran");
    assert_eq!(
        failure_reason(&refused),
        crate::api::REASON_CACHE_FULL,
        "{refused:#}"
    );
    assert!(
        format!("{refused:#}").contains("no slot came free"),
        "{refused:#}"
    );
    assert_eq!(f.calls("export"), FETCHES);
    assert_eq!(*locked(&cache.fetches), (FETCHES, 0));

    let wait_started = Instant::now();
    let direct = cache.fetch_slot(wait_started + FETCH_WAIT + Duration::from_secs(60));
    let waited_for = wait_started.elapsed();
    let err = direct.err().expect("a full cache handed out a slot");
    assert!(
        waited_for >= FETCH_WAIT,
        "fetch_slot refused before FETCH_WAIT elapsed ({waited_for:?})"
    );
    assert!(err.contains("no slot came free"), "{err}");
    assert_eq!(*locked(&cache.fetches), (FETCHES, 0));

    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    for fetch in running {
        assert!(fetch.join().unwrap().resolved.is_err());
    }
    assert_eq!(
        *locked(&cache.fetches),
        (0, 0),
        "a failed fetch kept its slot"
    );
}

// TEST_SCENARIO: when FETCHES fetches are running and FETCH_WAITERS already wait for a slot, another fetch is refused at once with the waiter count rather than queuing behind them.
#[test]
fn a_fetch_past_the_waiter_limit_is_refused_at_once() {
    let f = Fixture::new("fetch-slot-overflow", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    *locked(&cache.fetches) = (FETCHES, FETCH_WAITERS);
    let started = Instant::now();
    let err = cache
        .fetch_slot(started + FETCH_WAIT)
        .err()
        .expect("a fetch past the waiter limit took a slot");
    assert!(
        started.elapsed() < Duration::from_secs(1),
        "the overflow caller waited"
    );
    assert!(
        err.contains(&format!("{FETCH_WAITERS} other fetches already wait")),
        "{err}"
    );
    assert_eq!(*locked(&cache.fetches), (FETCHES, FETCH_WAITERS));
    *locked(&cache.fetches) = (0, 0);
}

// TEST_SCENARIO: dropping a single FetchSlot while FETCHES - 1 others remain held wakes a waiting fetch_slot call right away rather than waiting for FETCH_WAIT or for every running fetch to end.
#[test]
fn dropping_one_fetch_slot_wakes_a_waiter_at_once() {
    let f = Fixture::new("fetch-slot-wake", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    *locked(&cache.fetches) = (FETCHES, 0);
    let mut held: Vec<_> = (0..FETCHES).map(|_| FetchSlot(&cache)).collect();
    std::thread::scope(|s| {
        let started = Instant::now();
        let waiter = s.spawn(|| {
            let slot = cache.fetch_slot(Instant::now() + Duration::from_secs(60));
            (slot, Instant::now())
        });
        until("the waiter queuing for a slot", || {
            locked(&cache.fetches).1 == 1
        });
        let dropped = Instant::now();
        drop(held.pop());
        let (slot, acquired) = waiter.join().unwrap();
        let slot = slot.expect("the waiter did not take the freed slot");
        assert!(
            acquired < started + FETCH_WAIT - Duration::from_secs(2)
                && acquired.saturating_duration_since(dropped) < Duration::from_secs(1),
            "the waiter was not woken when one slot was dropped"
        );
        assert_eq!(*locked(&cache.fetches), (FETCHES, 0));
        drop(slot);
        drop(held);
    });
    assert_eq!(*locked(&cache.fetches), (0, 0));
}

// TEST_SCENARIO: a burst of new images on a cold node fetches in turn: a fetch past the limit that is still waiting when a running one ends takes its slot and fetches, rather than fail the boot that asked for it.
#[test]
fn a_fetch_past_the_limit_runs_once_one_ends() {
    let f = Fixture::new("fetch-limit-turn", PUBLIC_CRANE);
    let (cache, running) = saturated(&f);
    let waiter = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve("quay.io/x/extra:1", &[]))
    };
    until("the fetch past the limit waiting for a slot", || {
        locked(&cache.fetches).1 == 1
    });
    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    for fetch in running {
        assert!(fetch.join().unwrap().resolved.is_ok());
    }
    assert!(waiter.join().unwrap().resolved.is_ok());
    assert_eq!(f.calls("export"), FETCHES + 1);
    assert_eq!(*locked(&cache.fetches), (0, 0));
}

// TEST_SCENARIO: a resolve whose deadline has already passed still takes a free fetch slot on an idle cache, so the later registry call reports an image problem rather than the cache being out of room; once every slot is taken, a resolve past its deadline is refused without waiting.
#[test]
fn a_free_fetch_slot_is_taken_even_past_the_deadline() {
    let f = Fixture::new("fetch-slot-past-deadline", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let past = Instant::now();
    std::thread::sleep(Duration::from_millis(1));
    let slot = cache
        .fetch_slot(past)
        .expect("an idle cache refused a fetch slot");
    assert_eq!(*locked(&cache.fetches), (1, 0));
    drop(slot);
    assert_eq!(*locked(&cache.fetches), (0, 0));

    let held: Vec<_> = (0..FETCHES)
        .map(|_| cache.fetch_slot(Instant::now() + FETCH_WAIT).unwrap())
        .collect();
    let err = cache
        .fetch_slot(past)
        .err()
        .expect("a full cache let a past-deadline fetch wait");
    assert!(err.contains("deadline passed"), "{err}");
    assert_eq!(*locked(&cache.fetches), (FETCHES, 0));
    drop(held);
    assert_eq!(*locked(&cache.fetches), (0, 0));
}

// TEST_SCENARIO: the limit counts fetches, not resolves: with every slot taken, an image already cached still boots, and a second caller of an image being fetched waits for that fetch and gets its tree rather than being refused. Every slot comes back once the fetches end.
#[test]
fn a_full_fetch_limit_still_serves_cached_images_and_waiting_callers() {
    let f = Fixture::new("fetch-limit-hits", PUBLIC_CRANE);
    let cached = resolved(roomy(&f, |_| {}).resolve(IMAGE, &[])).digest;
    let (cache, running) = saturated(&f);
    assert_eq!(resolved(answered(&cache, IMAGE)).digest, cached);

    let second = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve("quay.io/x/vm0:1", &[]))
    };
    until("the second caller waiting on the first one's fetch", || {
        cache.gate_waits.load(Ordering::Relaxed) == 1
    });
    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    for fetch in running {
        assert!(fetch.join().unwrap().resolved.is_ok());
    }
    let second = second.join().unwrap();
    assert!(
        second.fetched.is_none(),
        "the second caller fetched the image again"
    );
    assert!(second.resolved.is_ok());
    assert_eq!(*locked(&cache.fetches), (0, 0));
}

// TEST_SCENARIO: a tag moved in the registry. Inside the freshness window the cache answers from memory without asking the registry; once the window has passed it asks again and fetches the new digest. When the registry is down, a tag it resolved before still boots the digest it last named, and nothing is fetched.
#[test]
fn a_tag_is_resolved_again_only_once_its_answer_is_stale() {
    let f = Fixture::new("moved", PUBLIC_CRANE);
    let fresh = f.cache(|_| {});
    let old = resolved(fresh.resolve(IMAGE, &[])).digest;
    fs::write(f.dir.path().join("moved"), "v2").unwrap();
    assert_eq!(resolved(fresh.resolve(IMAGE, &[])).digest, old);
    assert_eq!(f.calls("digest"), 1, "a fresh answer was asked again");

    let stale = f.cache(|c| c.ref_fresh = Duration::ZERO);
    let first = resolved(stale.resolve(IMAGE, &[])).digest;
    assert_ne!(first, old, "the moved tag booted its old image");
    fs::write(f.dir.path().join("registry-down"), "").unwrap();
    let exports = f.calls("export");
    assert_eq!(resolved(stale.resolve(IMAGE, &[])).digest, first);
    assert_eq!(f.calls("export"), exports);
}

// TEST_SCENARIO: a reference pinned by digest cannot move, so it is never resolved; its entry is the digest it names, fetched by that digest. A tag the registry cannot resolve, and never resolved before, is an image problem rather than a boot to retry.
#[test]
fn a_pinned_reference_is_never_resolved_and_an_unknown_tag_is_refused() {
    let f = Fixture::new("pinned", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = format!("sha256:{}", "a".repeat(64));
    let pinned = resolved(cache.resolve(&format!("quay.io/x/vm:1@{digest}"), &[]));
    assert_eq!(pinned.digest, digest);
    assert_eq!(f.calls("digest"), 0);
    let log = fs::read_to_string(f.dir.path().join("crane.log")).unwrap();
    assert!(
        log.lines().any(|l| l
            == format!(
                "export quay.io/x/vm@{digest} - --platform {}",
                fetch::host_platform()
            )),
        "{log}"
    );

    for invalid in ["../escape", "quay.io/x/../vm:1"] {
        let refused = cache.resolve(invalid, &[]).resolved.unwrap_err();
        assert_eq!(
            failure_reason(&refused),
            REASON_IMAGE_UNAVAILABLE,
            "{invalid}"
        );
    }

    fs::write(f.dir.path().join("registry-down"), "").unwrap();
    let refused = cache
        .resolve("quay.io/x/never:1", &[])
        .resolved
        .unwrap_err();
    assert_eq!(failure_reason(&refused), REASON_IMAGE_UNAVAILABLE);
}

fn digest_of(cache: &ImageCache, reference: &str) -> String {
    resolved(cache.resolve(reference, &[])).digest
}

// TEST_SCENARIO: an unpacked image is the root filesystem of every machine of it, so eviction takes only what nobody holds. A resolve holds its entry for the caller at once, a hold is kept while it is refreshed inside its lease, and one that lapsed — its runner stopped — leaves its tree to eviction, oldest write first. The holds are aged past their lease rather than waited out, because a fetch on a loaded host can outlast a lease short enough to wait for.
#[test]
fn eviction_spares_what_is_held_until_the_hold_lapses() {
    let f = Fixture::new("holds", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 1;
        c.hold_lease = Duration::from_secs(60);
    });
    let first = digest_of(&cache, "quay.io/x/a:1");
    let second = digest_of(&cache, "quay.io/x/b:1");
    assert!(
        cache.digest_entry(&first).exists(),
        "a tree just resolved was evicted"
    );

    for at in locked(&cache.memory).holds.values_mut() {
        *at -= Duration::from_secs(60);
    }
    cache.hold(&[second.clone()].into()).unwrap();
    let trim = cache.evict(None);
    assert!(
        !cache.digest_entry(&first).exists(),
        "a lapsed hold still pinned its tree"
    );
    assert!(cache.digest_entry(&second).exists());
    assert_eq!(trim.freed.len(), 1);
    assert!(
        trim.used.is_some_and(|used| used > 1),
        "over budget, and reported"
    );
}

// TEST_SCENARIO: a hold only extends. A runner that names fewer digests than another holds — a short list, or a compromised runner's empty one — cannot free a tree another owner's machine is running from.
#[test]
fn a_hold_cannot_drop_what_another_holds() {
    let f = Fixture::new("hold-extends", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = 1);
    let held = digest_of(&cache, "quay.io/x/a:1");
    cache.hold(&BTreeSet::new()).unwrap();
    cache.evict(None);
    assert!(cache.digest_entry(&held).exists());
}

// TEST_SCENARIO: any runner of the install on a node may hold over that install's socket, so what a hold makes the service remember is bounded: a digest with no tree on disk is not held at all, and a call naming more digests than any runner's machines could boot is refused whole. A call that names a digest whose tree is gone fails, and still holds every digest it could, since a runner that lost one image must not lose the holds of the machines it still runs: the digests are taken in the order the call names them, so the one with no tree comes first and the call has to go on after it.
#[test]
fn a_hold_is_bounded_by_what_the_cache_holds() {
    let f = Fixture::new("hold-bounded", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let present = digest_of(&cache, IMAGE);
    locked(&cache.memory).holds.clear();
    let absent = format!("sha256:{}", "0".repeat(64));
    assert!(absent < present, "the digest with no tree must sort first");
    let refused = cache
        .hold(&[present.clone(), absent.clone()].into())
        .unwrap_err();
    assert!(
        refused.to_string().contains(&absent),
        "a hold of a digest with no tree did not say which: {refused}"
    );
    let holds = locked(&cache.memory).holds.clone();
    assert!(
        holds.contains_key(&present),
        "a call that named a tree the cache lacks held none of the trees it has"
    );
    assert!(
        !holds.contains_key(&absent),
        "a digest with no entry was held"
    );

    let incomplete = format!("sha256:{}", "f".repeat(64));
    fs::create_dir_all(cache.digest_entry(&incomplete)).unwrap();
    assert!(
        cache.hold(&[incomplete.clone()].into()).is_err(),
        "a directory with no tree in it was held"
    );

    let flood: BTreeSet<String> = (0..=HOLDS_PER_CALL)
        .map(|i| format!("sha256:{i:064x}"))
        .collect();
    assert!(cache.hold(&flood).is_err());
}

// TEST_SCENARIO: a hold is what tells eviction a tree is in use, so a hold recorded for a tree an eviction then renames away would keep neither: the tree goes and the caller is told its machine's image is safe. A retirement that goes through therefore acknowledges no hold taken while it ran. The hold is taken from inside the retirement, between its held check and its rename, and it reports from the point at which it takes the memory lock: the retirement holds that lock across the window, so the hold cannot have read any tree before it gets there, and a hold that found the lock free was racing a retirement that had let it go. The retirement waits for the hold to reach that point before it renames, and a hold that never gets there fails the test.
#[test]
fn a_retirement_never_goes_through_over_a_hold() {
    let f = Fixture::new("hold-retire", PUBLIC_CRANE);
    let cache = Arc::new(f.cache(|c| c.hold_lease = Duration::from_secs(600)));
    let digest = digest_of(&cache, IMAGE);
    let entry = cache.digest_entry(&digest);
    let victim = Entry {
        path: entry.clone(),
        size: crate::cache::dir_size(&entry).expect("the resolved entry is on disk"),
        modified: SystemTime::now(),
    };

    let (go, waiting) = std::sync::mpsc::channel::<()>();
    let (attempted, arrived) = std::sync::mpsc::channel::<()>();
    let contended = Arc::new(std::sync::atomic::AtomicBool::new(false));
    {
        let (holding_cache, attempted, contended) =
            (Arc::clone(&cache), attempted, Arc::clone(&contended));
        let hook = Box::new(move || {
            contended.store(holding_cache.memory.try_lock().is_err(), Ordering::Relaxed);
            attempted.send(()).unwrap();
        });
        *locked(&cache.at_hold) = Some(hook);
    }
    let holding = {
        let (cache, digest) = (cache.clone(), digest.clone());
        std::thread::spawn(move || {
            waiting.recv().unwrap();
            cache.hold(&[digest].into()).is_ok()
        })
    };
    *locked(&cache.retiring) = Some(Box::new(move || {
        go.send(()).unwrap();
        arrived
            .recv_timeout(Duration::from_secs(30))
            .expect("the hold never reached the lock the retirement holds open");
    }));

    let retired = {
        locked(&cache.memory).holds.clear();
        cache.remove(&victim)
    };
    let acknowledged = holding.join().unwrap();
    assert!(
        contended.load(Ordering::Relaxed),
        "the hold took its lock with no retirement holding it, so the two did not contend"
    );
    assert!(
        !(retired && acknowledged),
        "a hold was acknowledged for a tree the retirement then took"
    );
    assert!(
        retired || acknowledged,
        "neither the hold nor the retirement went through"
    );
}

// TEST_SCENARIO: a hold or a resolve must never wait on the walk that weighs the cache's trees, which on a full node cache reads every file of every image. The walk runs outside the memory lock, so a hold made while one is running returns at once.
#[test]
fn a_hold_does_not_wait_for_the_cache_to_be_weighed() {
    let f = Fixture::new("hold-unblocked", PUBLIC_CRANE);
    let cache = Arc::new(f.cache(|_| {}));
    let digest = digest_of(&cache, IMAGE);
    let weighing = locked(&cache.measuring);
    let holding = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.hold(&[digest].into()))
    };
    let started = Instant::now();
    while !holding.is_finished() {
        assert!(
            started.elapsed() < Duration::from_secs(5),
            "a hold waited on the walk"
        );
        std::thread::sleep(Duration::from_millis(1));
    }
    drop(weighing);
    holding.join().unwrap().unwrap();
}

// TEST_SCENARIO: eviction deletes outside the memory lock, so a resolve can reach an entry while it is chosen. An entry a resolve is reading is passed over rather than deleted under it, and taken by a later pass once it is free again; a resolve that comes after the delete finds it gone and fetches it again.
#[test]
fn eviction_passes_over_an_entry_a_resolve_is_reading() {
    let f = Fixture::new("evict-reading", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 1;
        c.hold_lease = Duration::ZERO;
    });
    let digest = digest_of(&cache, IMAGE);
    let gate = cache.fetch_gate(&digest);
    let reading = locked(&gate);
    assert!(cache.evict(None).freed.is_empty());
    assert!(cache.digest_entry(&digest).exists());
    drop(reading);

    assert_eq!(cache.evict(None).freed.len(), 1);
    assert!(!cache.digest_entry(&digest).exists());
    let exports = f.calls("export");
    assert!(cache.resolve(IMAGE, &[]).fetched.is_some_and(|f| f.ok));
    assert_eq!(f.calls("export"), exports + 1);
}

// TEST_SCENARIO: a node cache whose every tree is held cannot evict, so each further fetch would grow it without bound. Past its ceiling it refuses to fetch, as a capacity problem rather than a problem with the image, while an image it already holds still boots.
#[test]
fn a_node_cache_past_its_ceiling_refuses_to_fetch() {
    let f = Fixture::new("ceiling", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 64 << 20;
        c.fetch_ceiling = node_fetch_ceiling(64 << 20);
    });
    let held = digest_of(&cache, IMAGE);
    weigh(&cache, &held, 100 << 20);
    let refused = cache.resolve("quay.io/x/other:1", &[]);
    let error = refused.resolved.unwrap_err();
    assert_eq!(failure_reason(&error), crate::api::REASON_CACHE_FULL);
    assert!(refused.fetched.is_none(), "a refused fetch was started");
    assert_eq!(resolved(cache.resolve(IMAGE, &[])).digest, held);
}

// TEST_SCENARIO: opening the directory is what reclaims a tree an earlier layout nested in it. No path the writer builds reaches such a tree, so it is charged to no budget and evicted by no trim; the writer that opens the directory removes it before serving anything.
#[test]
fn opening_the_cache_removes_the_trees_an_earlier_layout_nested() {
    let f = Fixture::new("old-layout", PUBLIC_CRANE);
    let dir = f.dir.path().join("images");
    let stale = dir
        .join("old-layout")
        .join(format!("sha256_{}", "a".repeat(64)));
    fs::create_dir_all(&stale).unwrap();
    fs::write(stale.join("rootfs"), b"gone").unwrap();

    let _open = f.cache(|_| {});

    assert!(
        !stale.exists(),
        "a tree an earlier layout nested survived the open"
    );
}

// TEST_SCENARIO: a pass can complete while the cache is over its budget — a pin waiting out a fetch retry is skipped, and its tree is still on disk — so ending a pass forgets the reported figure only when every pin that pass resolved fits. This is the case a retry skip creates and the per-pin check never sees.
#[test]
fn a_pass_that_completes_over_budget_keeps_the_reported_figure() {
    let f = Fixture::new("pins-retry-skip", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = 5_000);
    let pin = format!("sha256:{}", "c".repeat(64));
    let pinned: HashSet<String> = [pin.clone()].into_iter().collect();
    assert!(
        cache.say_pins_over_budget(6_000),
        "a new figure was not said"
    );
    locked(&cache.memory).entries.insert(
        cache.digest_entry(&pin),
        Entry {
            path: cache.digest_entry(&pin),
            size: 6_000,
            modified: std::time::SystemTime::now(),
        },
    );

    cache.forget_if_pins_fit(&pinned);

    assert!(
        locked(&cache.memory).pins_over_budget.is_some(),
        "a pass that completed over budget forgot the figure, so the next one says it again"
    );

    locked(&cache.memory)
        .entries
        .get_mut(&cache.digest_entry(&pin))
        .expect("the entry is there")
        .size = 1_000;
    cache.forget_if_pins_fit(&pinned);

    assert!(
        locked(&cache.memory).pins_over_budget.is_none(),
        "a pass that ended inside the budget kept the figure, so a later one stays silent"
    );
}

// TEST_SCENARIO: the over-budget report is said once per figure, not once per pass. Only a complete pass ending inside the budget forgets the figure (the pass calls forget_pins_over_budget then, and never on a prefix), so a cache that stays over budget says it once and then keeps serving.
#[test]
fn the_over_budget_report_is_said_once_per_figure() {
    let f = Fixture::new("pins-report", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = 10_000);

    assert!(
        cache.say_pins_over_budget(12_000),
        "a new figure was not said"
    );
    assert!(
        !cache.say_pins_over_budget(12_000),
        "the same figure was said a second time"
    );
    cache.forget_pins_over_budget();
    assert!(
        cache.say_pins_over_budget(12_000),
        "a figure after a complete pass inside the budget was not said again"
    );
}

// TEST_SCENARIO: a pin is spared from eviction for as long as the cache is open, so a budget below what the pinned images weigh together is one no pass can end inside. The pass fetches the pins until they outweigh it and then stops, rather than taking more of the node's disk for trees nothing may evict, and the figure is kept so the over-budget report can name it. A second pass, with those trees already there, stops at the same point and fetches nothing: the report is per figure, not per pass.
#[test]
fn a_pass_stops_pinning_once_the_pins_outweigh_the_budget() {
    let f = Fixture::new("pins-over-budget", PUBLIC_CRANE);
    fs::write(f.dir.path().join("inflate"), "6000").unwrap();
    let probe = crate::testdir::TempDir::new("pins-probe");
    let rootfs = probe.path().join(ROOTFS_DIR);
    fs::create_dir(&rootfs).unwrap();
    fs::write(rootfs.join("hello"), "rootfs\n").unwrap();
    fs::write(rootfs.join("bomb"), vec![0u8; 6000]).unwrap();
    fs::write(probe.path().join(LAUNCH_FILE), "{}").unwrap();
    fs::write(probe.path().join(ORIGIN_FILE), "{}").unwrap();
    let pin = crate::cache::dir_size(probe.path()).unwrap() as i64;
    let cache = f.cache(|c| {
        c.budget = pin + pin / 2;
        c.pins = vec![
            "quay.io/x/a:1".to_string(),
            "quay.io/x/b:1".to_string(),
            "quay.io/x/c:1".to_string(),
        ];
    });

    cache.preload(&[]);

    assert_eq!(
        f.calls("export"),
        2,
        "the pass fetched a pin past the budget it could never hold"
    );
    let figure = locked(&cache.memory).pins_over_budget;
    assert!(
        figure.is_some(),
        "the pass ended over budget and said nothing"
    );

    cache.preload(&[]);

    assert_eq!(
        f.calls("export"),
        2,
        "a second pass fetched a pin the budget could never hold again"
    );
    assert_eq!(
        locked(&cache.memory).pins_over_budget,
        figure,
        "the figure was forgotten by a pass that ended over budget, so it is reported every pass"
    );
}

// TEST_SCENARIO: the node service forgets every hold when it restarts. Until the runners have named theirs again, nothing is evicted, however far over budget the cache is.
#[test]
fn nothing_is_evicted_during_the_grace_after_opening() {
    let f = Fixture::new("grace", PUBLIC_CRANE);
    let digest = digest_of(&f.cache(|_| {}), IMAGE);
    let restarted = f.cache(|c| {
        c.budget = 1;
        c.hold_lease = Duration::ZERO;
        c.hold_grace = Duration::from_secs(60);
    });
    restarted.evict(None);
    assert!(restarted.digest_entry(&digest).exists());
}

// TEST_SCENARIO: a pass preloads each harness image the install ships and holds it as a pin, so eviction never takes an image nobody is running yet — it is held by no machine and is the oldest write. A second pass resolves again and fetches nothing.
#[test]
fn a_preload_pass_fetches_what_is_missing_and_pins_it() {
    let f = Fixture::new("preload", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 1;
        c.hold_lease = Duration::ZERO;
        c.pins = vec![IMAGE.into(), "../bad".into()];
    });
    cache.preload(&[]);
    let pinned = digest_of(&cache, IMAGE);
    let other = digest_of(&cache, "quay.io/x/other:1");
    cache.evict(None);
    assert!(cache.digest_entry(&pinned).exists(), "a pin was evicted");
    assert!(!cache.digest_entry(&other).exists());
    let exports = f.calls("export");
    cache.preload(&[]);
    assert_eq!(f.calls("export"), exports, "a warm cache was fetched again");
}

// TEST_SCENARIO: every owner's runner of the install on a node shares the cache, so an image one owner fetched with credentials is not another's to boot by naming it. A caller with no credential, or one the registry refuses, is refused the cached entry as an image problem; one whose credential reads the manifest boots the tree already there without fetching it again. What is known about an entry is kept in memory, so after a restart the check is made again and still fails closed.
#[test]
fn a_private_entry_is_served_only_to_credentials_that_read_it() {
    let f = Fixture::new("private", PRIVATE_CRANE);
    let cache = f.cache(|_| {});
    let credential = [CREDENTIAL.to_string()];
    assert!(cache.resolve(IMAGE, &credential).resolved.is_ok());

    for auths in [vec![], vec![OTHER.to_string()]] {
        let refused = cache.resolve(IMAGE, &auths).resolved.unwrap_err();
        assert_eq!(failure_reason(&refused), REASON_IMAGE_UNAVAILABLE);
        assert!(
            refused.to_string().contains("private registry"),
            "{refused}"
        );
    }
    let exports = f.calls("export");
    assert!(cache.resolve(IMAGE, &credential).resolved.is_ok());
    assert_eq!(
        f.calls("export"),
        exports,
        "a readable private image was fetched again"
    );

    let restarted = f.cache(|_| {});
    let digest = format!("sha256:{}", "f".repeat(64));
    let pinned = format!("quay.io/x/vm@{digest}");
    assert!(restarted.resolve(&pinned, &[]).resolved.is_err());
    assert!(restarted.resolve(&pinned, &credential).resolved.is_ok());
}

// TEST_SCENARIO: an image fetched with a credential that an anonymous read also reaches is public, so any caller boots it, even with the registry down.
#[test]
fn a_public_entry_boots_for_anyone_without_asking_the_registry() {
    let f = Fixture::new("public", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    assert!(cache
        .resolve(IMAGE, &[CREDENTIAL.to_string()])
        .resolved
        .is_ok());
    fs::write(f.dir.path().join("registry-down"), "").unwrap();
    assert!(cache.resolve(IMAGE, &[]).resolved.is_ok());
}

// TEST_SCENARIO: a proof that an image is public is asked about again once its window passes, so a repository that turned private stops being served from a tree this node holds. Inside the window no registry is asked at all.
#[test]
fn a_public_proof_is_asked_about_again_once_its_window_passes() {
    let f = Fixture::new("public-proof", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    assert!(cache.resolve(IMAGE, &[]).resolved.is_ok());
    let read = f.calls("digest");
    assert!(cache.resolve(IMAGE, &[]).resolved.is_ok());
    assert_eq!(
        f.calls("digest"),
        read,
        "a proved image asks nothing inside its window"
    );

    cache.age_public(PUBLIC_FRESH + Duration::from_secs(1));
    assert!(cache.resolve(IMAGE, &[]).resolved.is_ok());
    assert!(
        f.calls("digest") > read,
        "a proof past its window asks the registry again"
    );

    fs::write(f.dir.path().join("registry-down"), "").unwrap();
    cache.age_public(PUBLIC_FRESH - Duration::from_secs(1));
    assert!(
        cache.resolve(IMAGE, &[]).resolved.is_ok(),
        "the recheck renewed the proof, so the registry is not asked again"
    );
}

// TEST_SCENARIO: a registry that cannot answer reads the same as one that refuses, and a public image must still boot for a caller with no credential, so a stale proof is kept for one more window. Past that window it is dropped: the proof bounds how long a tree this node fetched as public is served without asking, and it does not last for the life of the cache.
#[test]
fn a_stale_public_proof_is_kept_for_one_window_and_then_dropped() {
    let f = Fixture::new("public-grace", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    assert!(cache.resolve(IMAGE, &[]).resolved.is_ok());
    fs::write(f.dir.path().join("registry-down"), "").unwrap();

    cache.age_public(PUBLIC_FRESH + Duration::from_secs(1));
    assert!(
        cache.resolve(IMAGE, &[]).resolved.is_ok(),
        "a proof inside its grace still boots while the registry cannot answer"
    );
    let asked = f.calls("digest");
    assert!(
        cache.resolve(IMAGE, &[]).resolved.is_ok(),
        "and the next boot boots it too"
    );
    assert!(
        f.calls("digest") > asked,
        "a stale proof is asked about again even where a failed read marked it private"
    );

    cache.age_public(PUBLIC_GRACE + Duration::from_secs(1));
    let asked = f.calls("digest");
    assert_eq!(
        failure_reason(&cache.resolve(IMAGE, &[]).resolved.unwrap_err()),
        REASON_IMAGE_UNAVAILABLE,
        "a proof past its grace is no proof"
    );
    assert_eq!(
        f.calls("digest"),
        asked + 1,
        "the boot past its grace asks the registry once"
    );
}

// TEST_SCENARIO: a runner hears a fetch the limit turned away as the node cache being out of room, across the socket and within the wait the limit allows, so the controller retries the start rather than calling the image broken; the request is not held behind the running fetches until they end.
#[tokio::test(flavor = "multi_thread")]
async fn a_runner_hears_a_fetch_past_the_limit_as_out_of_room() {
    let f = Fixture::new("limit-sock", PUBLIC_CRANE);
    let cache = Arc::new(roomy(&f, |_| {}));
    let socket = cache.dir().join(".cache.sock");
    let stop = CancellationToken::new();
    let serving = tokio::spawn({
        let (socket, cache, stop) = (socket.clone(), cache.clone(), stop.clone());
        async move { cacheapi::serve(&socket, cache, async move { stop.cancelled().await }).await }
    });
    let listening = Instant::now() + Duration::from_secs(20);
    while tokio::net::UnixStream::connect(&socket).await.is_err() {
        if serving.is_finished() {
            panic!("the service did not start: {:?}", serving.await);
        }
        assert!(Instant::now() < listening, "the service never listened");
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let running: Vec<_> = (0..FETCHES)
        .map(|i| {
            let client = CacheClient::new(socket.clone());
            std::thread::spawn(move || client.resolve(&format!("quay.io/x/vm{i}:1"), &[]))
        })
        .collect();
    tokio::task::spawn_blocking({
        let f = f.dir.path().to_path_buf();
        move || {
            until("every runner's fetch reaching its export", || {
                fs::read_to_string(f.join("crane.log"))
                    .unwrap_or_default()
                    .lines()
                    .filter(|l| l.starts_with("export "))
                    .count()
                    == FETCHES
            })
        }
    })
    .await
    .unwrap();
    let client = CacheClient::new(socket);
    let refused = tokio::time::timeout(
        FETCH_WAIT + Duration::from_secs(10),
        tokio::task::spawn_blocking(move || client.resolve("quay.io/x/extra:1", &[])),
    )
    .await
    .expect("the runner waited behind the running fetches")
    .unwrap();
    let refused = refused.resolved.expect_err("a fetch past the limit ran");
    assert_eq!(
        failure_reason(&refused),
        crate::api::REASON_CACHE_FULL,
        "{refused:#}"
    );

    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    tokio::task::spawn_blocking(move || {
        for fetch in running {
            assert!(fetch.join().unwrap().resolved.is_ok());
        }
    })
    .await
    .unwrap();
    stop.cancel();
    serving.await.unwrap().unwrap();
}

// TEST_SCENARIO: a runner reaches the node service over a Unix socket in the cache directory. A resolve comes back with the digest and launch the service unpacked, a hold is accepted, and a refusal keeps its reason across the socket, so the controller still tells the person to fix the image. A client with no service behind the socket says it was unreachable, under the cache's own reason rather than the image's, and reports a service it could not reach, so the controller can hold a roll back instead of convicting an image. The service is ready when it accepts a connection, not when its socket file appears: the file exists from the bind, one syscall before the listen, and a machine under load runs the serving task out of that gap long enough to refuse the client.
#[tokio::test(flavor = "multi_thread")]
async fn a_runner_reaches_the_service_over_its_socket() {
    let f = Fixture::new("socket", PRIVATE_CRANE);
    let cache = Arc::new(f.cache(|_| {}));
    let socket = cache.dir().join(".cache.sock");
    let stop = CancellationToken::new();
    let serving = tokio::spawn({
        let (socket, cache, stop) = (socket.clone(), cache.clone(), stop.clone());
        async move { cacheapi::serve(&socket, cache, async move { stop.cancelled().await }).await }
    });
    while tokio::net::UnixStream::connect(&socket).await.is_err() {
        if serving.is_finished() {
            panic!("the service did not start: {:?}", serving.await);
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    let client = CacheClient::new(socket.clone());
    let answer = tokio::task::spawn_blocking(move || {
        let reach = client.reach();
        let ok = client.resolve(IMAGE, &[CREDENTIAL.to_string()]);
        let refused = client.resolve(IMAGE, &[]);
        let held = match &ok.resolved {
            Ok(resolved) => client.hold(&[resolved.digest.clone()].into()),
            Err(_) => Ok(()),
        };
        (ok, refused, held, reach)
    })
    .await
    .unwrap();

    let (ok, refused, held, reach) = answer;
    assert!(ok.fetched.is_some_and(|f| f.ok));
    assert_eq!(
        reach.error, "",
        "a runner with the service up reported it unreachable: {reach:?}"
    );
    let ok = ok.resolved.unwrap();
    assert_eq!(ok.launch.cmd, ["serve"]);
    assert!(cache.digest_entry(&ok.digest).join(ROOTFS_DIR).exists());
    let refused = refused.resolved.unwrap_err();
    assert_eq!(failure_reason(&refused), REASON_IMAGE_UNAVAILABLE);
    assert!(
        refused.to_string().contains("private registry"),
        "{refused}"
    );
    held.unwrap();

    stop.cancel();
    serving.await.unwrap().unwrap();
    let gone = CacheClient::new(f.dir.path().join("no-such.sock"));
    let (lookup, reach) = tokio::task::spawn_blocking(move || {
        let reach = gone.reach();
        (gone.resolve(IMAGE, &[]), reach)
    })
    .await
    .unwrap();
    assert!(lookup.unreachable);
    assert!(
        reach.error.contains("read-only"),
        "the report does not say which mount the runner looked at: {reach:?}"
    );
    assert_eq!(
        failure_reason(&lookup.resolved.unwrap_err()),
        REASON_CACHE_UNREACHABLE
    );
}

fn scratch_trees(cache: &ImageCache) -> usize {
    fs::read_dir(cache.dir())
        .unwrap()
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with(PARTIAL_PREFIX))
        .count()
}

// TEST_SCENARIO: a multi-arch image read with no platform is read as linux/amd64 on every host, so an arm64 node would unpack a tree it cannot run. Every registry read names this host's platform, and the tree records the platform it was unpacked for. A tree recorded for another platform — a claim that moved to a node of another architecture, under a pinned index digest both share — is fetched again rather than booted.
#[test]
fn an_image_is_read_and_kept_for_the_hosts_platform() {
    let f = Fixture::new("platform", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = digest_of(&cache, IMAGE);
    let platform = fetch::host_platform();
    let log = fs::read_to_string(f.dir.path().join("crane.log")).unwrap();
    for op in ["digest", "config", "manifest", "export"] {
        let line = log
            .lines()
            .find(|l| l.starts_with(&format!("{op} ")))
            .unwrap_or_else(|| panic!("no {op} call: {log}"));
        assert!(line.ends_with(&format!(" --platform {platform}")), "{line}");
    }
    let entry = cache.digest_entry(&digest);
    assert_eq!(read_origin(&entry).unwrap().platform, platform);

    let pinned = format!("quay.io/x/vm@{digest}");
    fs::write(
        entry.join(ORIGIN_FILE),
        r#"{"platform":"linux/s390x","repositories":["quay.io/x/vm"]}"#,
    )
    .unwrap();
    let again = cache.resolve(&pinned, &[]);
    assert!(
        again.fetched.is_some_and(|f| f.ok),
        "a tree of another platform was booted"
    );
    assert_eq!(f.calls("export"), 2);
    assert_eq!(read_origin(&entry).unwrap().platform, platform);
    assert_eq!(scratch_trees(&cache), 0);
}

// TEST_SCENARIO: eviction must never leave a partly deleted tree under an entry's name, because the name is all a lookup checks and the tree would be booted as complete. An evicted entry leaves its name in one rename, to a scratch name no lookup matches, and only then is deleted; a writer killed before the delete finished leaves a scratch tree, which the next open reclaims.
#[test]
fn an_evicted_entry_leaves_its_name_in_one_step() {
    let f = Fixture::new("evict-atomic", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let entry = cache.digest_entry(&digest_of(&cache, IMAGE));
    let aside = cache.discard(&entry).unwrap().expect("the entry was there");
    assert!(!entry.exists());
    assert!(
        aside.path().join(ROOTFS_DIR).join("hello").exists(),
        "the tree was deleted while it still had the entry's name"
    );
    assert!(aside
        .path()
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with(PARTIAL_PREFIX));
    std::mem::forget(aside);
    assert!(cache.discard(&entry).unwrap().is_none());

    let reopened = f.cache(|_| {});
    assert_eq!(scratch_trees(&reopened), 0, "a half-deleted tree survived");
}

// TEST_SCENARIO: a tree with no launch record beside it is not an entry anyone may boot — what an older writer that died mid-eviction left, or anything else incomplete. A fetch of its digest puts a whole new tree in its place rather than leaving the stale one to be served, and none of the stale tree's files survive.
#[test]
fn a_fetch_replaces_an_incomplete_tree_under_its_name() {
    let f = Fixture::new("replace", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = format!("sha256:{}", "b".repeat(64));
    let entry = cache.digest_entry(&digest);
    fs::create_dir_all(entry.join(ROOTFS_DIR)).unwrap();
    fs::write(entry.join(ROOTFS_DIR).join("stale"), "left behind").unwrap();

    let lookup = cache.resolve(&format!("quay.io/x/vm@{digest}"), &[]);
    assert!(lookup.fetched.is_some_and(|f| f.ok));
    assert!(entry.join(ROOTFS_DIR).join("hello").exists());
    assert!(!entry.join(ROOTFS_DIR).join("stale").exists());
    assert!(entry.join(LAUNCH_FILE).exists());
    assert_eq!(scratch_trees(&cache), 0);

    let truncated = format!("sha256:{}", "d".repeat(64));
    let entry = cache.digest_entry(&truncated);
    fs::create_dir_all(entry.join(ROOTFS_DIR)).unwrap();
    fs::write(entry.join(LAUNCH_FILE), "{").unwrap();
    let lookup = cache.resolve(&format!("quay.io/x/vm@{truncated}"), &[]);
    assert!(lookup.fetched.is_some_and(|f| f.ok));
    assert!(read_launch(&entry).unwrap().is_some());

    let rootless = resolved(cache.resolve(IMAGE, &[])).digest;
    let entry = cache.digest_entry(&rootless);
    fs::remove_dir_all(entry.join(ROOTFS_DIR)).unwrap();
    let lookup = cache.resolve(IMAGE, &[]);
    assert!(
        lookup.fetched.is_some_and(|f| f.ok),
        "a tree with no rootfs was served"
    );
    assert!(entry.join(ROOTFS_DIR).join("hello").exists());
}

// TEST_SCENARIO: a tree that lost its rootfs is not the weight it once had: what is left of its digest directory is a few bytes, and the repair is admitted against that rather than against the image the entry used to hold. The tree that comes back is published at the size it measured, so the cache does not go on believing it holds the old one.
#[test]
fn a_tree_that_lost_its_rootfs_is_weighed_by_what_is_left_of_it() {
    let f = Fixture::new("repair-weighed", PUBLIC_CRANE);
    fs::write(f.dir.path().join("size"), (15u64 << 20).to_string()).unwrap();
    let cache = f.cache(|c| {
        c.budget = 64 << 20;
        c.fetch_ceiling = node_fetch_ceiling(64 << 20);
    });
    let digest = digest_of(&cache, IMAGE);
    let entry = cache.digest_entry(&digest);
    fs::remove_dir_all(entry.join(ROOTFS_DIR)).unwrap();
    weigh(&cache, &digest, 60 << 20);

    let repaired = cache.resolve(IMAGE, &[]);
    assert!(
        repaired.fetched.is_some_and(|fetched| fetched.ok),
        "a repair was refused for the room the tree it replaces once took"
    );
    assert!(entry.join(ROOTFS_DIR).join("hello").exists());
    assert_eq!(
        locked(&cache.memory)
            .entries
            .get(&entry)
            .map(|weighed| weighed.size),
        Some(crate::cache::dir_size(&entry).expect("the entry is on disk")),
        "the repaired tree was published at the old tree's weight"
    );
}

// TEST_SCENARIO: a repair weighs the stale tree it is about to replace, and a walk of it that cannot finish reports rather than weighing it at nothing: the replacement has not been installed, so the weight the cache already has for the entry stays, and a failed repair does not leave the tree it kept counted at zero. The tree is made unreadable by its mode, so the test holds only where the mode keeps this process out.
#[test]
fn a_repair_that_cannot_weigh_the_stale_tree_keeps_its_weight() {
    use std::os::unix::fs::PermissionsExt;
    if !crate::testdir::mode_keeps_out_the_process() {
        return;
    }
    let f = Fixture::new("repair-unweighed", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = 64 << 20);
    let digest = digest_of(&cache, IMAGE);
    let entry = cache.digest_entry(&digest);
    fs::remove_dir_all(entry.join(ROOTFS_DIR)).unwrap();
    weigh(&cache, &digest, 60 << 20);
    let hidden = entry.join("hidden");
    fs::create_dir(&hidden).unwrap();
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o000)).unwrap();
    fs::write(f.dir.path().join("export-fails"), "").unwrap();

    assert!(
        cache.resolve(IMAGE, &[]).resolved.is_err(),
        "the repair fetched an image whose export fails"
    );
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        locked(&cache.memory)
            .entries
            .get(&entry)
            .map(|weighed| weighed.size),
        Some(60 << 20),
        "the stale tree was charged at nothing before its replacement was installed"
    );
}

// TEST_SCENARIO: a tree the cache cannot weigh is not a tree of no weight, and the cache cannot say what it holds until every tree is weighed: a scan that leaves one out refuses admission instead of charging it at nothing, and it is not recorded as done, so the next admission walks the trees again and weighs one a person has made readable in between. The tree is made unreadable by its mode, so the test holds only where the mode keeps this process out.
#[test]
fn a_scan_that_cannot_weigh_a_tree_refuses_admission_until_it_can() {
    use std::os::unix::fs::PermissionsExt;
    if !crate::testdir::mode_keeps_out_the_process() {
        return;
    }
    let f = Fixture::new("weigh-scan", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = format!("sha256:{}", "a".repeat(64));
    let entry = cache.digest_entry(&digest);
    let hidden = entry.join(ROOTFS_DIR).join("hidden");
    fs::create_dir_all(&hidden).unwrap();
    fs::write(hidden.join("file"), b"x").unwrap();
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o000)).unwrap();

    let refused = cache.admit(UNPACK_MIN).map(drop).unwrap_err();
    assert!(
        format!("{refused:#}").contains("could not weigh the trees"),
        "a tree the scan could not weigh was not what refused the fetch: {refused:#}"
    );
    assert_eq!(
        failure_reason(&refused),
        crate::api::REASON_CACHE_FULL,
        "a node that could not weigh its trees was reported as a bad image: {refused:#}"
    );
    assert!(
        !locked(&cache.memory).measured,
        "a scan that left a tree out was recorded as done"
    );
    assert!(
        !locked(&cache.memory).entries.contains_key(&entry),
        "a tree the scan could not weigh was charged at nothing"
    );

    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o755)).unwrap();
    drop(cache.admit(UNPACK_MIN).expect("every tree weighs now"));
    assert_eq!(
        locked(&cache.memory)
            .entries
            .get(&entry)
            .map(|weighed| weighed.size),
        Some(crate::cache::dir_size(&entry).expect("the tree is on disk")),
        "the tree the walk now finishes was not weighed at what it takes"
    );
}

// TEST_SCENARIO: a caller that proves its access through another repository joins that repository to the entry's origins, and the tree that stays is the one already there: the copy this fetch unpacked is dropped, so what the cache charges the entry is the retained tree's weight, not the weight of a copy nothing boots. A repository that answers a digest with a smaller tree than the one it claims must not weigh in a tree it never installed.
#[test]
fn an_origin_merge_keeps_the_retained_trees_weight() {
    let f = Fixture::new("origin-weighed", ORIGIN_CRANE);
    let cache = f.cache(|c| c.budget = 64 << 20);
    let digest = resolved(cache.resolve(IMAGE, &[CREDENTIAL.to_string()])).digest;
    let entry = cache.digest_entry(&digest);
    weigh(&cache, &digest, 7 << 20);

    let proven = cache.resolve(&format!("mirror.io/x/vm@{digest}"), &[OTHER.to_string()]);
    assert!(proven.fetched.is_some_and(|fetched| fetched.ok));
    assert!(
        read_origin(&entry)
            .unwrap()
            .repositories
            .contains("mirror.io/x/vm"),
        "the merged tree kept no record of the repository that proved its access"
    );
    assert_eq!(
        locked(&cache.memory)
            .entries
            .get(&entry)
            .map(|weighed| weighed.size),
        Some(7 << 20),
        "a merged entry was charged for the copy the fetch dropped"
    );
}

// TEST_SCENARIO: anyone can name a digest under a registry of their own that answers every manifest read. A private tree must not be served, or marked public, because a caller's own repository claims to hold its digest: access is checked against the repositories the tree was fetched from. A caller naming the digest elsewhere proves its access by fetching the digest from there, which a registry that lacks the bytes cannot answer; one that holds them joins the tree's origins, so that caller reuses the tree from then on without fetching it again.
#[test]
fn a_private_entry_is_checked_where_it_came_from() {
    let f = Fixture::new("origin", ORIGIN_CRANE);
    let cache = f.cache(|_| {});
    let digest = resolved(cache.resolve(IMAGE, &[CREDENTIAL.to_string()])).digest;

    let attacker = cache.resolve(&format!("attacker.io/x@{digest}"), &[]);
    assert!(attacker.resolved.is_err(), "a lying registry won the tree");
    assert!(!locked(&cache.memory).public.contains_key(&digest));
    let anonymous = cache
        .resolve(&format!("quay.io/x/vm@{digest}"), &[])
        .resolved
        .unwrap_err();
    assert!(
        anonymous.to_string().contains("private registry"),
        "{anonymous}"
    );
    assert_eq!(f.calls("export"), 1);

    let mirror = format!("mirror.io/x/vm@{digest}");
    let proven = cache.resolve(&mirror, &[OTHER.to_string()]);
    assert!(proven.fetched.is_some_and(|f| f.ok));
    let origins = read_origin(&cache.digest_entry(&digest))
        .unwrap()
        .repositories;
    assert_eq!(
        origins,
        ["mirror.io/x/vm".to_string(), "quay.io/x/vm".to_string()].into()
    );
    let exports = f.calls("export");
    assert!(cache
        .resolve(&mirror, &[OTHER.to_string()])
        .fetched
        .is_none());
    assert_eq!(f.calls("export"), exports);
    assert!(!locked(&cache.memory).public.contains_key(&digest));
}

// TEST_SCENARIO: the node's fetch ceiling is what keeps runners that share its socket from filling the disk with trees nobody may evict. Fetches that start together must not each find the cache under its ceiling: a fetch reserves what its image is taken to unpack to for as long as it runs, and the next is refused, as a capacity problem, while the reserved bytes and its own would take the cache past the ceiling. The reservation is given back when the fetch ends.
#[test]
fn fetches_under_way_count_against_the_ceiling() {
    let f = Fixture::new("in-flight", PUBLIC_CRANE);
    fs::write(f.dir.path().join("size"), (15u64 << 20).to_string()).unwrap();
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let cache = Arc::new(f.cache(|c| {
        c.budget = 64 << 20;
        c.fetch_ceiling = node_fetch_ceiling(64 << 20);
    }));
    let first = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve("quay.io/x/a:1", &[]).resolved.is_ok())
    };
    let started = Instant::now();
    while f.calls("export") == 0 {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "no fetch began"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    let refused = cache.resolve("quay.io/x/b:1", &[]);
    assert_eq!(
        failure_reason(&refused.resolved.unwrap_err()),
        crate::api::REASON_CACHE_FULL
    );
    assert!(refused.fetched.is_none());
    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    assert!(first.join().unwrap());
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// UNIT_BOUNDARY_DESCRIPTION: puts an entry of `bytes` under `digest` into what the cache has weighed, with no tree behind it, so a test sets what the cache holds without unpacking that much.
fn weigh(cache: &ImageCache, digest: &str, bytes: u64) {
    cache.measure().expect("every tree weighs");
    let path = cache.digest_entry(digest);
    locked(&cache.memory).entries.insert(
        path.clone(),
        Entry {
            path,
            size: bytes,
            modified: SystemTime::now(),
        },
    );
}

// TEST_SCENARIO: the ceiling bounds the node disk that held trees take, so it counts the tree a fetch is about to unpack and not only what the cache holds and is fetching already. A cache at its budget admits a fetch that ends exactly at the ceiling and refuses one that would end a byte past it, as a capacity problem that reserves nothing.
#[test]
fn the_ceiling_counts_the_fetch_it_admits() {
    let f = Fixture::new("ceiling-incoming", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 1_000;
        c.fetch_ceiling = node_fetch_ceiling(1_000);
    });
    weigh(&cache, &format!("sha256:{}", "e".repeat(64)), 1_000);

    let refused = cache.admit(501).map(drop).unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
    assert_eq!(locked(&cache.memory).in_flight, 0);
    let admitted = cache.admit(500).expect("a fetch that ends at the ceiling");
    assert_eq!(locked(&cache.memory).in_flight, 500);
    drop(admitted);
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: the kubelet evicts pods once the node's filesystem has less free than its hard-eviction threshold, and evicting them frees nothing the cache wrote, so a fetch has to leave the cache's reserve free and not merely fit in what is free. A fetch that fits in the free space but would end inside the reserve is refused as a capacity problem; with no reserve the same fetch is admitted. The filesystem is a fixed two thirds free with inodes to spare, so only the reserve can refuse the fetch and the host's own disk does not move the answer.
#[test]
fn a_fetch_must_leave_the_reserve_free() {
    let f = Fixture::new("reserve", PUBLIC_CRANE);
    const FREE: u64 = 1 << 40;
    const SIZE: u64 = FREE * 3 / 2;
    let space = statvfs_of(FREE, SIZE, Some((1 << 20, 1 << 20)));
    let need = FREE / 2;
    let open = f.cache(|_| {});
    fetch::seed_statvfs(open.dir(), vec![space]);
    drop(open.admit(need).expect("a fetch that fits with no reserve"));

    let percent = (FREE - need) * 100 / SIZE + 2;
    let cache = f.cache(|c| c.min_free_percent = percent);
    let refused = cache.admit(need).map(drop).unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: a node's filesystem runs out of inodes long before it runs out of bytes, and a tree of small files takes one inode for each: a fetch is refused while fewer than the cache's share of the filesystem's inodes are free, as a capacity problem, and it is refused before anything is evicted, so a cache over its budget does not delete a tree for a fetch it then refuses. The share is the same one the bytes get, so it sits above the kubelet's inode threshold. The test hands the filesystem its raw snapshots, which the cache reads for bytes and inodes the way it reads the kernel's, and one read is all it takes to refuse.
#[test]
fn a_fetch_short_of_inodes_is_refused_before_anything_is_evicted() {
    let f = Fixture::new("inodes-before", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 1 << 20;
        c.min_free_percent = 20;
    });
    let phantom = format!("sha256:{}", "a".repeat(64));
    fs::create_dir_all(cache.digest_entry(&phantom).join(ROOTFS_DIR)).unwrap();
    weigh(&cache, &phantom, 2 << 20);
    fetch::seed_statvfs(
        cache.dir(),
        vec![statvfs_of(1 << 40, 1 << 40, Some((204, 1024)))],
    );

    let deadline = Instant::now() + RESOLVE_DEADLINE;
    let mut trim = Trim::default();
    let refused = cache
        .reserve(UNPACK_MIN, deadline, &mut trim)
        .map(drop)
        .unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
    assert!(
        trim.freed.is_empty(),
        "a tree was evicted for an inode shortage it could not have ended"
    );
    assert!(
        locked(&cache.memory)
            .entries
            .contains_key(&cache.digest_entry(&phantom)),
        "a tree that fit was evicted for an inode shortage"
    );
    assert_eq!(locked(&cache.memory).in_flight, 0);
    assert_eq!(
        fetch::statvfs_reads(cache.dir()),
        1,
        "the shortage was refused without reading the filesystem once"
    );
}

// TEST_SCENARIO: admission asks the filesystem itself, after making room has read it, so a fetch is refused for inodes there too when the room to make is the budget's and not the filesystem's. The inode share is compared without rounding — 205 free of 1024 is above a fifth and is admitted, 204 is not — and a filesystem that keeps no inode count, as btrfs reports 0 of both, is skipped rather than read as full. Each read is counted where the filesystem answers it: one for making room, one for admitting.
#[test]
fn a_fetch_short_of_inodes_is_refused_at_admission_too() {
    let f = Fixture::new("inodes-at-admission", PUBLIC_CRANE);
    let cache = f.cache(|c| c.min_free_percent = 20);
    let ample = statvfs_of(1 << 40, 1 << 40, Some((900, 1024)));
    fetch::seed_statvfs(
        cache.dir(),
        vec![ample, statvfs_of(1 << 40, 1 << 40, Some((204, 1024)))],
    );

    let deadline = Instant::now() + RESOLVE_DEADLINE;
    let mut trim = Trim::default();
    let refused = cache
        .reserve(UNPACK_MIN, deadline, &mut trim)
        .map(drop)
        .unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
    assert_eq!(locked(&cache.memory).in_flight, 0);
    assert_eq!(
        fetch::statvfs_reads(cache.dir()),
        2,
        "making room and admitting each read the filesystem once"
    );

    fetch::seed_statvfs(
        cache.dir(),
        vec![statvfs_of(1 << 40, 1 << 40, Some((205, 1024)))],
    );
    let mut trim = Trim::default();
    drop(
        cache
            .reserve(UNPACK_MIN, deadline, &mut trim)
            .expect("one inode above the share admits the fetch"),
    );
    assert_eq!(locked(&cache.memory).in_flight, 0);

    fetch::seed_statvfs(cache.dir(), vec![statvfs_of(1 << 40, 1 << 40, None)]);
    let mut trim = Trim::default();
    drop(
        cache
            .reserve(UNPACK_MIN, deadline, &mut trim)
            .expect("a filesystem that keeps no inode count admits the fetch"),
    );
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: a deletion already under way gives its inodes back, so a fetch refused for inodes asks the filesystem again instead of refusing at once, and starts no eviction of its own. The deletion is counted rather than weighed, because deleting a tree can free inodes without freeing a block, so a pending-bytes figure of zero still has a deletion to wait for. Nothing here waits on a clock: the second read is the one the test seeded with the inodes the deletion gives back, and it is what admits the fetch.
#[test]
fn an_inode_refusal_waits_out_a_deletion_that_frees_no_bytes() {
    let f = Fixture::new("inodes-wait", PUBLIC_CRANE);
    let cache = f.cache(|c| c.min_free_percent = 20);
    let short = statvfs_of(1 << 40, 1 << 40, Some((10, 1024)));
    let ample = statvfs_of(1 << 40, 1 << 40, Some((900, 1024)));
    fetch::seed_statvfs(cache.dir(), vec![short, ample]);
    cache.deletions.store(1, Ordering::Relaxed);

    let deadline = Instant::now() + RESOLVE_DEADLINE;
    let mut trim = Trim::default();
    let reserved = cache
        .reserve(UNPACK_MIN, deadline, &mut trim)
        .expect("the inodes the deletion gave back");
    assert_eq!(locked(&cache.memory).in_flight, UNPACK_MIN);
    drop(reserved);

    assert_eq!(
        fetch::statvfs_reads(cache.dir()),
        3,
        "the refusal was not read again after the deletion it waited for"
    );
    assert!(
        trim.freed.is_empty(),
        "the fetch evicted a tree of its own while it waited"
    );
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: a fetch is admitted only while `minFreePercent` of the filesystem's inodes are free, and a filesystem that cannot be asked about its room cannot show that share is there at admission: the fetch is refused as out of capacity rather than admitted unchecked, and no reservation is taken. With no share to keep there is nothing to verify, and the same cache admits the fetch, as it always did with the bytes unchecked.
#[test]
fn a_fetch_is_refused_when_the_filesystem_cannot_be_asked() {
    let f = Fixture::new("unaskable", PUBLIC_CRANE);
    let cache = f.cache(|c| c.min_free_percent = 20);
    fs::remove_dir_all(cache.dir()).unwrap();
    let refused = cache.admit(UNPACK_MIN).map(drop).unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
    assert_eq!(locked(&cache.memory).in_flight, 0);

    let open = f.cache(|_| {});
    fs::remove_dir_all(open.dir()).unwrap();
    drop(
        open.admit(UNPACK_MIN)
            .expect("no share to keep, so nothing to ask the filesystem"),
    );
    assert_eq!(locked(&open.memory).in_flight, 0);
}

// TEST_SCENARIO: a deletion can start after a pass has read what is pending and finish before it reads that again, so both of its figures miss the inodes the deletion freed. A pass that saw a deletion finish asks the filesystem again instead of refusing, and the fetch is admitted on what it now reports. Nothing here waits on a clock: the deletion completes inside the pass that is refused for inodes, and the next read is the ample snapshot the test seeded.
#[test]
fn an_inode_refusal_retries_when_a_deletion_completed_during_the_pass() {
    let f = Fixture::new("inodes-completed", PUBLIC_CRANE);
    let cache = f.cache(|c| c.min_free_percent = 20);
    let short = statvfs_of(1 << 40, 1 << 40, Some((10, 1024)));
    let ample = statvfs_of(1 << 40, 1 << 40, Some((900, 1024)));
    fetch::seed_statvfs(cache.dir(), vec![short, ample]);
    {
        let deleted = cache.deleted.clone();
        *locked(&cache.at_pass) = Some(Box::new(move || {
            deleted.fetch_add(1, Ordering::Relaxed);
        }));
    }

    let deadline = Instant::now() + RESOLVE_DEADLINE;
    let mut trim = Trim::default();
    let reserved = cache
        .reserve(UNPACK_MIN, deadline, &mut trim)
        .expect("the inodes the deletion freed");
    assert_eq!(locked(&cache.memory).in_flight, UNPACK_MIN);
    drop(reserved);

    assert_eq!(
        fetch::statvfs_reads(cache.dir()),
        3,
        "the pass that saw a deletion finish did not ask the filesystem again"
    );
    assert!(trim.freed.is_empty(), "the fetch evicted a tree of its own");
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: two fetches admitted at the same moment must not both be counted against one room. With room under the ceiling for one of them, and then with room on the disk for one of them, two admissions racing each other let exactly one through; the second is admitted once the first gives its reservation back.
#[test]
fn two_fetches_at_once_do_not_share_one_room() {
    let race = |cache: &ImageCache, need: u64| {
        let start = std::sync::Barrier::new(2);
        let admitted = std::thread::scope(|s| {
            let racers: Vec<_> = (0..2)
                .map(|_| {
                    s.spawn(|| {
                        start.wait();
                        cache.admit(need)
                    })
                })
                .collect();
            racers
                .into_iter()
                .map(|racer| racer.join().unwrap())
                .collect::<Vec<_>>()
        });
        assert_eq!(
            admitted.iter().filter(|a| a.is_ok()).count(),
            1,
            "both fetches were admitted on one room"
        );
        drop(admitted);
        drop(
            cache
                .admit(need)
                .expect("the room the first fetch gave back"),
        );
    };

    let f = Fixture::new("race", PUBLIC_CRANE);
    let ceiling = f.cache(|c| {
        c.budget = 1_000;
        c.fetch_ceiling = node_fetch_ceiling(1_000);
    });
    weigh(&ceiling, &format!("sha256:{}", "e".repeat(64)), 1_000);
    race(&ceiling, 300);

    let disk = f.cache(|_| {});
    let free = fetch::disk_space(disk.dir()).expect("statvfs answers").free;
    race(&disk, free / 10 * 6);
}

// TEST_SCENARIO: an image whose manifest cannot be read has no size to reserve, so it takes what is left under the ceiling, and its unpack is capped there: the ceiling holds without refusing an image that fits. One that unpacks past what is left is stopped, leaves no tree, and is refused as the node's capacity problem, not as a broken image, because less room than half its budget allows is what stopped it; one that fits boots.
#[test]
fn an_image_of_unknown_size_takes_what_is_left_under_the_ceiling() {
    let f = Fixture::new("unknown-size", PUBLIC_CRANE);
    fs::write(f.dir.path().join("manifest"), "not a manifest").unwrap();
    let cache = f.cache(|c| {
        c.budget = 128 << 20;
        c.fetch_ceiling = node_fetch_ceiling(128 << 20);
    });
    let held = format!("sha256:{}", "e".repeat(64));
    fs::create_dir_all(cache.digest_entry(&held).join(ROOTFS_DIR)).unwrap();
    weigh(&cache, &held, 160 << 20);
    cache.hold(&[held].into()).unwrap();

    fs::write(f.dir.path().join("inflate"), (40u64 << 20).to_string()).unwrap();
    let error = cache
        .resolve("quay.io/x/large:1", &[])
        .resolved
        .unwrap_err();
    assert_eq!(
        failure_reason(&error),
        crate::api::REASON_CACHE_FULL,
        "{error:#}"
    );
    assert_eq!(scratch_trees(&cache), 0);
    assert_eq!(locked(&cache.memory).in_flight, 0);

    fs::write(f.dir.path().join("inflate"), (8u64 << 20).to_string()).unwrap();
    assert!(cache.resolve("quay.io/x/small:1", &[]).resolved.is_ok());
}

// TEST_SCENARIO: an image whose size cannot be read has no measured need, and taking the whole budget for it would evict every tree nobody holds and count the node's disk against every other fetch, for an image that may be small. It makes room for half the budget and reserves that, so trees already inside the budget stay where they are and other fetches are not refused on its behalf.
#[test]
fn an_image_of_unknown_size_makes_room_for_half_the_budget() {
    const UNIT: u64 = 1 << 20;
    let f = Fixture::new("unknown-size-room", PUBLIC_CRANE);
    fs::write(f.dir.path().join("manifest"), "not a manifest").unwrap();
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let cache = Arc::new(f.cache(|c| c.budget = 64 * UNIT as i64));
    let older = format!("sha256:{}", "a".repeat(64));
    let newer = format!("sha256:{}", "b".repeat(64));
    weigh(&cache, &older, 16 * UNIT);
    weigh(&cache, &newer, 16 * UNIT);

    let fetching = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve("quay.io/x/unknown:1", &[]))
    };
    let started = Instant::now();
    while f.calls("export") == 0 {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "no fetch began"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(
        locked(&cache.memory).in_flight,
        32 * UNIT,
        "an image of unknown size reserved more than half the budget"
    );
    let entries = locked(&cache.memory).entries.clone();
    assert!(
        entries.contains_key(&cache.digest_entry(&older))
            && entries.contains_key(&cache.digest_entry(&newer)),
        "a fetch of unknown size evicted a tree that fit beside it"
    );

    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    assert!(fetching.join().unwrap().resolved.is_ok());
    assert_eq!(locked(&cache.memory).in_flight, 0);
}

// TEST_SCENARIO: half a budget smaller than the least an unpack is taken to stream leaves no room an eviction could make for an image whose size cannot be read, so the fetch is refused as an image this cache cannot serve, before anything is evicted, rather than admitted with its cap rounded up past what the budget leaves. It downloads nothing.
#[test]
fn an_image_of_no_known_size_is_refused_before_anything_is_evicted() {
    let f = Fixture::new("unknown-size-floor", PUBLIC_CRANE);
    fs::write(f.dir.path().join("manifest"), "not a manifest").unwrap();
    let cache = f.cache(|c| c.budget = (UNPACK_MIN + UNPACK_MIN / 2) as i64);
    let unheld = format!("sha256:{}", "a".repeat(64));
    weigh(&cache, &unheld, UNPACK_MIN);

    let refused = cache.resolve("quay.io/x/unknown:1", &[]);
    let error = refused.resolved.unwrap_err();
    assert_eq!(
        failure_reason(&error),
        REASON_IMAGE_UNAVAILABLE,
        "{error:#}"
    );
    assert!(refused.fetched.is_none(), "a fetch with no room was begun");
    assert_eq!(locked(&cache.memory).in_flight, 0);
    assert_eq!(scratch_trees(&cache), 0);
    assert!(
        locked(&cache.memory)
            .entries
            .contains_key(&cache.digest_entry(&unheld)),
        "a tree that fit was evicted for a fetch that was then refused"
    );
}

// TEST_SCENARIO: an image whose size cannot be read and unpacks past half the budget is a hard limit of the cache, not the node's pressure: with room to spare it is refused as an image the cache cannot serve, so nothing promises a retry or a hibernation over room that evicting every tree could not give.
#[test]
fn an_image_of_no_known_size_past_half_the_budget_is_an_image_problem() {
    const UNIT: u64 = 1 << 20;
    let f = Fixture::new("unknown-size-cap", PUBLIC_CRANE);
    fs::write(f.dir.path().join("manifest"), "not a manifest").unwrap();
    fs::write(f.dir.path().join("inflate"), (40 * UNIT).to_string()).unwrap();
    let cache = f.cache(|c| c.budget = 64 * UNIT as i64);

    let error = cache
        .resolve("quay.io/x/large:1", &[])
        .resolved
        .unwrap_err();
    assert_eq!(
        failure_reason(&error),
        REASON_IMAGE_UNAVAILABLE,
        "{error:#}"
    );
    assert!(
        error
            .to_string()
            .contains(&format!("more than {} bytes", 32 * UNIT)),
        "{error:#}"
    );
    assert_eq!(scratch_trees(&cache), 0);
}

// TEST_SCENARIO: an evicted tree is deleted on a thread of its own, and statvfs already reports the part of it that is gone, so counting the whole tree as free as well would lend the same bytes to two fetches. A fetch that fits only if the tree still being deleted is counted again is refused.
#[test]
fn space_still_being_deleted_is_not_lent_to_a_fetch() {
    let f = Fixture::new("deleting", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let free = fetch::disk_space(cache.dir())
        .expect("statvfs answers")
        .free;
    cache.reclaiming.store(free, Ordering::Relaxed);
    let refused = cache.admit(free + free / 2).map(drop).unwrap_err();
    assert_eq!(failure_reason(&refused), crate::api::REASON_CACHE_FULL);
}

// TEST_SCENARIO: making room takes one target for the budget, the ceiling and the filesystem's own room, worked out from one snapshot before anything is deleted: a pass that instead evicted for the budget and then worked out the disk's shortfall again would count the bytes it had just freed as none, and take another tree for room the fetch already had. Three unheld trees of equal weight, a fetch of two, and a filesystem reporting nothing free: two trees are enough, and a third must stay.
#[test]
fn make_room_takes_one_target_for_the_budget_and_the_disk() {
    const TREE: u64 = 8 << 20;
    let f = Fixture::new("one-target", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = (TREE * 4) as i64);
    fetch::seed_statvfs(
        cache.dir(),
        vec![statvfs_of(0, 1 << 40, Some((1 << 20, 1 << 20)))],
    );
    for name in ['a', 'b', 'c'] {
        weigh(
            &cache,
            &format!("sha256:{}", name.to_string().repeat(64)),
            TREE,
        );
    }

    let trim = cache
        .make_room(TREE * 2)
        .expect("the filesystem answers about its room");
    assert_eq!(
        trim.freed.len(),
        2,
        "the pass took a tree for room the fetch already had"
    );
    assert_eq!(
        trim.freed.iter().sum::<u64>(),
        TREE * 2,
        "the pass freed more than the room the disk was short of"
    );
}

// TEST_SCENARIO: an eviction target worked out from what the cache holds is only as good as the scan behind it: a scan that could not weigh every tree reads as an empty cache, and a one-byte target would then empty every unheld image. So a fetch that needs room is refused on a scan that did not finish, and no target is planned from it. The tree is made unreadable by its mode, so the test holds only where the mode keeps this process out.
#[test]
fn make_room_takes_no_target_from_a_scan_that_did_not_finish() {
    use std::os::unix::fs::PermissionsExt;
    if !crate::testdir::mode_keeps_out_the_process() {
        return;
    }
    let f = Fixture::new("one-target-scan", PUBLIC_CRANE);
    let cache = f.cache(|c| c.budget = 64 << 20);
    let entry = cache.digest_entry(&format!("sha256:{}", "a".repeat(64)));
    let hidden = entry.join(ROOTFS_DIR).join("hidden");
    fs::create_dir_all(&hidden).unwrap();
    fs::write(hidden.join("file"), b"x").unwrap();
    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o000)).unwrap();
    fetch::seed_statvfs(
        cache.dir(),
        vec![statvfs_of(0, 1 << 40, Some((1 << 20, 1 << 20)))],
    );

    let refused = cache.make_room(UNPACK_MIN).unwrap_err();
    let reads = fetch::statvfs_reads(cache.dir());

    fs::set_permissions(&hidden, fs::Permissions::from_mode(0o755)).unwrap();
    assert_eq!(
        failure_reason(&refused),
        crate::api::REASON_CACHE_FULL,
        "a node that could not weigh its trees was reported as a bad image: {refused:#}"
    );
    assert_eq!(
        reads, 0,
        "the filesystem was read for its room before the trees were weighed"
    );
}

// TEST_SCENARIO: a disk that the reserve and the fetches under way already overdraw is short of the whole way back, not only of the next fetch's own size, so eviction before that fetch takes unheld trees for both. With reservations past what statvfs reports free, making room for a fetch evicts the tree that covers the fetch and the newer one that covers the gap.
#[test]
fn eviction_makes_up_the_whole_shortfall_on_the_disk() {
    let f = Fixture::new("overdrawn", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let free = fetch::disk_space(cache.dir())
        .expect("statvfs answers")
        .free;
    weigh(&cache, &format!("sha256:{}", "a".repeat(64)), UNPACK_MIN);
    std::thread::sleep(Duration::from_millis(10));
    weigh(&cache, &format!("sha256:{}", "b".repeat(64)), UNPACK_MIN);
    locked(&cache.memory).in_flight = free + 4 * UNPACK_MIN;

    let trim = cache.make_room(UNPACK_MIN).expect("the disk has room");
    assert_eq!(
        trim.freed.len(),
        2,
        "eviction made room for the fetch alone and left the disk overdrawn"
    );
}

// TEST_SCENARIO: an unpack is never capped under UNPACK_MIN, so a fetch whose layers read smaller reserves that much too: the bytes it may write and the bytes it holds against the ceiling and the disk are the same, or several small images could each write past what they reserved.
#[test]
fn a_fetch_reserves_all_it_may_unpack() {
    let f = Fixture::new("reserve-floor", PUBLIC_CRANE);
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let cache = Arc::new(f.cache(|_| {}));
    let fetch = {
        let cache = cache.clone();
        std::thread::spawn(move || cache.resolve(IMAGE, &[]).resolved.is_ok())
    };
    let started = Instant::now();
    while f.calls("export") == 0 {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "no fetch began"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
    assert_eq!(locked(&cache.memory).in_flight, UNPACK_MIN);
    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    assert!(fetch.join().unwrap());
}

// TEST_SCENARIO: fetches under way take room under the ceiling, and the next fetch evicts a tree nobody holds to get room of its own rather than be refused while that tree sits there, though the cache is inside its budget with it. Two fetches of 400 units are held mid-export beside an unheld tree of 500, under a ceiling of 1500: a third of 400 fits only once that tree is gone. A unit is 64 KiB, so a fetch is past the least any fetch reserves.
#[test]
fn a_fetch_evicts_past_the_budget_for_room_under_the_ceiling() {
    let f = Fixture::new("ceiling-evicts", PUBLIC_CRANE);
    const UNIT: u64 = 64 << 10;
    fs::write(f.dir.path().join("size"), (100 * UNIT).to_string()).unwrap();
    fs::write(f.dir.path().join("hold-export"), "").unwrap();
    let cache = Arc::new(f.cache(|c| {
        c.budget = 1_000 * UNIT as i64;
        c.fetch_ceiling = node_fetch_ceiling(1_000 * UNIT as i64);
    }));
    let unheld = format!("sha256:{}", "e".repeat(64));
    weigh(&cache, &unheld, 500 * UNIT);
    let started = Instant::now();
    let fetches: Vec<_> = ["a", "b", "c"]
        .into_iter()
        .enumerate()
        .map(|(n, name)| {
            let fetch = {
                let cache = cache.clone();
                std::thread::spawn(move || cache.resolve(&format!("quay.io/x/{name}:1"), &[]))
            };
            while f.calls("export") <= n {
                assert!(
                    started.elapsed() < Duration::from_secs(60),
                    "fetch {name} never began: refused while a tree nobody holds was there to evict"
                );
                std::thread::sleep(Duration::from_millis(5));
            }
            fetch
        })
        .collect();
    assert_eq!(locked(&cache.memory).in_flight, 1_200 * UNIT);
    assert!(!locked(&cache.memory)
        .entries
        .contains_key(&cache.digest_entry(&unheld)));
    fs::remove_file(f.dir.path().join("hold-export")).unwrap();
    for fetch in fetches {
        assert!(fetch.join().unwrap().resolved.is_ok());
    }
}

// TEST_SCENARIO: a hold is how eviction knows a tree is in use, and every runner of the install on the node can make the service resolve any digest. A resolve that fails leaves nothing on disk and so holds nothing, or naming digests that do not exist would grow what the service remembers without bound.
#[test]
fn a_resolve_that_fails_holds_nothing() {
    let f = Fixture::new("hold-failed", PUBLIC_CRANE);
    fs::write(f.dir.path().join("export-fails"), "").unwrap();
    let cache = f.cache(|_| {});
    let digest = format!("sha256:{}", "c".repeat(64));
    let failed = cache.resolve(&format!("quay.io/x/vm@{digest}"), &[]);
    let error = failed.resolved.unwrap_err();
    assert_eq!(
        failure_reason(&error),
        REASON_IMAGE_UNAVAILABLE,
        "{error:#}"
    );
    assert!(failed.fetched.is_some_and(|f| !f.ok));
    assert!(locked(&cache.memory).holds.is_empty());
    assert_eq!(scratch_trees(&cache), 0);
}

// TEST_SCENARIO: what a fetch may unpack is what the cache reserved for it, so a small image whose layers inflate cannot fill the disk the cache shares with every machine. An image within its reservation unpacks whole; one past it is stopped, leaves no partial tree, and is reported as an image problem naming the cap, not as a boot to retry.
#[test]
fn an_image_that_inflates_past_its_reservation_is_refused() {
    let f = Fixture::new("inflate", PUBLIC_CRANE);
    fs::write(f.dir.path().join("size"), "8000000").unwrap();
    fs::write(f.dir.path().join("inflate"), "16000000").unwrap();
    let cache = f.cache(|_| {});
    let fits = resolved(cache.resolve("quay.io/x/fits:1", &[]));
    let rootfs = cache.digest_entry(&fits.digest).join(ROOTFS_DIR);
    assert_eq!(fs::read(rootfs.join("hello")).unwrap(), b"rootfs\n");
    assert_eq!(fs::metadata(rootfs.join("bomb")).unwrap().len(), 16_000_000);

    fs::write(f.dir.path().join("inflate"), "48000000").unwrap();
    let refused = cache.resolve("quay.io/x/bomb:1", &[]);
    let error = refused.resolved.unwrap_err();
    assert_eq!(failure_reason(&error), REASON_IMAGE_UNAVAILABLE);
    let cap = 8_000_000 * fetch::UNPACKED_RATIO;
    assert!(
        error
            .to_string()
            .contains(&format!("more than {cap} bytes")),
        "{error:#}"
    );
    assert_eq!(scratch_trees(&cache), 0);
}

// TEST_SCENARIO: an image is reserved and capped at what its layers unpack to, read from each gzip layer's trailer, not at a multiple of what they weigh. A layer of 100 KB whose trailer says 20 MB unpacks 20 MB within its reservation, where four times its blob, floored at 16 MiB, would refuse it; 30 MB is refused, naming the measured cap. A registry that refuses the ranged read, sending the whole blob, leaves the estimate, and the same image is refused under it. The trailer read carries the token crane got from the credential that read the config.
#[test]
fn an_image_is_reserved_at_what_its_gzip_trailers_say() {
    let f = Fixture::new("isize", PUBLIC_CRANE);
    let mut blob = vec![0u8; 100_000];
    blob[100_000 - 4..].copy_from_slice(&20_000_000u32.to_le_bytes());
    let honoured = Arc::new(Mutex::new(0usize));
    let port = {
        let (blob, honoured) = (blob.clone(), honoured.clone());
        crate::testdir::http_stub(move |head| {
            assert!(
                head.to_ascii_lowercase()
                    .contains("authorization: bearer t0k"),
                "{head}"
            );
            *locked(&honoured) += 1;
            crate::testdir::ranged(head, &blob)
        })
    };
    let refuses = crate::testdir::http_stub(move |_| crate::testdir::ranged("", &blob));
    fs::write(
        f.dir.path().join("manifest"),
        format!(
            r#"{{"config":{{"size":1}},"layers":[{{"mediaType":"application/vnd.oci.image.layer.v1.tar+gzip","digest":"sha256:{}","size":100000}}]}}"#,
            "a".repeat(64)
        ),
    )
    .unwrap();
    fs::write(f.dir.path().join("inflate"), "20000000").unwrap();
    let cache = f.cache(|_| {});
    let fits = resolved(cache.resolve(&format!("127.0.0.1:{port}/x/fits:1"), &[]));
    let rootfs = cache.digest_entry(&fits.digest).join(ROOTFS_DIR);
    assert_eq!(fs::metadata(rootfs.join("bomb")).unwrap().len(), 20_000_000);
    assert_eq!(*locked(&honoured), 1);

    let unmeasured = cache.resolve(&format!("127.0.0.1:{refuses}/x/fits:1"), &[]);
    let error = unmeasured.resolved.unwrap_err();
    assert!(
        error
            .to_string()
            .contains(&format!("more than {UNPACK_MIN} bytes")),
        "{error:#}"
    );

    fs::write(f.dir.path().join("inflate"), "30000000").unwrap();
    let refused = cache.resolve(&format!("127.0.0.1:{port}/x/bomb:1"), &[]);
    let error = refused.resolved.unwrap_err();
    assert_eq!(failure_reason(&error), REASON_IMAGE_UNAVAILABLE);
    let cap = fetch::layer_estimate(
        "application/vnd.oci.image.layer.v1.tar+gzip",
        100_000,
        Some(20_000_000),
    );
    assert!(
        error
            .to_string()
            .contains(&format!("more than {cap} bytes")),
        "{error:#}"
    );
    assert_eq!(scratch_trees(&cache), 0);
}
// TEST_SCENARIO: a trailer counts only the last member of a gzip stream, so a layer of several members reads short of what it unpacks to. Its fetch passes the measured cap and is fetched again at four times its blob, which holds it; an image that passes that too is refused after the one retry.
#[test]
fn an_image_that_unpacks_past_its_trailers_is_fetched_again_at_the_estimate() {
    let f = Fixture::new("short-isize", PUBLIC_CRANE);
    let mut blob = vec![0u8; 8_000_000];
    blob[8_000_000 - 4..].copy_from_slice(&8_000_000u32.to_le_bytes());
    let port = crate::testdir::http_stub(move |head| crate::testdir::ranged(head, &blob));
    fs::write(
        f.dir.path().join("manifest"),
        format!(
            r#"{{"config":{{"size":1}},"layers":[{{"mediaType":"application/vnd.oci.image.layer.v1.tar+gzip","digest":"sha256:{}","size":8000000}}]}}"#,
            "a".repeat(64)
        ),
    )
    .unwrap();
    fs::write(f.dir.path().join("inflate"), "20000000").unwrap();
    let cache = f.cache(|_| {});
    let fits = resolved(cache.resolve(&format!("127.0.0.1:{port}/x/multi:1"), &[]));
    let rootfs = cache.digest_entry(&fits.digest).join(ROOTFS_DIR);
    assert_eq!(fs::metadata(rootfs.join("bomb")).unwrap().len(), 20_000_000);
    assert_eq!(f.calls("export"), 2, "the short fetch was not retried");

    fs::write(f.dir.path().join("inflate"), "40000000").unwrap();
    let refused = cache.resolve(&format!("127.0.0.1:{port}/x/huge:1"), &[]);
    let error = refused.resolved.unwrap_err();
    assert_eq!(failure_reason(&error), REASON_IMAGE_UNAVAILABLE);
    assert!(
        error.to_string().contains(&format!(
            "more than {} bytes",
            8_000_000 * fetch::UNPACKED_RATIO
        )),
        "{error:#}"
    );
    assert_eq!(f.calls("export"), 4);
    assert_eq!(scratch_trees(&cache), 0);
}

// TEST_SCENARIO: a tree is no longer flushed as it is unpacked, because a flush of the whole filesystem stalls every machine disk on it. What keeps a host crash from serving a tree cut short is the boot its origin records: a tree recorded as unflushed in another boot is fetched again, never booted. On a host with a boot ID a fetch records its own boot, and the flush at close clears the record, so a clean reboot keeps the tree.
#[test]
fn a_tree_never_flushed_before_a_host_crash_is_fetched_again() {
    let f = Fixture::new("unflushed", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = digest_of(&cache, IMAGE);
    let entry = cache.digest_entry(&digest);
    if let Some(boot) = boot_id() {
        assert_eq!(read_origin(&entry).unwrap().unflushed, Some(boot));
        cache.flush();
        assert_eq!(
            read_origin(&entry).unwrap().unflushed,
            None,
            "the flush left the tree unflushed"
        );
    }
    let mut origin = read_origin(&entry).unwrap();
    origin.unflushed = Some("a boot before the host crashed".into());
    fs::write(
        entry.join(ORIGIN_FILE),
        serde_json::to_vec(&origin).unwrap(),
    )
    .unwrap();
    let pinned = format!("quay.io/x/vm@{digest}");
    let again = cache.resolve(&pinned, &[]);
    assert!(
        again.fetched.is_some_and(|f| f.ok),
        "a tree a crash may have cut short was booted"
    );
    assert_ne!(
        read_origin(&entry).unwrap().unflushed.as_deref(),
        Some("a boot before the host crashed")
    );
}

// TEST_SCENARIO: on a node cache a private image's boot asked the registry twice — an anonymous read, then the caller's credential — on every create, under the entry's gate, so a fleet of creates waited on each other's probes. A grant is remembered per digest and credential for the freshness window, as is an anonymous read that failed, so the next create of that image asks nothing. Another credential is still checked, and still refused when the registry refuses it.
#[test]
fn a_private_entry_granted_once_boots_again_without_asking() {
    let f = Fixture::new("private-memo", PRIVATE_CRANE);
    let cache = f.cache(|_| {});
    let credential = [CREDENTIAL.to_string()];
    let digest = resolved(cache.resolve(IMAGE, &credential)).digest;
    let pinned = format!("quay.io/x/vm@{digest}");
    let probes = f.calls("digest");
    assert!(cache.resolve(&pinned, &credential).resolved.is_ok());
    let first = f.calls("digest") - probes;
    assert_eq!(first, 2, "an anonymous read, then the credential");
    assert!(cache.resolve(&pinned, &credential).resolved.is_ok());
    assert_eq!(
        f.calls("digest") - probes,
        first,
        "a remembered grant asked the registry again"
    );

    assert!(cache
        .resolve(&pinned, &[OTHER.to_string()])
        .resolved
        .is_err());
    assert_eq!(
        f.calls("digest") - probes,
        first + 2,
        "a refusal must read anonymously again, after the credential"
    );

    let stale = f.cache(|c| c.ref_fresh = Duration::ZERO);
    assert!(stale.resolve(&pinned, &credential).resolved.is_ok());
    assert!(stale.resolve(&pinned, &credential).resolved.is_ok());
    assert_eq!(
        f.calls("digest") - probes,
        first + 2 + 4,
        "a lapsed grant was not asked again"
    );
}

// TEST_SCENARIO: an anonymous read that fails because the registry timed out reads the same as one refused, and is remembered as private. A public image must still boot for a caller with no credential once the registry answers again, so a refusal reads anonymously again rather than trusting what it remembered.
#[test]
fn a_transient_anonymous_failure_does_not_refuse_a_public_image() {
    let f = Fixture::new("transient", PUBLIC_CRANE);
    let cache = f.cache(|_| {});
    let digest = digest_of(&cache, IMAGE);
    let pinned = format!("quay.io/x/vm@{digest}");
    locked(&cache.memory).public.remove(&digest);
    fs::write(f.dir.path().join("registry-down"), "").unwrap();
    assert!(cache.resolve(&pinned, &[]).resolved.is_err());
    assert!(locked(&cache.memory).private.contains_key(&digest));
    fs::remove_file(f.dir.path().join("registry-down")).unwrap();
    assert!(
        cache.resolve(&pinned, &[]).resolved.is_ok(),
        "a remembered failed read refused a public image"
    );
}

// TEST_SCENARIO: a fetch that does not fit used to start anyway and evict only once it had succeeded, so a disk or budget it filled failed the fetch while unheld trees sat there. Unheld entries are evicted before the download starts, against what the image takes unpacked rather than its compressed size, so the room is there even when the fetch then fails. The evicted tree is deleted off the resolve's thread and is gone soon after.
#[test]
fn a_fetch_evicts_what_it_needs_before_it_downloads() {
    let f = Fixture::new("room-first", PUBLIC_CRANE);
    let cache = f.cache(|c| {
        c.budget = 100;
        c.hold_lease = Duration::ZERO;
    });
    let old = digest_of(&cache, "quay.io/x/a:1");
    fs::write(f.dir.path().join("size"), "1000").unwrap();
    fs::write(f.dir.path().join("export-fails"), "").unwrap();
    let failed = cache.resolve("quay.io/x/b:1", &[]);
    assert!(failed.resolved.is_err());
    let report = failed.fetched.expect("the fetch ran");
    assert_eq!(
        report.freed.len(),
        1,
        "nothing was evicted before the fetch"
    );
    assert!(!cache.digest_entry(&old).exists());
    let started = Instant::now();
    while scratch_trees(&cache) > 0 || cache.reclaiming.load(Ordering::Relaxed) > 0 {
        assert!(
            started.elapsed() < Duration::from_secs(60),
            "the evicted tree was never deleted"
        );
        std::thread::sleep(Duration::from_millis(5));
    }
}

// TEST_SCENARIO: a fetch keeps nothing when it fails, so a preloaded image that cannot unpack would be downloaded whole again on every pass, forever. A digest whose fetch failed waits out its retry before the next fetch, and the wait grows with each failure. The wait belongs to the digest: a tag that moves to a new image is fetched on the next pass.
#[test]
fn a_preload_that_fails_waits_before_it_fetches_again() {
    let f = Fixture::new("preload-retry", PUBLIC_CRANE);
    fs::write(f.dir.path().join("export-fails"), "").unwrap();
    let cache = f.cache(|c| c.pins = vec![IMAGE.into()]);
    cache.preload(&[]);
    cache.preload(&[]);
    assert_eq!(
        f.calls("export"),
        1,
        "a failed preload was fetched again at once"
    );
    assert_eq!(preload_retry(1), PRELOAD_RETRY);
    assert_eq!(preload_retry(2), PRELOAD_RETRY * 2);
    assert_eq!(preload_retry(40), PRELOAD_RETRY_MAX);

    fs::remove_file(f.dir.path().join("export-fails")).unwrap();
    fs::write(f.dir.path().join("moved"), "v2").unwrap();
    cache.preload(&[]);
    assert_eq!(
        f.calls("export"),
        2,
        "a moved tag waited out the old digest's retry"
    );
    assert!(locked(&cache.memory).preload_failures.is_empty());
}
