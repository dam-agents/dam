use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::ops::RangeInclusive;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use tokio_util::sync::CancellationToken;
use tokio_util::task::TaskTracker;

use crate::api::{
    CpuUsage, MachineSpec, MachineStatus, MachineUsage, MemoryUsage, RunnerImageCache,
    RunnerPressure, RunnerUsage, SeedResult, State, StorageUsage, REASON_AWAITING_ALLOCATION,
    REASON_BOOT_FAILED, REASON_COPYING_DISK, REASON_HOME_FULL, REASON_OOM_KILLED,
    REASON_OUT_OF_CAPACITY, REASON_SECCOMP_KILLED, REASON_STORAGE_FULL, STATE_RUNNING,
};
use crate::cache::{self, pinned_digest};
use crate::capability::Verified;
use crate::capacity::Capacity;
use crate::console::{
    home_full, kernel_since, room_full, with_console, SLOW_BOOT, SLOW_BOOT_AFTER,
};
use crate::fetch::{failure_reason, seed_missing, unusable};
use crate::forward::{healthy, Forwarder, Listen, LOOPBACK_OFFSET};
use crate::imagecache::{Images, Resolved, ROOTFS_DIR};
use crate::launch::{read_launch, ImageLaunch};
use crate::link::{Links, Role};
use crate::locked;
use crate::metrics::{Gauges, Metrics};
use crate::plan::{
    admissible, gateway_port_admissible, quiet_limit, reads_ready, step, Action, Health,
};
use crate::runtime::{ended, redact, Ended, ImageTree, Machine, Runtime, Update};
use crate::share::{self, write_share, SeedFile, SHARE_DIR};
use crate::state::{
    self, is_image_ref, is_machine_id, machine_dir, read_spec, write_spec, IMAGE_DIGEST_FILE,
};
use crate::storage::StorageUse;

// UNIT_BOUNDARY_DESCRIPTION: the machine API behind the HTTP layer: one persistent microVM per vm Agent, converged on the latest spec the controller sent. A PUT stores that spec and makes sure one worker is converging the machine; the worker takes one whole action at a time, and GET reports the action in flight as the machine's state. What a machine is survives the runner on disk — its spec, its port, its share. What the runner is doing to it lives in one entry per machine here and is lost with the process.

// UNIT_BOUNDARY_DESCRIPTION: how often the health prober asks the runtime and the guest about a machine. A machine on its way up is asked often, because the time between its guest answering and the controller hearing of it is the last part of a wake the user waits for. A boot younger than SLOW_BOOT_AFTER is asked every FRESH_BOOT_PROBE: the probe is a connect to a loopback port, cheap but not free, so the tight cadence is kept to the minute in which a guest normally answers. An older boot, or an action that has not started a boot yet, is asked every BOOT_PROBE. A steady one is asked every STEADY_PROBE: a missed answer there only counts towards an unhealthy restart, the soonest of them several misses away (see plan::quiet_limit). A stopped or absent machine is not asked at all, since only an action changes it.
pub const FRESH_BOOT_PROBE: Duration = Duration::from_millis(100);
pub const BOOT_PROBE: Duration = Duration::from_millis(500);
pub const STEADY_PROBE: Duration = Duration::from_secs(10);

// UNIT_BOUNDARY_DESCRIPTION: how often the prober comes back to a machine whose port is not published: its own cadence or this, whichever is shorter, for as long as the port stays unpublished and with no retry limit. The probe is the full one, so a port that never binds keeps the guest's health checked too.
const REPUBLISH_PROBE: Duration = Duration::from_secs(1);
const PROBE_TICK: Duration = Duration::from_millis(50);
const PROBES_IN_FLIGHT: usize = 16;

// UNIT_BOUNDARY_DESCRIPTION: the longest a status read waits for the machine's status to change.
pub const STATUS_WAIT_CAP: Duration = Duration::from_secs(30);

// UNIT_BOUNDARY_DESCRIPTION: how long closing the runner waits for the actions already running. They are cancelled first, so the wait covers only work that does not answer cancellation — a VMM call cannot be interrupted part-way.
pub const CLOSE_GRACE: Duration = Duration::from_secs(30);

// UNIT_BOUNDARY_DESCRIPTION: how long closing the runner gives its running machines to stop, all at once, after the actions have ended. A machine is a VMM process of this pod: left running, it is killed with the pod, its guest page cache unwritten. A stop signals the workload, has the guest quiesce its disks and then powers it off, which takes seconds; the rest of this window is for a guest slow to confirm. CLOSE_GRACE and this together must fit inside the termination grace the controller gives the runner pod.
pub const STOP_ON_CLOSE: Duration = Duration::from_secs(40);

// UNIT_BOUNDARY_DESCRIPTION: how long a delete waits for the action in flight on its machine. The delete cancels that action's fetch first, so the wait covers only a VMM call. It stays under the controller's twenty-second request timeout: a delete still waiting then answers 503, and the controller asks again on its next reconcile.
pub const DELETE_WAIT: Duration = Duration::from_secs(15);

// UNIT_BOUNDARY_DESCRIPTION: the longest the runner waits on one start, stop or delete call into the runtime. None of them can be interrupted, and a VMM stuck in the kernel can hold one forever, which would hold the machine's worker, and every delete of it, with it. Past this the call is reported failed and left to finish on its own thread; the runtime's own lock on the machine keeps the next call from running beside it, and a delete waits for it only DELETE_WAIT, as for any call in flight, rather than queue behind it on that lock. The longest legitimate call is a start that boots small and grows: the guest may take smolvm's 180 s to answer, putting the added RAM online 130 s and plugging it RAM_PLUG_WAIT, and a grow that fails then stops the guest, at most platform-init's 15 s for the workload and smolvm's 120 s for the flush, and boots it again whole, up to 180 s more; that is about 11 min, which 12 min covers. A seed's restore runs after the guest answers, so no call waits on it.
pub const RUNTIME_CALL_LIMIT: Duration = Duration::from_secs(12 * 60);

// UNIT_BOUNDARY_DESCRIPTION: how often the runner names the digests its machines boot to the image cache again. Well inside HOLD_LEASE, so one missed refresh never lets a hold lapse.
pub const HOLD_REFRESH: Duration = Duration::from_secs(60);

// UNIT_BOUNDARY_DESCRIPTION: how often the runner looks at how full its claim is, and asks its guests to give back scratch while it is short. A machine is refused on a critical claim by a look at the time of the request, not at this cadence.
pub const STORAGE_CHECK: Duration = Duration::from_secs(30);

// UNIT_BOUNDARY_DESCRIPTION: what a runner is given at start, as the flags the controller sets on the runner's Deployment. `images` is the node's image cache service: the image directory is that service's, read-only here, and every image a machine boots that is not staged there is resolved by it. Without it the runner boots only the trees staged in the image directory and fetches nothing.
pub struct Config {
    pub state_dir: PathBuf,
    pub image_dir: PathBuf,
    pub images: Option<Arc<dyn Images>>,
    pub image_budget: i64,
    pub init: Option<PathBuf>,
    pub runc: Option<PathBuf>,
    pub ports: RangeInclusive<u16>,
    pub memory_mib: i32,
    pub reserve_mib: i32,
    pub headroom_mib: i32,
    pub boot_mib: i32,
    pub listen: Option<Arc<Listen>>,
    // UNIT_BOUNDARY_DESCRIPTION: the VM runtime this runner's release was built against, which every machine it starts boots. None where the runner's release names none, which makes no machine foreign.
    pub runtime: Option<String>,
    // UNIT_BOUNDARY_DESCRIPTION: the runner's own cgroup v2 directory, read for memory pressure. None where there is none to read — a runner outside the cluster, or a cgroup v1 node — and then the runner never reports pressure.
    pub cgroup_dir: Option<PathBuf>,
    // UNIT_BOUNDARY_DESCRIPTION: how full the owner's claim is now (see storage::StorageUse), or nothing when it cannot be told, which guards nothing. A function rather than a path, so a test can stand a full claim in for a real one.
    pub measure_storage: Arc<dyn Fn() -> Option<StorageUse> + Send + Sync>,
}

#[derive(Clone)]
struct Failed {
    message: String,
    reason: &'static str,
}

// UNIT_BOUNDARY_DESCRIPTION: a boot the runner waits on until its guest first answers: when it was asked, by which action, the seed its spec expected the home to come from, and the stuck-boot note once the prober writes one. The prober refreshes the note once per SLOW_BOOT_AFTER and not on every probe, because each new message is a new status version and a status write on the Agent.
struct Boot {
    at: Instant,
    action: Action,
    seed: Option<String>,
    note: Option<(String, Instant, Option<&'static str>)>,
}

// UNIT_BOUNDARY_DESCRIPTION: the kill that took a machine's VMM down, as the runner reaped it: the reason the Agent is told and the sentence that says it. It outlives the boot the runner starts after it, so the owner reads why the machine restarted rather than a machine that flapped, and it goes once the machine's guest answers again.
struct Killed {
    reason: &'static str,
    message: String,
}

// UNIT_BOUNDARY_DESCRIPTION: what the runtime and the guest last said about a machine. `error` is set only with the unknown state, when the runtime could not be read.
#[derive(Clone, PartialEq, Eq)]
struct Seen {
    state: State,
    ready: bool,
    error: Option<String>,
}

// UNIT_BOUNDARY_DESCRIPTION: what the runner knows about one machine beyond its files. `asked` counts the specs stored in `desired`, so a worker can tell that a newer one arrived while its action ran. `seeding` is set while a seed is uploaded into the machine's share, and no worker starts while it is. `version` changes whenever the status this entry reports changes, which is what a waiting status read answers on. `looked` counts every change to `seen`, so a probe that ran while something newer was recorded drops its older answer. `secrets` holds every env value this machine was given, because a guest that prints its environment puts them on the console, and the console outlives a spec change. `cancel` is the machine's own child of the runner's lifetime, cancelled by a delete so the action in flight stops waiting on its fetch. `acting_mib` is the memory of the spec the action in flight runs with, which a newer spec stored behind it does not change. `resident_mib` is what the prober last measured the running machine's VMM holding, kept beside `seen` rather than in it, so a figure that moves at every probe does not move the status version and wake every waiting read. `resident_stale` is whether the last probe of the machine could not read that figure or the machine's state, which admission counts at least at the warm-up floor while it stands, because a figure from before the failure is not what the machine holds now. `warming_since` is when the machine's last boot began, which admission counts it at the warm-up floor for WARMUP after. `deletes` counts the delete calls in progress, and `deleting` stays set after one gave up waiting, and while any runtime call it waited on still runs, so the worker still takes no further action and no ensure clears it. `calls` is held by every start, stop or delete call into the runtime until that call returns, also after the runner gave up waiting for it, so it counts one more holder per call still running. `gave_up` is when the runner last restarted the machine for going quiet, which holds its next such restart back. `killed` is the signal that took the machine's VMM down, which the status reports until the guest answers again. `restarts` counts those restarts since the controller last asked the machine stopped: the controller publishes no count for a hibernated Agent, so one kept across the stop would read after the wake as a crash the user never had. `unpublished` is whether the machine's port has no listener, which the prober retries at REPUBLISH_PROBE.
#[derive(Default)]
struct MachineEntry {
    desired: Option<MachineSpec>,
    asked: u64,
    action: Option<Action>,
    // UNIT_BOUNDARY_DESCRIPTION: when the action in flight began, so a kill the kernel counted while it ran is known to be the one that action's own death was counted as: a kill counted before it began belongs to something this runner never saw, whatever an earlier death left behind.
    action_since: Option<Instant>,
    converging: bool,
    deleting: bool,
    seeding: bool,
    failure: Option<Failed>,
    killed: Option<Killed>,
    health: Health,
    restarts: i32,
    gave_up: Option<Instant>,
    boot: Option<Boot>,
    secrets: Vec<String>,
    seen: Option<Seen>,
    looked: u64,
    probed: Option<Instant>,
    probing: bool,
    version: u64,
    acting_mib: i32,
    resident_mib: Option<i32>,
    resident_stale: bool,
    // UNIT_BOUNDARY_DESCRIPTION: whether the guest's last mark says its agent has no room to write (guest::GUEST_FULL) rather than room it may still write into or room back (guest::GUEST_NEARLY_FULL, guest::GUEST_ROOM), how much of the guest's kernel log the prober has read looking for those marks, and how often that log has been cut under it. A boot starts the first two again, the log holding one boot; the count of cuts is what tells a probe that started before one that the offset it read to is the previous log's.
    guest_full: bool,
    kernel_read: u64,
    kernel_cuts: u64,
    warming_since: Option<Instant>,
    cpu: Option<(Instant, u64)>,
    cpu_milli: u64,
    cancel: Option<CancellationToken>,
    deletes: u32,
    calls: Arc<()>,
    unpublished: bool,
}

impl MachineEntry {
    fn warming(&self) -> bool {
        self.warming_since
            .is_some_and(|at| at.elapsed() < crate::capacity::WARMUP)
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how often the prober asks about this machine, or None when nothing but an action can change what it would hear.
fn probe_every(entry: &MachineEntry) -> Option<Duration> {
    if entry.deleting {
        return None;
    }
    let booting = entry.boot.as_ref().map(|boot| {
        if boot.at.elapsed() < SLOW_BOOT_AFTER {
            FRESH_BOOT_PROBE
        } else {
            BOOT_PROBE
        }
    });
    let every = match entry.action {
        Some(action) => reads_ready(action.state()).then_some(booting.unwrap_or(BOOT_PROBE)),
        None => match &entry.seen {
            None => Some(Duration::ZERO),
            Some(seen) if matches!(seen.state, State::Absent | State::Stopped) => None,
            Some(_) => Some(booting.unwrap_or(STEADY_PROBE)),
        },
    };
    every.map(|every| {
        if entry.unpublished {
            every.min(REPUBLISH_PROBE)
        } else {
            every
        }
    })
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's memory pressure as its sampler last read it. `signalled` is when its version last moved while pressure lasted. `oom_group` is the cgroup's own memory.oom.group at that same sample, since a node's kubelet can change it under a running runner.
#[derive(Default)]
struct Pressure {
    version: u64,
    pressured: bool,
    working_set_mib: i32,
    signalled: Option<Instant>,
    oom_group: Option<bool>,
}

#[derive(Default)]
struct Machines {
    closed: bool,
    entries: HashMap<String, MachineEntry>,
    pressure: Pressure,
    cpu: crate::cgroup::Window,
}

// UNIT_BOUNDARY_DESCRIPTION: what `OomKills::seen` holds until a sample reads a cgroup's oom_kill count: a figure the cgroup could plausibly reach (u64::MAX), so a runner that reads no cgroup never mistakes it for a baseline.
const OOM_KILLS_UNREAD: u64 = u64::MAX;

// UNIT_BOUNDARY_DESCRIPTION: how long an exit the reaper collected is kept while no report can be made of it — the machine's start call is still running, or it is converging, or its owner asked it down and the stop has not finished. Past it the record goes, since a death that old explains nothing the machine reads now.
const EXIT_KEPT: Duration = Duration::from_secs(120);

// UNIT_BOUNDARY_DESCRIPTION: the most kernel OOM kills the reaper carries unmatched between ticks. The kernel counts a kill before its victim is read, and a victim the reaper never sees — the loader, or a machine whose record is gone — would otherwise leave a credit that labels a later operator's `kill -9` as memory; a handful covers a burst, and what is past it is dropped rather than carried.
const OOM_CREDIT_CAP: usize = 8;

// UNIT_BOUNDARY_DESCRIPTION: how long a counted OOM kill stays spendable. The kernel counts the kill as it makes one and the victim is read at the tick after, so a credit is spent within a tick or two; past that it belonged to something this reaper never saw, and spending it would blame whichever machine an operator kills next.
const OOM_CREDIT_TTL: Duration = Duration::from_secs(5);

// UNIT_BOUNDARY_DESCRIPTION: the cgroup's count as the runner has read it, and the kills counted but not yet spent, each with the instant it was counted: OOM_KILLS_UNREAD until a sample reads one, since a runner with no cgroup to read falls back to the signal alone.
struct OomKills {
    seen: u64,
    credits: Vec<Instant>,
    // UNIT_BOUNDARY_DESCRIPTION: a kill owed to one machine's own boot or grow, by machine, with the credit it was given once the count reached it, or nothing while no count has arrived yet: the action saw its own VMM end by a SIGKILL, so this kill is that death's, and a recovery that stops a machine and boots it whole outlives a credit's window. A hold outlives the pool's window because it is evidence about one machine rather than a guess about a count, and it is out of the pool so it takes no room a later kill needs.
    holds: std::collections::HashMap<String, Option<Instant>>,
    // UNIT_BOUNDARY_DESCRIPTION: the figure `keep_oom_kills` last wrote for the next runner, or nothing before this runner wrote one: the tick samples the count every second and the file sits on the owner's claim, so a figure it has already written is not written again.
    kept: Option<u64>,
}

// UNIT_BOUNDARY_DESCRIPTION: where the count this runner last read is kept for the runner that replaces it, so a kill counted between the two — while the old runner exits and the new one has not sampled yet — is still credited to its victim instead of being taken for the new runner's starting point.
const OOM_KILL_COUNT: &str = "oom-kill-count";

// UNIT_BOUNDARY_DESCRIPTION: the count a starting runner begins from: the one the runner it replaces last read, since a kill that landed in between is still the count it will read, and a cgroup the kernel recreated reads lower than that and starts afresh. Absent — a first start — it begins where the cgroup stands, since a count from before this pod means nothing here.
fn oom_kills_seen_before(state_dir: &std::path::Path, cgroup: Option<&std::path::Path>) -> u64 {
    let counted = cgroup
        .and_then(crate::cgroup::oom_kills)
        .unwrap_or(OOM_KILLS_UNREAD);
    std::fs::read_to_string(state_dir.join(OOM_KILL_COUNT))
        .ok()
        .and_then(|last| last.trim().parse().ok())
        .map_or(counted, |last: u64| last.min(counted))
}

// UNIT_BOUNDARY_DESCRIPTION: keeps, for the next runner, the kills this one accounted for and no longer owes — reported, or dropped when their credit aged out — since a kill still owed to a machine has to be credited again after a hand-off, and one already named or given up on must not be. Answers whether the file now holds the figure, so a caller never records one it did not write: the write is synced and replaced whole, since a figure the claim does not hold would let the next runner credit a kill twice, and a failed write is retried at the next tick.
fn persist_oom_kills(state_dir: &std::path::Path, counted: u64) -> bool {
    if counted == OOM_KILLS_UNREAD {
        return false;
    }
    let _ = std::fs::create_dir_all(state_dir);
    let written = crate::files::write(
        &state_dir.join(OOM_KILL_COUNT),
        counted.to_string().as_bytes(),
        0o644,
    );
    match written {
        Ok(()) => true,
        Err(e) => {
            tracing::warn!(error = %e, "vm runner: could not keep the OOM kill count for the next runner");
            false
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: takes the loader's record for a pid off the directory it publishes into, whole or not at all, so exactly one reader decides what the record said: the file is renamed before it is read, since the loader publishes a new record for a pid the kernel handed out again, and a reader that deleted the name it had checked would delete the death that replaced the one it was deciding about.
fn claim_exit_record(state_dir: &std::path::Path, pid: i32) -> Option<PathBuf> {
    let dir = state_dir.join(crate::state::EXIT_RECORDS);
    let published = dir.join(pid.to_string());
    // UNIT_BOUNDARY_DESCRIPTION: the claim's name carries both this reader's sequence and the runner's own pid, because recovery and pruning decide whether a claim has been abandoned by the liveness of the process the name ends with. A name without the pid would make the sequence read as a pid, so an abandoned claim would be skipped whenever its sequence happened to name a live process, and a live reader's claim would be stolen whenever its sequence named none.
    let claimed = dir.join(format!(
        ".{pid}.claim.{}.{}",
        CLAIM_SEQUENCE.fetch_add(1, Ordering::Relaxed),
        std::process::id()
    ));
    match fs::rename(&published, &claimed) {
        Ok(()) => Some(claimed),
        // UNIT_BOUNDARY_DESCRIPTION: nothing is published under the pid, so the only record a reader can still recover is a claim an earlier runner left when it exited between renaming and reading: it names a death no one reported, and the runner that replaces it has to read it or that death is only pruned. Such a claim is adopted by renaming it to this reader's own name, which cannot collide because every claim carries the sequence number of the reader that made it, so a claim another reader is still holding is never taken from it and never read twice.
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            let prefix = format!(".{pid}.claim.");
            let abandoned = fs::read_dir(&dir)
                .ok()?
                .flatten()
                .map(|entry| entry.file_name())
                .find(|name| {
                    name.to_str().is_some_and(|name| {
                        name.strip_prefix(&prefix)
                            // UNIT_BOUNDARY_DESCRIPTION: the claim names the runner that made it, and only a runner no process answers for has abandoned it: the liveness of that pid is what tells a dead reader apart from one still deciding, and a claim whose reader is alive is left for it. A reclaimed pid makes this skip an abandoned claim until the pruner takes it, which loses nothing a live reader is not entitled to.
                            .and_then(|rest| rest.rsplit('.').next())
                            .and_then(|runner| runner.parse::<i32>().ok())
                            .is_some_and(|runner| !smolvm::process::is_alive(runner))
                    })
                })?;
            fs::rename(dir.join(&abandoned), &claimed).ok()?;
            Some(claimed)
        }
        Err(_) => None,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: what makes one reader's claim name its own. Every claim is `.<pid>.claim.<sequence>.<runner pid>`, so two readers of the same record never rename onto one path: a fixed name would let the second rename over the first, and the first would then read a record it never claimed.
static CLAIM_SEQUENCE: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

// UNIT_BOUNDARY_DESCRIPTION: what a claimed record says: the start time the kernel gave the process that died, when the loader could read it, and the signal that ended it. A record with no signal in it is not a death, and not a machine that exited on its own either, since the loader writes one only for a signalled child — so it goes back where it was read from, unless the loader has published a newer one there in the meantime, which is then the record that stands: the link that puts it back fails when anything holds that name, so a newer death is never replaced by the one being restored.
fn read_claimed(
    claimed: &std::path::Path,
    published: &std::path::Path,
) -> Option<(Option<u64>, i32)> {
    let text = fs::read_to_string(claimed).unwrap_or_default();
    let mut lines = text.lines();
    let start = lines.next().and_then(|at| at.trim().parse::<u64>().ok());
    let signal = lines.next().and_then(|s| s.trim().parse::<i32>().ok());
    match signal {
        Some(signal) => {
            let _ = fs::remove_file(claimed);
            Some((start, signal))
        }
        None => {
            // UNIT_BOUNDARY_DESCRIPTION: a link that fails means the loader published a death under that name after the claim was taken, and that one stands: the claim goes either way, and only an absent name takes the incomplete record back.
            let _ = fs::hard_link(claimed, published);
            let _ = fs::remove_file(claimed);
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: removes the loader's records that no death still explains: a machine deleted while its record was being written, or a pid this runner never matched to a machine, leaves a file nothing would ever read. Only age decides: a record written while a tick is looking at the machine of its pid is not yet readable by that tick, and pruning it as unnamed would drop the kill it names.
// UNIT_BOUNDARY_DESCRIPTION: a test's hold between inspecting a record and removing it, so the interleaving it guards is ordered rather than raced. Production never installs one.
pub struct PruneGate(
    #[allow(dead_code)] Mutex<Option<(std::sync::mpsc::Sender<()>, std::sync::mpsc::Receiver<()>)>>,
);

fn prune_exit_records(state_dir: &std::path::Path, gate: &PruneGate) {
    let dir = state_dir.join(crate::state::EXIT_RECORDS);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let Some(name) = name.to_str().map(str::to_string) else {
            continue;
        };
        // UNIT_BOUNDARY_DESCRIPTION: a record is pruned by the file it inspected and never by the name it found: the loader publishes a new record for the same pid by renaming onto that name, so removing by name would delete a death published after this looked, and the newest death in the directory is exactly the one that must survive. Only a name with no dot is a publication; a claim or a writer's scratch file belongs to a reader that is mid-operation, and its own path decides its lifetime.
        // UNIT_BOUNDARY_DESCRIPTION: a claim is pruned by its own name once the runner that made it is gone, which is the same liveness test the reader adopts an abandoned claim by: a claim whose reader died would otherwise hold a death forever in a name nothing polls.
        let published = !name.starts_with('.') && name.chars().all(|c| c.is_ascii_digit());
        if !published {
            let abandoned = name
                .strip_prefix('.')
                .and_then(|rest| rest.split_once(".claim."))
                .and_then(|(_, rest)| rest.rsplit('.').next())
                .and_then(|runner| runner.parse::<i32>().ok())
                .is_some_and(|runner| !smolvm::process::is_alive(runner));
            if abandoned
                && fs::metadata(entry.path())
                    .and_then(|meta| meta.modified())
                    .ok()
                    .and_then(|at| at.elapsed().ok())
                    .is_some_and(|age| age > EXIT_KEPT)
            {
                let _ = fs::remove_file(entry.path());
            }
            continue;
        }
        let Ok(pid) = name.parse::<i32>() else {
            continue;
        };
        let Some(claimed) = claim_exit_record(state_dir, pid) else {
            continue;
        };
        // UNIT_BOUNDARY_DESCRIPTION: the moment between claiming and removing, which is where a publication can arrive: a test gates it here to prove the file removed is the one inspected and never a newer one that took its name.
        if let Some((reached, release)) = gate.0.lock().ok().and_then(|mut g| g.take()) {
            let _ = reached.send(());
            let _ = release.recv();
        }
        let stale = fs::metadata(&claimed)
            .and_then(|meta| meta.modified())
            .ok()
            .and_then(|at| at.elapsed().ok())
            .is_some_and(|age| age > EXIT_KEPT);
        if stale {
            let _ = fs::remove_file(&claimed);
        } else {
            let _ = fs::hard_link(&claimed, dir.join(name));
            let _ = fs::remove_file(&claimed);
        }
    }
}

pub struct Server {
    config: Config,
    runtime: Arc<dyn Runtime>,
    forwarder: Forwarder,
    links: Links,
    machines: Mutex<Machines>,
    settled: Condvar,
    changed: Condvar,
    versions: AtomicU64,
    admission: Mutex<()>,
    ports: Mutex<()>,
    storage_look: Mutex<()>,
    storage_short: std::sync::atomic::AtomicBool,
    storage_unmeasured: std::sync::atomic::AtomicBool,
    // UNIT_BOUNDARY_DESCRIPTION: the cgroup's oom_kill count as this runner last read it, with the kills counted but not yet matched to a victim it reported. One credit is spent per SIGKILL it reports, so an operator's `kill -9` beside a real OOM is not read as memory, and an OOM counted before its victim was read is not lost. The count and the credits share one lock: a boot, a grow and the tick all sample the count, and a sample that another of them has already moved past must not put the count back, or the same kill is credited twice.
    oom: Mutex<OomKills>,
    // UNIT_BOUNDARY_DESCRIPTION: every death the reaper has collected and not yet reported or dropped, by pid, with the signal that ended it when one did: the runtime's own sweep of these children discards the status, and the status read once is all there is, so a machine still starting when its VMM dies keeps its record until the start call returns.
    exits: Mutex<BTreeMap<i32, (Option<i32>, Instant)>>,
    shed_request: Mutex<Option<(u64, String)>>,
    // UNIT_BOUNDARY_DESCRIPTION: a test's gate on the moment a planned action is refused and the worker has not yet settled, which is the only window in which a spec can be accepted behind a refusal; never armed outside tests.
    #[cfg(test)]
    refusal_gate: Mutex<Option<(std::sync::mpsc::Sender<()>, std::sync::mpsc::Receiver<()>)>>,
    prune_gate: PruneGate,
    lifetime: CancellationToken,
    work: TaskTracker,
    metrics: Metrics,
}

// UNIT_BOUNDARY_DESCRIPTION: a request the runner refuses outright, with the HTTP status that says whose mistake it is.
#[derive(Debug, PartialEq, Eq)]
pub struct Rejected {
    pub status: u16,
    pub message: String,
}

impl Rejected {
    fn bad_request(message: impl Into<String>) -> Self {
        Self {
            status: 400,
            message: message.into(),
        }
    }

    fn internal(message: impl Into<String>) -> Self {
        Self {
            status: 500,
            message: message.into(),
        }
    }

    fn not_found(message: impl Into<String>) -> Self {
        Self {
            status: 404,
            message: message.into(),
        }
    }

    fn conflict(message: impl Into<String>) -> Self {
        Self {
            status: 409,
            message: message.into(),
        }
    }

    fn insufficient_storage(message: impl Into<String>) -> Self {
        Self {
            status: 507,
            message: message.into(),
        }
    }

    fn too_large(message: impl Into<String>) -> Self {
        Self {
            status: 413,
            message: message.into(),
        }
    }

    fn unavailable(message: impl Into<String>) -> Self {
        Self {
            status: 503,
            message: message.into(),
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a spec that reaches a closing runner is not stored, so it must not be answered as if it were: a 200 would tell the controller its spec was taken. The runner's next pod takes it on the next reconcile.
fn shutting_down() -> Rejected {
    Rejected::unavailable("the VM runner is shutting down; the spec was not stored")
}

fn check_id(id: &str) -> Result<(), Rejected> {
    if is_machine_id(id) {
        Ok(())
    } else {
        Err(Rejected::bad_request("invalid machine id"))
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how a person restages the image the runner refuses as an archive, which is the one thing a staging run cannot learn by itself — where this runner's images live. `host_runner` is set where the binary runs on a Mac, which is the host runner: it owns its image directory, so the staging is told to stay on that Mac, in the home the directory sits in, since a shell a person opens has neither. A runner pod reads a mount of the install's cache directory instead, whose node directory no process in the pod can see, so the hint says where that directory is named rather than the mount's path.
fn restage_hint(image_dir: &Path, host_runner: bool) -> String {
    if host_runner {
        return format!(
            "`VM_HOST_RUNNER=1 PLATFORM_VM_RUNNER_HOME={} mise run image:stage-vm <image>`",
            shell_quote(image_dir.parent().unwrap_or(Path::new("/")))
        );
    }
    "`mise run image:stage-vm <image>`, with `VM_IMAGE_DIR` set to the node directory this runner's pod mounts its image cache from".to_string()
}

// UNIT_BOUNDARY_DESCRIPTION: one shell word, so a hint a person pastes works for a directory with a space or a quote in it. Every value it is given is single-quoted, and a quote inside one closes the quoting, escapes itself and opens it again.
fn shell_quote(path: &Path) -> String {
    format!("'{}'", path.to_string_lossy().replace('\'', r"'\''"))
}

impl Server {
    // UNIT_BOUNDARY_DESCRIPTION: a runner over its state directory. It must be built inside the tokio runtime that will serve it, because every published port is a task on that runtime. Machines already on disk get their ports published again, since the listeners died with the previous process while the machines' ports did not. Each one the runtime finds running is measured before the runner admits anything, and the prober takes it from there: a runner that took the machines over in a hand-off or a restart would otherwise count each at the warm-up floor until the controller first asked about it, and admit a start into memory its running guests already hold.
    pub fn start(config: Config, runtime: Arc<dyn Runtime>) -> anyhow::Result<Arc<Self>> {
        let forwarder = Forwarder::new(tokio::runtime::Handle::current(), config.listen.clone());
        let dirs = runtime.clone();
        let links = Links::new(
            tokio::runtime::Handle::current(),
            Arc::new(move |id: &str| dirs.vm_dir(id)),
        );
        let lifetime = CancellationToken::new();
        // UNIT_BOUNDARY_DESCRIPTION: the OOM kill count this runner starts from is read now, before the machine API serves, and against what the runner it replaces last read, so an OOM kill that lands while the machines are handed over is still counted and still names the machine it took.
        let mut oom = OomKills {
            seen: oom_kills_seen_before(&config.state_dir, config.cgroup_dir.as_deref()),
            credits: Vec::new(),
            holds: std::collections::HashMap::new(),
            kept: None,
        };
        // UNIT_BOUNDARY_DESCRIPTION: the count this runner starts from is kept at once, so the runner that replaces it knows which kills were already accounted for while these machines were handed over.
        if config.cgroup_dir.is_some() && persist_oom_kills(&config.state_dir, oom.seen) {
            oom.kept = Some(oom.seen);
        }
        let server = Arc::new(Self {
            config,
            runtime,
            forwarder,
            links,
            machines: Mutex::new(Machines::default()),
            settled: Condvar::new(),
            changed: Condvar::new(),
            // UNIT_BOUNDARY_DESCRIPTION: the first version this process hands out is taken from the clock, so a version a caller holds from before a runner restart is not handed out again by the new process.
            versions: AtomicU64::new(
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map_or(0, |since| u64::try_from(since.as_micros()).unwrap_or(0)),
            ),
            admission: Mutex::new(()),
            ports: Mutex::new(()),
            storage_look: Mutex::new(()),
            storage_short: std::sync::atomic::AtomicBool::new(false),
            storage_unmeasured: std::sync::atomic::AtomicBool::new(false),
            oom: Mutex::new(oom),
            exits: Mutex::new(BTreeMap::new()),
            shed_request: Mutex::new(None),
            #[cfg(test)]
            refusal_gate: Mutex::new(None),
            prune_gate: PruneGate(Mutex::new(None)),
            lifetime,
            work: TaskTracker::new(),
            metrics: Metrics::default(),
        });
        for id in state::machine_ids(&server.config.state_dir)? {
            if let Some(spec) = read_spec(&server.config.state_dir, &id) {
                server.serve_link(&id, &spec);
            }
            match server.runtime.state(&id) {
                Ok(State::Running) => {
                    let resident = server.runtime.resident_mib(&id);
                    locked(&server.machines)
                        .entries
                        .entry(id.clone())
                        .or_default()
                        .resident_mib = resident;
                }
                // UNIT_BOUNDARY_DESCRIPTION: a record this runner cannot read is not a machine that holds nothing: when a VMM process holds its directory, the machine is recorded as unknown so the runner counts it, as admission does, until a look reads it again. Left unrecorded, a running machine would be missing from everything counted off the entries — the storage every guest may add — and the others would be granted its room.
                Ok(_) => {}
                Err(e) => {
                    if server.runtime.holds_vmm(&id) {
                        locked(&server.machines)
                            .entries
                            .entry(id.clone())
                            .or_default()
                            .seen = Some(Seen {
                            state: State::Unknown,
                            ready: false,
                            error: Some(format!("{e:#}")),
                        });
                    }
                }
            }
            // UNIT_BOUNDARY_DESCRIPTION: after the match, so a running machine already has the entry that remembers a port this runner could not bind, and the prober comes back to it sooner than its steady cadence.
            server.republish(&id);
        }
        server.hold_images();
        server.every(HOLD_REFRESH, |server| server.hold_images());
        server.every(STORAGE_CHECK, |server| server.check_storage());
        // UNIT_BOUNDARY_DESCRIPTION: the health prober: one task per runner that starts a probe of each machine worth probing at its cadence, and each probe records what it hears, so a status read never waits on a probe.
        server.every(PROBE_TICK, |server| server.probe_due());
        locked(&server.machines).pressure.version =
            server.versions.fetch_add(1, Ordering::Relaxed) + 1;
        if let Some(cgroup) = server.config.cgroup_dir.clone() {
            // UNIT_BOUNDARY_DESCRIPTION: a working set this runner cannot read says nothing about pressure, but it says nothing about the cgroup's grouping either, so the grouping sample waits on no pressure reading: the two are read apart and the failure is said once, not at every tick.
            let pressure_unreadable = AtomicBool::new(false);
            server.every(crate::cgroup::SAMPLE_EVERY, move |server| {
                server.sample_oom_group(&cgroup);
                if let Ok(stat) = crate::cgroup::stat(&cgroup) {
                    locked(&server.machines).cpu.push(Instant::now(), stat);
                }
                match crate::cgroup::working_set_mib(&cgroup) {
                    Ok(mib) => {
                        pressure_unreadable.store(false, Ordering::Relaxed);
                        server.sample_pressure(i32::try_from(mib).unwrap_or(i32::MAX));
                    }
                    Err(e) => {
                        if !pressure_unreadable.swap(true, Ordering::Relaxed) {
                            tracing::warn!(error = %format!("{e:#}"), "vm runner: cannot read the runner's cgroup, so it reports no memory pressure");
                        }
                    }
                }
            });
        }
        Ok(server)
    }

    // UNIT_BOUNDARY_DESCRIPTION: records one sample of the runner's working set. The version moves when pressure starts or ends, and every SIGNAL_EVERY while it lasts. Before it moves, every running machine is measured again, so the statuses the controller reads on the signal say what each machine holds now rather than at its last steady probe.
    fn sample_pressure(&self, working_set_mib: i32) {
        let (was, signalled) = {
            let machines = locked(&self.machines);
            (machines.pressure.pressured, machines.pressure.signalled)
        };
        let now = crate::cgroup::pressured(
            i64::from(working_set_mib),
            i64::from(self.memory_limit_mib()),
            was,
        );
        let signal = now != was
            || (now && signalled.is_none_or(|at| at.elapsed() >= crate::cgroup::SIGNAL_EVERY));
        if signal && now {
            self.measure_running();
        }
        let mut machines = locked(&self.machines);
        let pressure = &mut machines.pressure;
        pressure.working_set_mib = working_set_mib;
        if signal {
            pressure.pressured = now;
            pressure.signalled = now.then(Instant::now);
            pressure.version = self.versions.fetch_add(1, Ordering::Relaxed) + 1;
            self.changed.notify_all();
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: records one sample of whether the runner's cgroup kills every process in it for one process's memory, which no OOM score of the VMMs' own prevents: one machine's growth would then end the runner and every machine of the owner. The node's kubelet writes memory.oom.group and groups unless its `singleProcessOOMKill` is on, so a node that leaves the setting alone takes an owner's whole pool down, and a kubelet can turn grouping on under a runner that started with it off. The runner reads it at every sample rather than once at start and says each change on its console; its gauge reads the sample, so a scrape never disagrees with the console.
    fn sample_oom_group(&self, cgroup: &Path) {
        let now = crate::cgroup::oom_group(cgroup);
        let mut machines = locked(&self.machines);
        let was = std::mem::replace(&mut machines.pressure.oom_group, now);
        drop(machines);
        match (was, now) {
            (_, Some(true)) if was != Some(true) => tracing::warn!(
                cgroup = %cgroup.display(),
                "vm runner: its cgroup now kills the whole runner for one machine's memory (memory.oom.group=1); the node's kubelet must set singleProcessOOMKill: true for these runners"
            ),
            (Some(true), Some(false)) => tracing::info!(
                cgroup = %cgroup.display(),
                "vm runner: its cgroup no longer groups OOM kills (memory.oom.group=0), so one machine that runs out of memory ends alone"
            ),
            _ => {}
        }
    }

    fn measure_running(&self) {
        let running: Vec<String> = locked(&self.machines)
            .entries
            .iter()
            .filter(|(_, e)| e.seen.as_ref().is_some_and(|s| s.state == State::Running))
            .map(|(id, _)| id.clone())
            .collect();
        for id in running {
            let resident = self.runtime.resident_mib(&id);
            if let Some(entry) = locked(&self.machines).entries.get_mut(&id) {
                if resident.is_some() {
                    entry.resident_mib = resident;
                }
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: collects the exit status of every machine's VMM that has ended, and says on the machine what killed it: a VMM killed by a signal is a machine the kernel took for memory, or one its own seccomp filter killed, and either is said on the status with a counter of its own. It runs every second, ahead of the runtime's own sweep of these children in the same tick, and it collects every machine's status before it decides anything: that sweep reads the same statuses and throws them away, so one read has to serve both, and a machine whose start call is still running keeps its collected exit until that call returns rather than losing it to a boot failure. A status this process cannot read is a machine another runner release booted, whose VMM the loader reaps and records, so a kill is still named after a hand-off. Only a machine its owner asked to run is reported — the runner's own stop, delete and start kill VMMs too — and those kills are guarded here by the action in flight, by a runtime call still holding the machine after its wait gave up, and by the spec that asked the machine down. A SIGKILL counts as the kernel's only when the cgroup counted an OOM kill this reaper has not yet matched to a victim, so an operator's `kill -9` and a container runtime's stop are not reported as memory. A kill is read once, and it goes when the guest answers, when its owner asks the machine down, and with the machine.
    pub fn reap_killed(&self) {
        self.collect_exits();
        self.match_oom_kills();
        for (id, pid, signal) in self.reportable_kills() {
            self.report_kill(&id, pid, signal);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: says on the machine what took its VMM down, and counts it: a signal is the kernel taking the machine for memory, or the machine's own seccomp filter. A SIGKILL the cgroup did not count, and a signal no reason explains, are said on the console alone, since a reason would claim what nothing showed. Answers whether the machine now names a kill.
    fn report_kill(&self, id: &str, pid: i32, signal: i32) -> bool {
        // UNIT_BOUNDARY_DESCRIPTION: the death is consumed wherever it was read from — the status the reaper collected, the note the runtime kept, and the loader's record — so a kill a boot's or a grow's own failure already said is not said again by a tick that collected the same status, and a death the console alone explained cannot come back on a later tick and take a count the kernel made for another machine. Nothing else remembers it, and nothing needs to: a death is one because no source offers it twice. Safe for the other readers because a machine with an action in flight is not reported by the tick, and an action reads its own death before it reports it.
        locked(&self.exits).remove(&pid);
        self.runtime.forget_vmm_exit(pid);
        // UNIT_BOUNDARY_DESCRIPTION: the count is read before it is spent, so an OOM kill that landed since the last tick — the one that killed a booting or growing VMM, which no tick has seen — is credited to the machine in hand.
        self.match_oom_kills();
        let reason = match signal {
            libc::SIGSYS => REASON_SECCOMP_KILLED,
            libc::SIGKILL if self.take_oom_credit(id) => REASON_OOM_KILLED,
            libc::SIGKILL => {
                tracing::warn!(machine = %id, pid, signal, "vm runner: a machine's VMM was killed by a signal the kernel's OOM killer did not count, so it was not the kernel's; the machine restarts with no reason saying it ran out of memory");
                return false;
            }
            _ => {
                tracing::warn!(machine = %id, pid, signal, "vm runner: a machine's VMM was killed by a signal no reason on the status explains");
                return false;
            }
        };
        let message = match reason {
            REASON_SECCOMP_KILLED => format!(
                "the machine's VMM made a call its seccomp filter forbids (signal {signal}), so the guest was killed; the runner restarts it"
            ),
            _ => format!(
                "the kernel killed the machine's VMM to free memory (signal {signal}); the runner restarts it"
            ),
        };
        tracing::warn!(machine = %id, pid, signal, reason, "vm runner: a machine's VMM was killed");
        self.metrics.killed(reason);
        let mut machines = locked(&self.machines);
        if let Some(entry) = machines.entries.get_mut(id) {
            entry.killed = Some(Killed { reason, message });
            // UNIT_BOUNDARY_DESCRIPTION: the machine is stopped now, and says so rather than at its next probe: a status that read running would tell the controller the machine is up when its VMM is gone, and the kill it just reported would wake nobody. `looked` moves with the record, so a probe that looked before the kill drops its older answer instead of recording the dead machine as running again.
            entry.seen = Some(Seen {
                state: State::Stopped,
                ready: false,
                error: None,
            });
            entry.looked += 1;
            self.bump(entry);
        }
        true
    }

    // UNIT_BOUNDARY_DESCRIPTION: keeps every ended child's status, wherever the machine it belongs to stands: a VMM that dies while its start or grow call still runs is the very case the runtime's own sweep would erase, and the call's own failure would then read as a boot that broke rather than the kill it was. A status is read once and kept, and the loader's record covers a VMM this process is no longer the parent of.
    fn collect_exits(&self) {
        // UNIT_BOUNDARY_DESCRIPTION: a machine the runner is acting on is left to its action: a boot, a grow, a stop or a delete reads the death of its own VMM itself, and the notes and records it reads are the same ones a collection would take, so collecting first is what would leave the action with nothing to name.
        let ids: Vec<String> = locked(&self.machines)
            .entries
            .iter()
            .filter(|(_, entry)| !entry.converging && !entry.deleting && entry.action.is_none())
            .map(|(id, _)| id.clone())
            .collect();
        for id in ids {
            let Some(pid) = self.runtime.vmm_pid(&id) else {
                continue;
            };
            if locked(&self.exits).contains_key(&pid) {
                continue;
            }
            if let Some((pid, signal)) = self.vmm_exit(&id) {
                locked(&self.exits).insert(pid, (signal, Instant::now()));
            }
        }
        locked(&self.exits).retain(|_, (_, at)| at.elapsed() < EXIT_KEPT);
        prune_exit_records(&self.config.state_dir, &self.prune_gate);
    }

    // UNIT_BOUNDARY_DESCRIPTION: the exit of a machine's VMM as one read says it, with the signal that ended it when one did, or nothing while the VMM runs. A pid this process is not the parent of reads as nothing at all, which is every machine that outlived the runner that booted it: its death is the record the loader wrote or the signal the runtime kept, and reading either here is what keeps a hand-off, and a kill during a boot, from hiding a kill. The pid is the record's, given only while it still names the process the record meant, so a reused pid is never read as this machine's and never reaped.
    fn vmm_exit(&self, id: &str) -> Option<(i32, Option<i32>)> {
        let pid = self.runtime.vmm_pid(id)?;
        let signal = match ended(pid) {
            Ended::Signalled(signal) => Some(signal),
            Ended::Exited => None,
            Ended::Running => {
                if let Some(signal) = self.runtime.vmm_exit_signal(pid) {
                    Some(signal)
                } else {
                    // UNIT_BOUNDARY_DESCRIPTION: a record names the process it is about by the start time the kernel gave that process, so which incarnation died is decided by comparing that against the start time of the VMM the machine runs now — never by a pid, which the kernel hands out again, and never by asking whether some process is alive at that number, which says nothing about which one. A record of any other incarnation is dropped: the machine's own VMM is alive, so this one cannot be its death.
                    let claimed = claim_exit_record(&self.config.state_dir, pid)?;
                    let published = self
                        .config
                        .state_dir
                        .join(crate::state::EXIT_RECORDS)
                        .join(pid.to_string());
                    let (start, signal) = read_claimed(&claimed, &published)?;
                    // UNIT_BOUNDARY_DESCRIPTION: the record is judged against the identity the runtime wrote down when it booted this machine's VMM, never against a look at the kernel now: by the time a record is read the process it names is gone, and the kernel answers for a live process alone, so a look would find nothing and let a predecessor's record through as this machine's death. A machine whose runtime persists no identity has nothing to compare, and its records are judged by the pool's window alone, as before.
                    let expected = self.runtime.vmm_start_time(id);
                    let this_one = match (start, expected) {
                        // UNIT_BOUNDARY_DESCRIPTION: two start times decide it. Equal means the record is about the very process the machine runs, so it is this machine's death whatever the pid has since been given to; different means a predecessor's, however long ago that predecessor died.
                        (Some(recorded), Some(known)) => recorded == known,
                        // UNIT_BOUNDARY_DESCRIPTION: without an identity to compare, a record is never taken as positive evidence while the VMM it sits under answers for itself: the loader writes no start time when it cannot read one, so an undated record is indistinguishable from a predecessor's, and reading it would report a running machine as dead. This is the one case where liveness decides, and it decides only to refuse — never to accept, which is what the two recorded start times are for.
                        _ => !smolvm::process::is_alive(pid),
                    };
                    // UNIT_BOUNDARY_DESCRIPTION: a record of another incarnation is no exit of this one, and not a clean one either: answering with the absence of a signal would report a machine that shut itself down tidily, which is a death this VMM never had.
                    if !this_one {
                        return None;
                    }
                    Some(signal)
                }
            }
        };
        Some((pid, signal))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the kernel counts an OOM kill at the second it makes one, and the victim is read at the tick after, so the count is turned into credits every tick and each credit is spent by a SIGKILL this reaper reports. A cgroup that cannot be read says nothing about who killed the machine, so every SIGKILL is read as memory there.
    fn match_oom_kills(&self) {
        let Some(counted) = self
            .config
            .cgroup_dir
            .as_ref()
            .and_then(|cgroup| crate::cgroup::oom_kills(cgroup))
        else {
            return;
        };
        self.credit_oom(counted);
    }

    // UNIT_BOUNDARY_DESCRIPTION: writes what the next runner starts from, from inside a critical section that already holds the count's lock: the kills accounted for, less the ones still owed to a machine. The figure moves when a kill is counted, when a credit expires and when one is spent; until it does, the write is skipped, since a tick samples an idle runner every second. Only a figure the file took is recorded as kept, so a write that failed is retried at the next tick.
    fn keep_oom_kills(&self, oom: &mut OomKills) {
        let held = oom.holds.values().filter(|credit| credit.is_some()).count();
        let owed = u64::try_from(oom.credits.len() + held).unwrap_or(u64::MAX);
        let accounted = oom.seen.saturating_sub(owed);
        if oom.kept == Some(accounted) {
            return;
        }
        if persist_oom_kills(&self.config.state_dir, accounted) {
            oom.kept = Some(accounted);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: one sample of the count turned into credits, in the same critical section that moves the count it was worked out from: a boot, a grow and the tick each sample the count, and two of them in the other order would credit the same kills twice. A sample below the count already read is a cgroup the kernel recreated, which starts afresh. The pool holds only kills counted inside their window, and the cap bounds that pool alone, so a machine's held kill cannot refuse a kill counted since.
    fn credit_oom(&self, counted: u64) {
        let mut oom = locked(&self.oom);
        // UNIT_BOUNDARY_DESCRIPTION: expiry runs on every sample, an unchanged one included: a kill no machine of this runner has died of is not going to be claimed, and a runner that idles for hours would otherwise hand it to whoever replaces it as a kill it has just counted.
        let now = Instant::now();
        oom.credits
            .retain(|at| now.saturating_duration_since(*at) < OOM_CREDIT_TTL);
        if oom.seen == OOM_KILLS_UNREAD {
            oom.seen = counted;
            self.keep_oom_kills(&mut oom);
            return;
        }
        if counted > oom.seen {
            let fresh = usize::try_from(counted.saturating_sub(oom.seen)).unwrap_or(usize::MAX);
            oom.seen = counted;
            let room = OOM_CREDIT_CAP.saturating_sub(oom.credits.len());
            for _ in 0..fresh.min(room) {
                oom.credits.push(now);
            }
        }
        // UNIT_BOUNDARY_DESCRIPTION: each kill a machine's own boot or grow is already known to have died of takes the count first, inside this same critical section, so a recovery that outlives every window still names it and one count reaches one machine.
        Self::give_hold_credits(&mut oom);
        self.keep_oom_kills(&mut oom);
    }

    // UNIT_BOUNDARY_DESCRIPTION: records that a machine's own boot or grow saw its VMM end by a signal, so the counted kill that death was is owed to this machine and to no other: called where the death itself is captured, before its failure becomes a reason, since a recovery can outlast every credit's window and the killed VMM's identity does not survive it. Nothing here asks whether a pid is alive: a stop kills its own VMM deliberately, and another machine's death says nothing about this one.
    fn claim_own_kill(&self, id: &str) {
        let mut oom = locked(&self.oom);
        oom.holds.entry(id.to_string()).or_insert(None);
        Self::give_hold_credits(&mut oom);
        self.keep_oom_kills(&mut oom);
    }

    // UNIT_BOUNDARY_DESCRIPTION: hands the pool's credits to the machines still waiting for one, inside the count's own critical section: a machine waiting for a count and a sample that brings one are written by different callers and different threads, and this is what makes each count reach exactly one machine once.
    fn give_hold_credits(oom: &mut OomKills) {
        // UNIT_BOUNDARY_DESCRIPTION: the pool's window is enforced here, in the critical section that assigns, and not only where the count is sampled: an unmatched credit that aged out belongs to a death this runner never saw, and handing it to a machine whose own boot or grow has just failed would revive it as that machine's memory death. A hold may outlive the window only because it was valid when ownership was established, which is what this does first.
        let now = Instant::now();
        oom.credits
            .retain(|at| now.saturating_duration_since(*at) < OOM_CREDIT_TTL);
        let mut waiting: Vec<String> = oom
            .holds
            .iter()
            .filter(|(_, credit)| credit.is_none())
            .map(|(id, _)| id.clone())
            .collect();
        waiting.sort();
        for id in waiting {
            let Some(at) = oom.credits.pop() else {
                return;
            };
            oom.holds.insert(id, Some(at));
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether one kernel OOM kill is still unmatched: spent by the SIGKILL it is reported for, or granted outright where no cgroup can be read to count them. The kill held for this machine's own action is spent first, and anything else only out of the pool, which holds kills inside their window alone: a kill that aged out belongs to something this runner never saw, and spending it would blame whichever machine an operator kills next.
    fn take_oom_credit(&self, id: &str) -> bool {
        if self
            .config
            .cgroup_dir
            .as_ref()
            .and_then(|cgroup| crate::cgroup::oom_kills(cgroup))
            .is_none()
        {
            return true;
        }
        let mut oom = locked(&self.oom);
        let now = Instant::now();
        oom.credits
            .retain(|at| now.saturating_duration_since(*at) < OOM_CREDIT_TTL);
        let spent = match oom.holds.remove(id) {
            Some(Some(_)) => true,
            Some(None) => false,
            None => oom.credits.pop().is_some(),
        };
        // UNIT_BOUNDARY_DESCRIPTION: what this runner owes is written whenever it changes — a kill it named, and one whose credit just aged out of the vector — so the runner that replaces it credits neither again.
        self.keep_oom_kills(&mut oom);
        spent
    }

    // UNIT_BOUNDARY_DESCRIPTION: gives a machine's held kill up when its action ended without naming it: an action that did not die of that kill is no evidence for the next one, and the count is already accounted for, so it is dropped rather than returned to a pool whose window it has outlived.
    fn release_hold(&self, id: &str) {
        let mut oom = locked(&self.oom);
        if oom.holds.remove(id).is_some() {
            self.keep_oom_kills(&mut oom);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the machines whose collected death can be reported now, with the machine, its pid and the signal: one its owner asked to run, with no action in flight, not converging or deleting, not already saying a kill, and no runtime call still holding it after its wait gave up. A death collected for any other machine is kept, not dropped — the call in flight is what will make it reportable next tick. They come in the order of their names, not of a hash map's buckets: with one OOM count between two deaths the kernel says which process it took by nothing the host can read, so the same two deaths must be blamed the same way on every runner, and a machine's own name is the part of that which does not change.
    fn reportable_kills(&self) -> Vec<(String, i32, i32)> {
        let exits = locked(&self.exits);
        // UNIT_BOUNDARY_DESCRIPTION: a death collected by the tick is what this pass reports, so an empty map has nothing to name and settles nothing: it returns before its own scan of the machines, which would read every machine's VMM pid, a record of that machine, a second time under this map's lock and the machines' lock.
        if exits.is_empty() {
            return Vec::new();
        }
        let machines = locked(&self.machines);
        let mut found = Vec::new();
        let mut ids: Vec<&String> = machines.entries.keys().collect();
        ids.sort();
        for id in ids {
            let entry = &machines.entries[id];
            if entry.converging
                || entry.deleting
                || entry.action.is_some()
                || Arc::strong_count(&entry.calls) > 1
                || entry.killed.is_some()
                || !entry.desired.as_ref().is_some_and(|spec| spec.running)
            {
                continue;
            }
            let Some(pid) = self.runtime.vmm_pid(id) else {
                continue;
            };
            if let Some((Some(signal), _)) = exits.get(&pid) {
                found.push((id.clone(), pid, *signal));
            }
        }
        found
    }

    pub fn pressure(&self) -> RunnerPressure {
        let machines = locked(&self.machines);
        RunnerPressure {
            version: machines.pressure.version,
            pressured: machines.pressure.pressured,
            limit_mib: self.memory_limit_mib(),
            working_set_mib: machines.pressure.working_set_mib,
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the long-poll behind a pressure read, as `wait` is for a machine's status: it answers once the pressure version is no longer `since`, or once `timeout`, capped at STATUS_WAIT_CAP, passes.
    pub fn wait_pressure(&self, since: u64, timeout: Duration) -> RunnerPressure {
        self.wait_changed(since, timeout, |machines| machines.pressure.version);
        self.pressure()
    }

    // UNIT_BOUNDARY_DESCRIPTION: the wait both long-polls share: it returns once `version` reads a figure other than `since`, or once `timeout`, capped at STATUS_WAIT_CAP, passes with no change. A different version rather than a greater one ends the wait, so a caller holding a version from before a runner restart or a delete is answered at once.
    fn wait_changed(&self, since: u64, timeout: Duration, version: impl Fn(&Machines) -> u64) {
        let deadline = Instant::now() + timeout.min(STATUS_WAIT_CAP);
        let mut machines = locked(&self.machines);
        while !machines.closed && version(&machines) == since {
            let left = deadline.saturating_duration_since(Instant::now());
            if left.is_zero() {
                break;
            }
            machines = match self.changed.wait_timeout(machines, left) {
                Ok((guard, _)) => guard,
                Err(e) => e.into_inner().0,
            };
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: stops taking work, cancels what is running, waits up to CLOSE_GRACE for it, and then stops every machine still running within STOP_ON_CLOSE. Cancelling first is what makes the wait short: a fetch allowed twenty minutes ends now and removes its own scratch tree. The machines are stopped as the controller's stop does it, so a runner going away quiesces each guest's disk instead of leaving the pod's kill to cut its power. Ports are dropped last, so an action that finished inside the wait does not leave one bound.
    pub async fn close(self: &Arc<Self>) {
        self.close_within(CLOSE_GRACE, Some(STOP_ON_CLOSE)).await;
    }

    // UNIT_BOUNDARY_DESCRIPTION: closes the runner as close does, but leaves every machine running, for the next runner process in the same pod to adopt. The loader asks for this when it replaces the runner with another release: the VMMs are processes of the pod, not of this process, and a new runner reads their records and republishes their ports as any restarted runner does.
    pub async fn hand_off(self: &Arc<Self>) {
        self.close_within(CLOSE_GRACE, None).await;
    }

    // UNIT_BOUNDARY_DESCRIPTION: closes the runner after its machine API failed to serve. A runner its pod's loader supervises leaves every machine running, as a hand-off does: the loader goes back to the release this one replaced, or starts this one again, and that runner adopts them without a reboot. A pod stop that arrives during that close, through `stopped`, is the loader passing the pod's end on, so the machines are then stopped cleanly after all. A runner with no loader is the pod's last process, so it stops them before the pod's end powers them off.
    pub async fn close_failed(
        self: &Arc<Self>,
        supervised: bool,
        stopped: impl std::future::Future<Output = ()>,
    ) {
        if !supervised {
            return self.close().await;
        }
        tokio::select! {
            biased;
            () = stopped => {
                tracing::info!("vm runner: the pod stops while the runner closes after a failure; stopping its machines");
                self.close().await;
            }
            () = self.hand_off() => {}
        }
    }
    async fn close_within(self: &Arc<Self>, grace: Duration, stopping: Option<Duration>) {
        self.stop_taking_work();
        if tokio::time::timeout(grace, self.work.wait()).await.is_err() {
            tracing::warn!(
                grace_secs = grace.as_secs(),
                "vm runner: machine actions were still running when the runner closed"
            );
        }
        if let Some(stopping) = stopping {
            let server = self.clone();
            let _ = tokio::task::spawn_blocking(move || server.stop_running(stopping)).await;
        }
        self.forwarder.unpublish_all();
        self.links.stop_all();
        if let Some(images) = self.config.images.clone() {
            let _ = tokio::task::spawn_blocking(move || images.flush()).await;
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: stops every machine the runtime reports running, each on a thread of its own so one slow guest does not spend the others' time, and returns once all have answered or `within` has passed. A machine whose worker is still in a runtime call is left alone: the call holds the machine, and a stop beside it would only queue behind it.
    fn stop_running(self: &Arc<Self>, within: Duration) {
        let deadline = Instant::now() + within;
        let ids = state::machine_ids(&self.config.state_dir).unwrap_or_default();
        let (done, stopped) = std::sync::mpsc::channel();
        let mut asked = 0;
        for id in ids.into_iter().filter(|id| !self.converging(id)) {
            let server = self.clone();
            let done = done.clone();
            let spawned = std::thread::Builder::new()
                .name("close-stop".into())
                .spawn(move || {
                    let result = match server.runtime.state(&id) {
                        Ok(State::Running) => server.stop_machine(&id).map(|()| true),
                        Ok(_) => Ok(false),
                        Err(e) => Err(e),
                    };
                    let _ = done.send((id, result));
                });
            if spawned.is_ok() {
                asked += 1;
            }
        }
        drop(done);
        let mut answered = 0;
        while answered < asked {
            let left = deadline.saturating_duration_since(Instant::now());
            let Ok((id, result)) = stopped.recv_timeout(left) else {
                break;
            };
            answered += 1;
            match result {
                Ok(true) => {
                    tracing::info!(machine = %id, "vm runner: stopped the machine before closing")
                }
                Ok(false) => {}
                Err(e) => {
                    tracing::warn!(machine = %id, error = %format!("{e:#}"), "vm runner: could not stop the machine before closing")
                }
            }
        }
        if answered < asked {
            tracing::warn!(
                left = asked - answered,
                grace_secs = within.as_secs(),
                "vm runner: machines were still stopping when the runner closed"
            );
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the part of closing that does not wait: no new work is taken, what runs is cancelled, and every status read waiting on a change answers now. The HTTP server's drain waits for those reads, so this comes before it.
    pub fn stop_taking_work(&self) {
        locked(&self.machines).closed = true;
        self.changed.notify_all();
        self.forwarder.unpublish_all();
        self.links.stop_all();
        self.lifetime.cancel();
        self.work.close();
    }

    // UNIT_BOUNDARY_DESCRIPTION: work that belongs to no machine — the disk-template warm-up — joined to the same barrier as a machine's worker, so closing the runner cancels and waits for everything it started. Work offered after close is refused.
    pub fn background(&self, work: impl FnOnce(CancellationToken) + Send + 'static) {
        if locked(&self.machines).closed {
            return;
        }
        let lifetime = self.lifetime.clone();
        self.work.spawn_blocking(move || work(lifetime));
    }

    // UNIT_BOUNDARY_DESCRIPTION: one periodic task of the runner: `work` on a blocking thread, one period after the runner starts and then every `period`, until the runner closes. Both the loop and each pass of it are tracked with the runner's other work, so closing cancels the wait between passes and waits for the pass in flight. It holds the runner weakly, so a task left after the last owner ends instead of keeping it alive. A pass that panics is left to the next one rather than stopping the timer: a lease, a grant or a log that stops being refreshed is worse than a pass that failed.
    fn every(
        self: &Arc<Self>,
        period: Duration,
        work: impl Fn(&Arc<Self>) + Send + Sync + 'static,
    ) {
        let server = Arc::downgrade(self);
        let lifetime = self.lifetime.clone();
        let work = Arc::new(work);
        self.work.spawn(async move {
            loop {
                tokio::select! {
                    _ = lifetime.cancelled() => return,
                    _ = tokio::time::sleep(period) => {}
                }
                let Some(server) = server.upgrade() else {
                    return;
                };
                let pass = work.clone();
                let _ = tokio::task::spawn_blocking(move || pass(&server)).await;
            }
        });
    }

    pub fn list(&self) -> anyhow::Result<Vec<String>> {
        Ok(state::machine_ids(&self.config.state_dir)?
            .into_iter()
            .collect())
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether this runner can reach the node image cache service now, asked by the controller before it holds a changed runner pod back for a busy agent. A runner with no service configured needs no one and answers reachable, since it boots only the trees staged on its node.
    pub fn image_cache(&self) -> RunnerImageCache {
        match &self.config.images {
            Some(images) => images.reach(),
            None => RunnerImageCache::default(),
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: takes the controller's desired spec for one machine and answers with its status. The spec replaces any spec not yet acted on. When the machine needs work and no worker is converging it, one is started and the answer reports its first action as the state. A spec that would boot a machine the runner's memory cannot hold is refused here and not stored, so nothing is created for it. While a seed is being uploaded the spec is stored and no worker is started, because a guest booted then would read half a seed; the controller's next ensure after the upload starts it.
    pub fn put(
        self: &Arc<Self>,
        id: &str,
        mut spec: MachineSpec,
    ) -> Result<MachineStatus, Rejected> {
        check_id(id)?;
        admissible(&spec).map_err(Rejected::bad_request)?;
        gateway_port_admissible(&spec, &self.config.ports).map_err(Rejected::bad_request)?;
        {
            let mut machines = locked(&self.machines);
            let entry = machines.entries.entry(id.to_string()).or_default();
            if !spec.running && entry.restarts != 0 {
                entry.restarts = 0;
                self.bump(entry);
            }
            // UNIT_BOUNDARY_DESCRIPTION: an owner that asked the machine down ends the report of what took its VMM down: a hibernated machine the kernel killed says it is hibernated, not that it is short of memory it no longer asks for.
            if !spec.running && entry.killed.take().is_some() {
                self.bump(entry);
            }
            let known = &mut entry.secrets;
            for value in spec.env.values() {
                if !known.contains(value) {
                    known.push(value.clone());
                }
            }
        }
        loop {
            if !self.converging(id) && !self.seen_lately(id) {
                self.observe(id, true);
            }
            let (state, mut status) = self.report(id);
            let action = self.next_action(id, &spec, state, status.ready);
            let converging = self.converging(id);
            let boots = spec.running && (converging || action.is_some_and(|a| a != Action::Stop));
            let _admitting = boots.then(|| locked(&self.admission));
            if boots || action == Some(Action::Create) {
                if let Some(full) = self.storage_critical() {
                    if self.writes_much(id, action) || (full.full() && self.another_up(id)) {
                        return Ok(self.refuse(id, status, REASON_STORAGE_FULL, full.refusal()));
                    }
                    self.hold_growth(id, &mut spec);
                }
            }
            if boots {
                if let Err((reason, e)) = self.room_for(id, &spec, false) {
                    // UNIT_BOUNDARY_DESCRIPTION: a start waiting for the node is not a refusal the alert is about: it is retried at the machine watch's cadence and ends when the node enacts the resize or the room it granted is freed, where an out-of-capacity refusal is the owner's pool being full until agents stop.
                    if reason == REASON_OUT_OF_CAPACITY {
                        self.metrics.refused();
                    }
                    return Ok(self.refuse(id, status, reason, e.to_string()));
                }
            }
            let mut machines = locked(&self.machines);
            if machines.closed {
                return Err(shutting_down());
            }
            let entry = machines.entries.entry(id.to_string()).or_default();
            if entry.deleting {
                if entry.converging || entry.deletes > 0 || Arc::strong_count(&entry.calls) > 1 {
                    return Ok(status);
                }
                entry.deleting = false;
                entry.cancel = None;
            }
            if converging && !entry.converging {
                continue;
            }
            entry.desired = Some(spec);
            entry.asked += 1;
            if entry.converging || entry.seeding {
                return Ok(status);
            }
            let Some(action) = action else {
                if entry.failure.take().is_some() {
                    self.bump(entry);
                    drop(machines);
                    return Ok(self.status(id));
                }
                return Ok(status);
            };
            entry.converging = true;
            entry.action = Some(action);
            entry.action_since = Some(Instant::now());
            entry.acting_mib = entry.desired.as_ref().map_or(0, |d| d.memory_mib);
            self.bump(entry);
            status.version = entry.version;
            let asked = entry.asked;
            drop(machines);
            let server = self.clone();
            let target = id.to_string();
            self.work.spawn_blocking(move || {
                let server = server.clone();
                server.converge(&target, action, asked);
            });
            status.state = action.label().to_string();
            status.ready = false;
            return Ok(status);
        }
    }

    fn refuse(
        &self,
        id: &str,
        mut status: MachineStatus,
        reason: &'static str,
        message: String,
    ) -> MachineStatus {
        let mut machines = locked(&self.machines);
        let entry = machines.entries.entry(id.to_string()).or_default();
        entry.failure = Some(Failed {
            message: message.clone(),
            reason,
        });
        self.bump(entry);
        status.version = entry.version;
        status.message = message;
        status.reason = reason.to_string();
        status.ready = false;
        status
    }

    pub fn get(&self, id: &str) -> Result<MachineStatus, Rejected> {
        check_id(id)?;
        Ok(self.status(id))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the long-poll behind a status read: answers as soon as the machine's status version is no longer `since`, or once `timeout`, capped at STATUS_WAIT_CAP, passes with no change.
    pub fn wait(&self, id: &str, since: u64, timeout: Duration) -> Result<MachineStatus, Rejected> {
        check_id(id)?;
        self.wait_changed(since, timeout, |machines| {
            machines.entries.get(id).map_or(0, |e| e.version)
        });
        Ok(self.status(id))
    }

    fn bump(&self, entry: &mut MachineEntry) {
        entry.version = self.versions.fetch_add(1, Ordering::Relaxed) + 1;
        self.changed.notify_all();
    }

    fn end_worker(&self, id: &str, entry: &mut MachineEntry) {
        self.release_hold(id);
        entry.converging = false;
        entry.action = None;
        entry.action_since = None;
        entry.acting_mib = 0;
        self.bump(entry);
    }

    // UNIT_BOUNDARY_DESCRIPTION: removes a machine, its disks and its state, and answers only once they are gone. It marks the machine as being deleted, so its worker takes no further action and any spec stored behind the current one is dropped, cancels the machine's token so an action waiting on a fetch returns now, then waits up to DELETE_WAIT for the action in flight to return. A probe in flight is waited out the same way, since one that read the port before the delete would otherwise bind it again after the delete unpublished it, and the next machine given that port could not bind it. The same wait, polled since such a call returns on a thread that cannot signal it, covers a runtime call the worker gave up on at RUNTIME_CALL_LIMIT, which still holds the runtime's lock on the machine, and the runtime's own delete, which gets only what is left of DELETE_WAIT. A call still running then is answered with a 503, and the delete starts no runtime call of its own behind it, so a VMM stuck for good costs one blocked thread rather than one per retry; the mark stays, so the worker ends when its call returns, and the controller's next delete finds it gone.
    pub fn delete(&self, id: &str) -> Result<(), Rejected> {
        self.delete_within(id, DELETE_WAIT)
    }

    fn delete_within(&self, id: &str, wait: Duration) -> Result<(), Rejected> {
        check_id(id)?;
        let deadline = Instant::now() + wait;
        {
            let mut machines = locked(&self.machines);
            let entry = machines.entries.entry(id.to_string()).or_default();
            entry.deleting = true;
            entry.deletes += 1;
            entry
                .cancel
                .get_or_insert_with(|| self.lifetime.child_token())
                .cancel();
            while let Some(doing) = machines.entries.get(id).and_then(|e| {
                let busy = e.converging || e.probing || Arc::strong_count(&e.calls) > 1;
                let doing = if e.converging {
                    e.action.map_or("in a runtime call", Action::label)
                } else if e.probing {
                    "probing its port"
                } else {
                    "in a runtime call"
                };
                busy.then_some(doing)
            }) {
                let left = deadline.saturating_duration_since(Instant::now());
                if left.is_zero() {
                    if let Some(entry) = machines.entries.get_mut(id) {
                        entry.deletes -= 1;
                    }
                    return Err(Rejected::unavailable(format!(
                        "the machine is still {doing}; it is deleted once that returns, so ask again"
                    )));
                }
                machines = match self.settled.wait_timeout(machines, left.min(BOUNDED_TICK)) {
                    Ok((guard, _)) => guard,
                    Err(e) => e.into_inner().0,
                };
            }
        }
        let removed = self.remove(id, deadline);
        {
            let mut machines = locked(&self.machines);
            if removed.is_ok() {
                machines.entries.remove(id);
                self.changed.notify_all();
            } else if let Some(entry) = machines.entries.get_mut(id) {
                entry.deletes -= 1;
                if entry.deletes == 0 && Arc::strong_count(&entry.calls) == 1 {
                    entry.deleting = false;
                    entry.cancel = None;
                }
            }
        }
        removed?;
        self.forwarder.unpublish(id);
        self.links.stop(id);
        Ok(())
    }

    fn remove(&self, id: &str, deadline: Instant) -> Result<(), Rejected> {
        let runtime = self.runtime.clone();
        let target = id.to_string();
        self.runtime_call(
            id,
            "the runtime's delete",
            deadline.saturating_duration_since(Instant::now()),
            move || runtime.delete(&target),
        )
        .map_err(|e| {
            if self.runtime_calls(id) > 0 {
                Rejected::unavailable(format!(
                    "{e:#}; the machine is deleted once it returns, so ask again"
                ))
            } else {
                Rejected::internal(format!("{e:#}"))
            }
        })?;
        let dir = machine_dir(&self.config.state_dir, id)
            .ok_or_else(|| Rejected::bad_request("invalid machine id"))?;
        match fs::remove_dir_all(&dir) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
                Err(Rejected::internal(e.to_string()))
            }
            _ => Ok(()),
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: takes the right to write a machine's seed. Only a machine that exists and is stopped with nothing in flight is seeded, because the seed is read by the guest's first boot and a machine that is booting could read it half-written. The claim is held until the returned upload is committed or dropped, and no worker starts meanwhile. The machine's disk size bounds the seed: a home larger than the disk it is restored onto could never fit there. An upload let in by a seed capability rather than the token is held to more, checked under the same claim: see `capability_may_seed`.
    pub fn claim_seed(
        self: &Arc<Self>,
        id: &str,
        capability: Option<Verified>,
    ) -> Result<Seeding, Rejected> {
        check_id(id)?;
        let spec = read_spec(&self.config.state_dir, id)
            .ok_or_else(|| Rejected::not_found(format!("machine {id} does not exist")))?;
        if let Some(full) = self.storage_critical() {
            return Err(Rejected::insufficient_storage(full.refusal()));
        }
        let desired = {
            let mut machines = locked(&self.machines);
            let closed = machines.closed;
            let entry = machines.entries.entry(id.to_string()).or_default();
            if closed || entry.converging || entry.deleting || entry.seeding {
                return Err(Rejected::conflict(format!(
                    "machine {id} is busy; a seed is written only to a stopped machine with nothing in flight"
                )));
            }
            entry.seeding = true;
            entry.desired.clone()
        };
        let mut seeding = Seeding {
            server: self.clone(),
            id: id.to_string(),
            limit: u64::try_from(spec.storage_gib).unwrap_or(0) << 30,
            file: None,
            capability: None,
        };
        match self.runtime.state(id) {
            Ok(State::Stopped) => {}
            Ok(state) => {
                return Err(Rejected::conflict(format!(
                    "machine {id} is {state}; a seed is written only to a stopped machine"
                )))
            }
            Err(e) => return Err(Rejected::internal(format!("{e:#}"))),
        }
        let dir = state::require_machine_dir(&self.config.state_dir, id)
            .map_err(|e| Rejected::bad_request(e.to_string()))?;
        let share = dir.join(SHARE_DIR);
        if let Some(verified) = capability {
            let latest = desired.as_ref().unwrap_or(&spec);
            if let Err(refused) = capability_may_seed(id, latest, &dir, &verified) {
                tracing::warn!(
                    target: "security",
                    event = "seed.deny",
                    machine = %id,
                    capability = %verified.fingerprint,
                    reason = %refused.message,
                    "a seed capability was refused"
                );
                return Err(refused);
            }
            seeding.capability = Some(verified);
        }
        seeding.file = Some(
            SeedFile::create(&share)
                .map_err(|e| Rejected::internal(format!("staging the seed: {e}")))?,
        );
        Ok(seeding)
    }

    // UNIT_BOUNDARY_DESCRIPTION: removes the seed a machine has booted from and, when no upload holds the claim, whatever a runner killed mid-upload staged beside it. The check and the removal share one critical section, so a claim taken meanwhile cannot have its fresh staged file removed under it.
    pub fn remove_seed(&self, id: &str) -> Result<(), Rejected> {
        check_id(id)?;
        let dir = state::require_machine_dir(&self.config.state_dir, id)
            .map_err(|e| Rejected::bad_request(e.to_string()))?;
        let share = dir.join(SHARE_DIR);
        {
            let machines = locked(&self.machines);
            if !machines.entries.get(id).is_some_and(|e| e.seeding) {
                share::remove_staged_seed(&share).map_err(|e| Rejected::internal(e.to_string()))?;
            }
        }
        share::remove_seed(&share)
            .and_then(|()| share::forget_seed_digest(&dir))
            .map_err(|e| Rejected::internal(e.to_string()))
    }

    // UNIT_BOUNDARY_DESCRIPTION: runs one start, stop or delete call into the runtime through `bounded`, holding the machine's `calls` until the call itself returns rather than until the runner stops waiting for it.
    fn runtime_call<T: Send + 'static>(
        &self,
        id: &str,
        what: &str,
        limit: Duration,
        work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
    ) -> anyhow::Result<T> {
        let held = locked(&self.machines)
            .entries
            .entry(id.to_string())
            .or_default()
            .calls
            .clone();
        bounded(what, Some(limit), None, None, move || {
            let _held = held;
            work()
        })
    }

    fn runtime_calls(&self, id: &str) -> usize {
        locked(&self.machines)
            .entries
            .get(id)
            .map_or(0, |e| Arc::strong_count(&e.calls) - 1)
    }

    fn converging(&self, id: &str) -> bool {
        locked(&self.machines)
            .entries
            .get(id)
            .is_some_and(|e| e.converging)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the worker that brings one machine to its latest spec. It runs one action, and steps again only if a newer spec arrived while that action ran — which is how a stop sent mid-boot is honoured once the boot returns. It never steps again on its own result: an action that succeeds and still leaves the machine short, such as a guest that dies as it boots, is retried on the next reconcile rather than in a tight loop. Each decision to end is taken in the critical section that ends the worker, because a spec a PUT stored between the two would find the worker still marked and start none.
    fn converge(self: &Arc<Self>, id: &str, first: Action, asked: u64) {
        let mut settle = Settle {
            server: self,
            id,
            armed: true,
        };
        let mut planned = Some((first, asked));
        loop {
            // UNIT_BOUNDARY_DESCRIPTION: the admission of a planned boot is held until the boot is recorded as the machine's action, so a start admitted meanwhile on a full claim counts it as up; on a critical claim the boot keeps the disk size it has, as a put's would.
            let (action, asked, admitted) = match planned.take() {
                Some((action, asked)) => (action, asked, None),
                None => match self.plan_next(id) {
                    Ok((action, asked)) => {
                        // UNIT_BOUNDARY_DESCRIPTION: an action planned here follows one that has ended, which may have left the machine holding nothing: a boot that failed, or a stop. It is a new operation, so it is admitted on its own merits and against the spec it will run with, rather than inheriting the admission of the action before it. The action in flight keeps the admission it was given, which is why this sits on the planned path only.
                        let mut admitted = None;
                        if action != Action::Stop {
                            // UNIT_BOUNDARY_DESCRIPTION: a refusal ends this worker only while the count it refused is still the newest spec. A spec accepted behind it started no worker of its own, because this one still held the machine, so ending here would leave it stopped until something else asked again.
                            match self.admit(id, action, asked) {
                                Ok(granted) => admitted = Some(granted),
                                Err(refused) => {
                                    #[cfg(test)]
                                    if let Some((reached, release)) =
                                        locked(&self.refusal_gate).take()
                                    {
                                        let _ = reached.send(());
                                        let _ = release.recv();
                                    }
                                    if settle.settles(&mut locked(&self.machines), Some(refused)) {
                                        return;
                                    }
                                    continue;
                                }
                            }
                        }
                        (action, asked, admitted)
                    }
                    Err(seen) => {
                        if settle.settles(&mut locked(&self.machines), Some(seen)) {
                            return;
                        }
                        continue;
                    }
                },
            };
            let mut spec = {
                let mut machines = locked(&self.machines);
                if settle.settles(&mut machines, None) {
                    return;
                }
                let Some(entry) = machines.entries.get_mut(id) else {
                    return;
                };
                if entry.asked != asked {
                    continue;
                }
                entry.action = Some(action);
                entry.action_since = Some(Instant::now());
                entry.health.action_started();
                entry.seen = None;
                entry.looked += 1;
                self.bump(entry);
                let spec = entry.desired.clone().unwrap_or_default();
                entry.acting_mib = spec.memory_mib;
                spec
            };
            if let Some((admitting, critical)) = admitted {
                drop(admitting);
                if critical {
                    self.hold_growth(id, &mut spec);
                }
            }
            self.run(id, action, spec);
            if settle.settles(&mut locked(&self.machines), Some(asked)) {
                return;
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the machine may run `action`, planned from spec count `asked`, refusing it in the machine's own words when the owner's pool or the node's grant has no room for the footprint that action asks for, or the claim refuses it as a put would (a write that adds much on a critical claim, a boot beside another machine up on a full one, see `another_up`), and answering the count of specs the refusal was decided under. A spec stored since the plan is not judged here: the worker plans again for it. Under the admission lock, which the caller keeps until it records the action, so two machines cannot both be admitted into the same room; the answer also says whether the claim is critical, so the boot holds its disk at the size it has.
    fn admit(
        &self,
        id: &str,
        action: Action,
        asked: u64,
    ) -> Result<(std::sync::MutexGuard<'_, ()>, bool), u64> {
        let admitting = locked(&self.admission);
        let spec = {
            let machines = locked(&self.machines);
            match machines.entries.get(id) {
                None => return Ok((admitting, false)),
                Some(entry) if entry.asked != asked => return Err(asked),
                Some(entry) => entry.desired.clone().unwrap_or_default(),
            }
        };
        let critical = self.storage_critical();
        let refused = match critical {
            Some(claim)
                if self.writes_much(id, Some(action)) || (claim.full() && self.another_up(id)) =>
            {
                Err((REASON_STORAGE_FULL, anyhow::anyhow!(claim.refusal())))
            }
            _ => self.room_for(id, &spec, true),
        };
        let Err((reason, e)) = refused else {
            return Ok((admitting, critical.is_some()));
        };
        if reason == REASON_OUT_OF_CAPACITY {
            self.metrics.refused();
        }
        // UNIT_BOUNDARY_DESCRIPTION: a spec stored while the claim was measured is planned again by the worker, so the refusal is kept only while the spec it judged is the newest: a wake cancelled meanwhile does not leave its refusal on a stopped machine.
        let mut machines = locked(&self.machines);
        if let Some(entry) = machines.entries.get_mut(id).filter(|e| e.asked == asked) {
            entry.failure = Some(Failed {
                message: e.to_string(),
                reason,
            });
            self.bump(entry);
        }
        Err(asked)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the step towards the spec stored while the last action ran, against what the runtime reports now. Nothing to do, or a runtime that cannot be read, answers with the count of specs it planned from, so the worker ends only if no newer spec arrived meanwhile.
    fn plan_next(&self, id: &str) -> Result<(Action, u64), u64> {
        let (desired, asked) = {
            let machines = locked(&self.machines);
            let entry = machines.entries.get(id).ok_or(0u64)?;
            (entry.desired.clone().ok_or(entry.asked)?, entry.asked)
        };
        let seen = self.observe(id, false);
        let state = if seen.error.is_some() {
            State::Unknown
        } else {
            seen.state
        };
        let ready = state == State::Running && seen.ready;
        self.next_action(id, &desired, state, ready)
            .map(|action| (action, asked))
            .ok_or(asked)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the next action for a machine, as plan::step decides it, except that a machine another VM runtime booted is rebooted onto this runner's own when the runtime cannot say what state it is in (see foreign). For any other machine an unknown state is no reason to act.
    fn next_action(
        &self,
        id: &str,
        desired: &MachineSpec,
        state: State,
        ready: bool,
    ) -> Option<Action> {
        if state == State::Unknown && desired.running && self.foreign(id) {
            return Some(Action::Restart { unhealthy: true });
        }
        step(
            read_spec(&self.config.state_dir, id).as_ref(),
            desired,
            state,
            ready,
            self.dead_for_long(id),
        )
    }

    fn run(self: &Arc<Self>, id: &str, action: Action, mut spec: MachineSpec) {
        let auths = std::mem::take(&mut spec.pull_auths);
        let started = Instant::now();
        let result = match action {
            Action::Stop => self.stop_machine(id),
            Action::Create => self.create(id, &spec, &auths),
            Action::Start | Action::Restart { .. } => self.reshape(id, &spec, &auths, action),
        };
        self.metrics
            .operation(action, started.elapsed(), result.is_ok());
        let failure = result.err().and_then(|e| {
            // UNIT_BOUNDARY_DESCRIPTION: a VMM a signal took during its boot is the reason the machine restarted, not a boot that broke: the start fails either way, and only this says the kernel took it for memory or its own filter killed it.
            if let Some(killed) = e.downcast_ref::<crate::runtime::VmmKilled>() {
                let message = format!("{e:#}");
                tracing::error!(machine = %id, op = action.label(), error = %message, "machine action failed");
                // UNIT_BOUNDARY_DESCRIPTION: this machine's own VMM ended by this signal, which is the evidence a hold is made of: it is captured here, where the death is still the one this action's pid named, and before the reason is decided, since a recovery may already have taken longer than a credit's window.
                if killed.signal == libc::SIGKILL {
                    self.claim_own_kill(id);
                }
                if self.report_kill(id, killed.pid, killed.signal) {
                    return None;
                }
            }
            let mut message = format!("{e:#}");
            tracing::error!(machine = %id, op = action.label(), error = %message, "machine action failed");
            let mut reason = failure_reason(&e);
            if reason == REASON_BOOT_FAILED {
                let tail = self.console_tail(id);
                if let Some((why, explained)) = self.boot_trouble(&tail) {
                    reason = why;
                    message = format!("{explained}; {message}");
                }
                message = with_console(&message, &tail);
            }
            self.metrics.failed(action, reason);
            Some(Failed { message, reason })
        });
        {
            let mut machines = locked(&self.machines);
            if let Some(entry) = machines.entries.get_mut(id) {
                entry.failure = failure;
                self.bump(entry);
            }
        }
        self.observe(id, false);
    }

    fn create(
        self: &Arc<Self>,
        id: &str,
        spec: &MachineSpec,
        auths: &[String],
    ) -> anyhow::Result<()> {
        write_share(
            &self.config.state_dir,
            id,
            spec,
            self.config.init.as_deref(),
            self.config.runc.as_deref(),
        )?;
        let port = {
            let _ports = locked(&self.ports);
            state::allocate_port(&self.config.state_dir, id, self.config.ports.clone())?
        };
        let (image, launch, digest) = self.resolve(id, spec, auths)?;
        self.record_digest(id, digest.as_deref())?;
        let dir = state::require_machine_dir(&self.config.state_dir, id)?;
        self.runtime.create(
            id,
            &Machine {
                spec,
                image: &image,
                host_port: port + LOOPBACK_OFFSET,
                share: &dir.join(SHARE_DIR),
                launch: &launch,
            },
        )?;
        write_spec(&self.config.state_dir, id, spec)?;
        self.forwarder.publish(id, port)?;
        self.serve_link(id, spec);
        if !spec.running {
            return Ok(());
        }
        self.seed_ready(id, spec)?;
        self.start_machine(id, Action::Create, spec, digest.as_deref())
    }

    // UNIT_BOUNDARY_DESCRIPTION: brings an existing machine to the spec in place: stopped if running, its record updated, started again — so it keeps its disk and its port, whatever changed. The stored spec is what the record holds, so it is written as the record is, before the boot: a boot that fails leaves the next action comparing against the shape the machine really has. A new image is fetched and its launch read before the machine is touched, so the agent is down for the stop and boot and not for a pull, and a pull that fails leaves it running as it was. The image is also resolved again when the record's tree is gone from the host — evicted, or an image directory moved or relaid under a stopped machine — because a start boots the path the record names and would otherwise fail every time until the image changed. The new digest is recorded only once the old machine is stopped, which is when the cache stops holding the old tree for it.
    fn reshape(
        self: &Arc<Self>,
        id: &str,
        spec: &MachineSpec,
        auths: &[String],
        action: Action,
    ) -> anyhow::Result<()> {
        self.seed_ready(id, spec)?;
        write_share(
            &self.config.state_dir,
            id,
            spec,
            self.config.init.as_deref(),
            self.config.runc.as_deref(),
        )?;
        let applied = state::read_applied_spec(&self.config.state_dir, id)
            .map_err(|e| anyhow::anyhow!("reading the machine's applied spec: {e}"))?;
        if spec.running {
            self.hold_images();
        }
        // UNIT_BOUNDARY_DESCRIPTION: a restart that keeps the image stops the old VM before image validation (once port publication succeeds and the link role is updated), so a revoked setting such as an egress allowlist is not left running when image validation fails and the machine waits for the next attempt. A restart that replaces the image is the other way round: the new image is fetched and its launch read before the machine is touched, so a pull that fails leaves it running as it was.
        let names_it = applied
            .as_ref()
            .is_some_and(|applied| applied.image == spec.image);
        let restarts = matches!(action, Action::Restart { .. });
        if restarts && names_it {
            let port = state::port(&self.config.state_dir, id);
            if port != 0 {
                self.forwarder.publish(id, port)?;
            }
            self.serve_link(id, spec);
            self.stop_for_restart(id, action)?;
        }
        // UNIT_BOUNDARY_DESCRIPTION: the tree the record boots is a question only for a spec the record already names. An image update resolves the image it asks for, and no digest of the one it leaves decides that image, so a digest record that cannot be parsed leaves the replacement to its own resolution. A machine's record is written before the spec it was asked for, so an update stopped between the two leaves a spec naming one image while the record boots another tree: that tree is not the pin, and booting it can clear the pin's kept root if the two declare different generations. What the wake reuses is what it can prove: the tree staged for the spec's own image, or this cache's entry of the digest that names that tree, whether or not the state kept that digest. A tree it can prove neither of is not booted, and neither is an entry whose launch record is gone: the wake says so and is retried, since naming either by its path would clear the kept root.
        let mut boot_digest: Option<String> = None;
        let image = if !names_it {
            let resolved = self.resolve(id, spec, auths)?;
            boot_digest = resolved.2.clone();
            Some(resolved)
        } else {
            let tree = self.runtime.image_path(id)?;
            let recorded = self.recorded_digest(id)?;
            // UNIT_BOUNDARY_DESCRIPTION: a recorded digest whose configured cache `rootfs` is the same directory as the machine's tree by device and inode proves the machine boots that cache entry even through another bind mount, so staged lookup and pin resolution are skipped and the machine keeps its path.
            let same_recorded_entry = recorded
                .as_deref()
                .zip(tree.as_deref())
                .filter(|(digest, tree)| {
                    (!spec.image.contains('@') || pinned_digest(&spec.image) == Some(*digest))
                        && crate::files::same_dir(
                            tree,
                            &cache::digest_path(&self.config.image_dir, digest).join(ROOTFS_DIR),
                        )
                })
                .map(|(digest, _)| digest.to_string());
            if let Some(digest) = same_recorded_entry {
                let entry_dir = cache::digest_path(&self.config.image_dir, &digest);
                match read_launch(&entry_dir) {
                    Ok(Some(_)) => {
                        boot_digest = Some(digest);
                        None
                    }
                    Ok(None) => {
                        return Err(crate::fetch::unusable(format!(
                            "the machine's image cache holds no launch record beside {}, so the entry is not whole; the machine is not booted on it and the wake is retried; to recover, select an image pinned to a different digest. Do not remove this shared cache entry while any VM may be using it.",
                            entry_dir.join(ROOTFS_DIR).display()
                        )));
                    }
                    Err(e) => {
                        return Err(e.context(format!(
                            "reading the launch record beside {}",
                            entry_dir.join(crate::launch::LAUNCH_FILE).display()
                        )));
                    }
                }
            } else {
                let names_pin =
                    self.names_the_pin(recorded.as_deref(), tree.as_deref(), &spec.image)?;
                let entry = match tree.as_deref() {
                    Some(tree) if names_pin => cache::entry_of(tree, &self.config.image_dir)?,
                    _ => None,
                };
                // UNIT_BOUNDARY_DESCRIPTION: a staged alias to the cache entry the machine recorded changes nothing: that entry is what it boots and what the runner holds, so its digest is kept, held and passed to the start, and the alias's launch record is never opened.
                let recorded_entry = entry
                    .as_ref()
                    .filter(|(_, digest)| recorded.as_deref() == Some(digest.as_str()));
                // UNIT_BOUNDARY_DESCRIPTION: a staged tree is proven by a matching directory with a readable launch record beside it, so a bare `rootfs` link is no proof of anything. Its record is read only once its `rootfs` resolves to the machine's tree and that tree is not already the cache entry the machine recorded, so a staged directory for anything else is never opened, and a record beside a tree that does match reports why it cannot be read.
                let staged = names_pin
                    && recorded_entry.is_none()
                    && self.stages_the_tree(tree.as_deref(), &spec.image)?;
                if !names_pin {
                    // UNIT_BOUNDARY_DESCRIPTION: a spec naming a digest the machine did not record, or one this runner cannot key an entry by, is resolved again: its tree is not booted on a match of its path. A single staged lookup decides staging first; on a miss, before fetching a pin from the cache, any surviving `rootfs` directory for that digest that the cache would treat as incomplete is refused rather than replaced under a live machine.
                    let image = &spec.image;
                    if !is_image_ref(image) || image.contains("..") {
                        anyhow::bail!("invalid image reference {image:?}");
                    }
                    let resolved = if let Some((staged, launch)) = self.staged_image(image)? {
                        self.metrics.lookup(true);
                        (staged.to_string_lossy().into_owned(), launch, None)
                    } else {
                        if let Some(pinned) = pinned_digest(image) {
                            let pinned_entry = cache::digest_path(&self.config.image_dir, pinned);
                            let pinned_rootfs = pinned_entry.join(ROOTFS_DIR);
                            let surviving = match fs::metadata(&pinned_rootfs) {
                                Ok(found) => found.is_dir(),
                                Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
                                Err(e) => {
                                    return Err(anyhow::Error::new(e).context(format!(
                                        "checking the pinned image tree {}",
                                        pinned_rootfs.display()
                                    )));
                                }
                            };
                            if surviving
                                && crate::imagecache::cached_entry(&pinned_entry)?.is_none()
                            {
                                return Err(crate::fetch::unusable(format!(
                                    "the machine's image cache holds an incomplete entry beside {}, so the machine is not booted on it and the wake is retried",
                                    pinned_rootfs.display()
                                )));
                            }
                        }
                        self.fetch(id, image, auths)?
                    };
                    boot_digest = resolved.2.clone();
                    // UNIT_BOUNDARY_DESCRIPTION: once pin resolution confirms the digest, a machine whose existing path already names that same entry by device and inode keeps its path rather than rewriting it (which would change the path-based root marker for an image without a declared generation); only the digest record is updated.
                    if let (Some(tree), Some(digest)) = (tree.as_deref(), boot_digest.as_deref()) {
                        if crate::files::same_dir(
                            tree,
                            &cache::digest_path(&self.config.image_dir, digest).join(ROOTFS_DIR),
                        ) {
                            self.record_digest(id, Some(digest))?;
                            None
                        } else {
                            Some(resolved)
                        }
                    } else {
                        Some(resolved)
                    }
                } else if staged {
                    // UNIT_BOUNDARY_DESCRIPTION: the staged link and its launch record prove which tree the machine boots, so a digest that names no entry here is stale: it is cleared, and the tree is named by the launch record beside the tree the record names (see image_identity) — never by the cache entry its target is shaped like.
                    if recorded.is_some() {
                        self.record_digest(id, None)?;
                    }
                    None
                } else if let Some((_, digest)) = &entry {
                    // UNIT_BOUNDARY_DESCRIPTION: the tree is this cache's own entry of `digest`, which is what the machine boots and what the runner holds, whatever digest another image recorded. Its record being gone is a refusal, never a tree named by its path.
                    match self.runtime.image_tree(id)? {
                        Some(ImageTree::Incomplete { tree, .. }) => {
                            return Err(crate::fetch::unusable(format!(
                                "the machine's image cache holds no launch record beside {}, so the entry is not whole; the machine is not booted on it and the wake is retried; to recover, select an image pinned to a different digest. Do not remove this shared cache entry while any VM may be using it.",
                                tree.display()
                            )));
                        }
                        Some(ImageTree::Gone) | None => {
                            let resolved = self.resolve(id, spec, auths)?;
                            boot_digest = resolved.2.clone();
                            Some(resolved)
                        }
                        Some(ImageTree::Whole(_)) => {
                            if recorded.as_deref() != Some(digest.as_str()) {
                                self.record_digest(id, Some(digest))?;
                            }
                            boot_digest = Some(digest.clone());
                            None
                        }
                    }
                } else {
                    match self.runtime.image_tree(id)? {
                        Some(ImageTree::Gone) | None => {
                            let resolved = self.resolve(id, spec, auths)?;
                            boot_digest = resolved.2.clone();
                            Some(resolved)
                        }
                        // UNIT_BOUNDARY_DESCRIPTION: a tree that is neither the one staged for this image nor an entry of this runner's cache is no tree the wake can prove: naming it by its path is another image to platform-init, which clears the kept root.
                        _ => {
                            return Err(crate::fetch::unusable(format!(
                                "the tree the machine's record names is neither the one staged for {} nor an entry of this runner's image cache, so it is not booted and the wake is retried",
                                spec.image
                            )));
                        }
                    }
                }
            }
        };
        if !(restarts && names_it) {
            let port = state::port(&self.config.state_dir, id);
            if port != 0 {
                self.forwarder.publish(id, port)?;
            }
            self.serve_link(id, spec);
        }
        if restarts && !names_it {
            self.stop_for_restart(id, action)?;
        }
        if let Some((_, _, digest)) = &image {
            self.record_digest(id, digest.as_deref())?;
        }
        self.runtime.update(
            id,
            &Update {
                desired: spec,
                applied: applied.as_ref(),
                image: image
                    .as_ref()
                    .map(|(image, launch, _)| (image.as_str(), launch)),
            },
        )?;
        write_spec(&self.config.state_dir, id, spec)?;
        self.start_machine(id, action, spec, boot_digest.as_deref())
    }

    fn stop_for_restart(&self, id: &str, action: Action) -> anyhow::Result<()> {
        if let Action::Restart { unhealthy: true } = action {
            if let Some(entry) = locked(&self.machines).entries.get_mut(id) {
                entry.restarts += 1;
                entry.gave_up = Some(Instant::now());
                let quiet = entry
                    .health
                    .quiet_since
                    .and_then(|since| since.elapsed().ok());
                tracing::warn!(machine = %id, restarts = entry.restarts, quiet_secs = quiet.map_or(0, |q| q.as_secs()), "guest stopped answering; restarting the machine");
                self.bump(entry);
            }
            self.metrics.unhealthy_restart();
        }
        self.stop_machine(id)
    }

    // UNIT_BOUNDARY_DESCRIPTION: a machine whose spec expects a seed starts only while its share holds exactly that seed, or once its home is known to have come from it. A runner claim lost or recreated, a node that crashed before the upload was durable, or an operator can each take the seed away, and a machine started then would have platform-init refuse the boot at best. Refusing here, under a reason of its own, is what tells the controller to copy the home again rather than wait on a boot that can never succeed. A disk that already holds some other home is refused the same way, since that home is not the one the migration brought. The seed is compared by the digest its upload was answered with and by its size, not read again.
    fn seed_ready(&self, id: &str, spec: &MachineSpec) -> anyhow::Result<()> {
        let Some(expected) = &spec.expect_seed else {
            return Ok(());
        };
        let dir = state::require_machine_dir(&self.config.state_dir, id)?;
        let share = dir.join(SHARE_DIR);
        let from = share::seeded_from(&share);
        if from == expected.sha256 {
            return Ok(());
        }
        let wanted = format!(
            "this machine's home is to be restored from seed {} of {} bytes",
            expected.sha256, expected.bytes
        );
        if share::seeded(&share) {
            let held = if from.is_empty() {
                "a home that came from no seed".to_string()
            } else {
                format!("a home restored from seed {from}")
            };
            return Err(seed_missing(format!(
                "{wanted}, but its disk already holds {held}; it is not started"
            )));
        }
        let size = fs::metadata(share.join(share::SEED_FILE)).map(|m| m.len());
        match (size, share::seed_digest(&dir)) {
            (Ok(size), Some(stored)) if stored == *expected && size == expected.bytes => Ok(()),
            (Err(_), _) => Err(seed_missing(format!(
                "{wanted}, and the runner holds no seed for it; it is not started, so it cannot boot the image's home instead"
            ))),
            (Ok(_), Some(stored)) => Err(seed_missing(format!(
                "{wanted}, but the runner holds seed {} of {} bytes; it is not started",
                stored.sha256, stored.bytes
            ))),
            (Ok(_), None) => Err(seed_missing(format!(
                "{wanted}, but the seed the runner holds has no record of a finished upload; it is not started"
            ))),
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the tree a machine's record boots is the one a spec names when it names a digest: a machine that recorded a digest, whose tree is that digest's cache entry under this runner's cache root. Nothing else is it — another digest's entry, a staged tree, and a tree shaped like an entry that a staged `rootfs` links to alike — so a reference naming a digest this runner cannot key an entry by, and one whose tree is another entry, are resolved again rather than booted from a tree that was matched by its path alone. The digest in the path is compared before the cache root is looked at, so a tree whose old root this cannot resolve still rules itself out without a lookup.
    fn names_the_pin(
        &self,
        recorded: Option<&str>,
        tree: Option<&Path>,
        image: &str,
    ) -> anyhow::Result<bool> {
        if !image.contains('@') {
            return Ok(true);
        }
        let Some(pinned) = pinned_digest(image) else {
            return Ok(false);
        };
        let (Some(tree), Some(recorded)) = (tree, recorded) else {
            return Ok(false);
        };
        if recorded != pinned || cache::entry_shaped(tree).as_deref() != Some(pinned) {
            return Ok(false);
        }
        Ok(cache::entry_of(tree, &self.config.image_dir)?.is_some())
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether a tree is the one staged for the image a spec names: its `rootfs` resolves to that tree, that tree is a directory, and the staged directory carries a readable regular launch record as proof of staging (the parsed value is discarded). The trees are compared before that record is opened, so a staged directory for another tree is never opened; a record beside the tree that does match is opened non-blocking and rejected if it is not a regular file or cannot be parsed. Compared by device and inode, since smolvm records the tree it resolved and a staged `rootfs` may reach the same directory through a symlink or another bind mount. It is the only positive evidence that a machine boots a staged tree.
    fn stages_the_tree(&self, tree: Option<&Path>, image: &str) -> anyhow::Result<bool> {
        use anyhow::Context;
        let Some(tree) = tree else {
            return Ok(false);
        };
        let staged = cache::staged_path(&self.config.image_dir, image);
        if !crate::files::same_dir(&staged.join(ROOTFS_DIR), tree) {
            return Ok(false);
        }
        let launch_path = staged.join(crate::launch::LAUNCH_FILE);
        let Some(encoded) = crate::files::read_regular(&launch_path).with_context(|| {
            format!("reading the launch record beside {}", launch_path.display())
        })?
        else {
            return Ok(false);
        };
        serde_json::from_slice::<crate::launch::ImageLaunch>(&encoded).with_context(|| {
            format!("reading the launch record beside {}", launch_path.display())
        })?;
        Ok(true)
    }

    // UNIT_BOUNDARY_DESCRIPTION: what a machine of this spec boots: the tree an install with no registry staged for the reference, or else the tree the image cache resolves it to, with the launch recorded beside it. If the node's cache service cannot be reached, a reference one of this runner's own machines already boots still boots the tree that machine holds: it is only read, and it was checked for this owner when that machine got it. Anything else the cache cannot serve is refused as the cache's fault or the image's, whichever it is, and never booted straight from the registry. The machine stops waiting for the cache once its token is cancelled; the fetch itself is the cache's, may serve other machines of the image, and runs on to its own end.
    fn resolve(
        &self,
        id: &str,
        spec: &MachineSpec,
        auths: &[String],
    ) -> anyhow::Result<(String, ImageLaunch, Option<String>)> {
        let image = &spec.image;
        if !is_image_ref(image) || image.contains("..") {
            anyhow::bail!("invalid image reference {image:?}");
        }
        if let Some((staged, launch)) = self.staged_image(image)? {
            self.metrics.lookup(true);
            return Ok((staged.to_string_lossy().into_owned(), launch, None));
        }
        self.fetch(id, image, auths)
    }

    // UNIT_BOUNDARY_DESCRIPTION: the tree the image cache resolves this reference to, with the launch recorded beside it, and the digest it answered with.
    fn fetch(
        &self,
        id: &str,
        reference: &str,
        auths: &[String],
    ) -> anyhow::Result<(String, ImageLaunch, Option<String>)> {
        let Some(images) = self.config.images.clone() else {
            return Err(unusable(format!(
                "{reference} is not staged in {}, and this runner has no image cache to fetch it from",
                self.config.image_dir.display()
            )));
        };
        let image = reference.to_string();
        let (fetching, asked) = (image.clone(), auths.to_vec());
        let lookup = bounded(
            "fetching the image",
            None,
            Some(&self.cancel_token(id)),
            Some(&self.work),
            move || Ok(images.resolve(&fetching, &asked)),
        )?;
        if let Some(fetched) = &lookup.fetched {
            self.metrics
                .fetched(Duration::from_millis(fetched.ms), fetched.ok);
            for bytes in &fetched.freed {
                self.metrics.evicted(*bytes);
            }
            if let Some(used) = fetched.used {
                self.metrics.cache_size(used);
            }
        }
        let resolved = match lookup.resolved {
            Ok(resolved) => resolved,
            Err(e) if lookup.unreachable => {
                let Some(held) = self.held_tree(&image) else {
                    return Err(e);
                };
                tracing::warn!(error = %format!("{e:#}"), digest = %held.digest, "image cache: the service cannot be reached, so this machine boots the tree another of this runner's machines holds");
                held
            }
            Err(e) => return Err(e),
        };
        self.metrics.lookup(lookup.fetched.is_none());
        let rootfs = cache::digest_path(&self.config.image_dir, &resolved.digest).join(ROOTFS_DIR);
        Ok((
            rootfs.to_string_lossy().into_owned(),
            resolved.launch,
            Some(resolved.digest),
        ))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the tree one of this runner's machines already boots for this reference — the same reference, or the digest a pinned one names — when its launch record is still beside it. A reference pinned by digest is answered by that digest alone: a machine whose stored spec names the same pin may have stopped mid-update on another digest, and a scan by name would boot that other image for a caller that pinned this one.
    fn held_tree(&self, image: &str) -> Option<Resolved> {
        let digest = match pinned_digest(image) {
            Some(pinned) => {
                let digest = pinned.to_string();
                self.held_digests().contains(&digest).then_some(digest)?
            }
            None if image.contains('@') => return None,
            None => state::machine_ids(&self.config.state_dir)
                .ok()?
                .iter()
                .filter(|id| {
                    read_spec(&self.config.state_dir, id).is_some_and(|s| s.image == image)
                })
                .find_map(|id| self.recorded_digest(id).ok().flatten())?,
        };
        let launch = read_launch(&cache::digest_path(&self.config.image_dir, &digest))
            .ok()
            .flatten()?;
        Some(Resolved { digest, launch })
    }

    // UNIT_BOUNDARY_DESCRIPTION: records a machine's part in the link where its VMM reads it at the next boot, and listens on the dial socket of a machine that may dial or stops listening on one that may not. Called at create, at every reshape and for every machine at runner start, so a machine an earlier runner made has its link from its next boot. A runner that cannot record or listen still runs the machine, which then has no link; the reason is logged, since the agent sees only a refused dial.
    fn serve_link(&self, id: &str, spec: &MachineSpec) {
        let role = Role::of_env(&spec.env);
        if let Some(dir) = self.runtime.vm_dir(id) {
            if let Err(e) = crate::link::write_role(&dir, &role) {
                tracing::warn!(machine = %id, error = %e, "recording the link role");
            }
        }
        if role.dials {
            if let Err(e) = self.links.serve(id) {
                tracing::warn!(machine = %id, error = %e, "serving the link");
            }
        } else {
            self.links.stop(id);
        }
    }

    fn start_machine(
        self: &Arc<Self>,
        id: &str,
        action: Action,
        spec: &MachineSpec,
        digest: Option<&str>,
    ) -> anyhow::Result<()> {
        let digest = digest.map(str::to_string);
        let record_dir = digest
            .as_deref()
            .map(|d| cache::digest_path(&self.config.image_dir, d));
        if let Some(entry) = locked(&self.machines).entries.get_mut(id) {
            entry.warming_since = Some(Instant::now());
            entry.guest_full = false;
            entry.kernel_read = 0;
            entry.boot = Some(Boot {
                at: Instant::now(),
                action,
                seed: spec.expect_seed.as_ref().map(|seed| seed.sha256.clone()),
                note: None,
            });
        }
        // UNIT_BOUNDARY_DESCRIPTION: a start is a look at the claim of its own, so the guest boots on the room the machine has now and not on the grant its share held while it slept, nor on the floor alone until the next STORAGE_CHECK. The action is already set on the entry, so this machine counts itself among the machines that are up.
        self.check_storage();
        let started = Instant::now();
        let runtime = self.runtime.clone();
        let target = id.to_string();
        let size = spec.memory_mib;
        let own = self.config.runtime.clone().unwrap_or_default();
        let marker = state::require_machine_dir(&self.config.state_dir, id)?.join(BOOT_WHOLE_FILE);
        let whole = fs::read_to_string(&marker).is_ok_and(|runtime| runtime == own);
        let boot = if self.config.boot_mib > 0 && !whole {
            size.min(self.config.boot_mib)
        } else {
            size
        };
        let port = state::port(&self.config.state_dir, id);
        // UNIT_BOUNDARY_DESCRIPTION: the grow's own death is the evidence a hold is made of, so the hold is taken inside the call, at the moment the grow's failure is read. A flag consumed once the call answers would be too late to be a claim: the count the death belongs to is sampled and expired by the tick while the call still runs, so a hold made afterwards has nothing left to be assigned from.
        let claiming = self.clone();
        let claimed = id.to_string();
        let result = self.runtime_call(id, "the runtime's start", RUNTIME_CALL_LIMIT, move || {
            boot_and_grow(
                &*runtime,
                &target,
                boot,
                size,
                digest.as_deref().zip(record_dir.as_deref()),
                || healthy(port),
                || claiming.claim_own_kill(&claimed),
            )
        });
        self.metrics
            .start(action, started.elapsed(), result.is_ok());
        if let Ok(true) = &result {
            if let Err(e) = crate::files::write(&marker, own.as_bytes(), state::PORT_MODE) {
                tracing::warn!(machine = %id, error = %format!("{e:#}"), "could not record that the machine cannot grow");
            }
        }
        if let (Ok(_), Some(own)) = (&result, &self.config.runtime) {
            state::write_runtime(&self.config.state_dir, id, own)?;
        }
        result.map(|_| ())
    }

    // UNIT_BOUNDARY_DESCRIPTION: a stop ends whatever boot the machine was waited on for. Without this a machine stopped before its guest ever answered would keep its stuck-boot note for as long as it stayed stopped.
    fn stop_machine(&self, id: &str) -> anyhow::Result<()> {
        if let Some(entry) = locked(&self.machines).entries.get_mut(id) {
            if entry.boot.take().is_some_and(|boot| boot.note.is_some()) {
                self.bump(entry);
            }
        }
        let runtime = self.runtime.clone();
        let target = id.to_string();
        self.runtime_call(id, "the runtime's stop", RUNTIME_CALL_LIMIT, move || {
            runtime.stop(&target)
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: the machine's token, made on first use as a child of the runner's lifetime, so closing the runner cancels it as a delete does.
    fn cancel_token(&self, id: &str) -> CancellationToken {
        let mut machines = locked(&self.machines);
        match machines.entries.get_mut(id) {
            Some(entry) => entry
                .cancel
                .get_or_insert_with(|| self.lifetime.child_token())
                .clone(),
            None => self.lifetime.child_token(),
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the machine's console, redacted with every env value this runner has been given for it and the ones its applied spec holds, the way a failed smolvm call's output is. A tail this runner cannot redact, because it holds no spec for the machine at all, is not shown.
    fn console_tail(&self, id: &str) -> String {
        self.redacted(id, &self.runtime.console_tail(id))
    }

    fn redacted(&self, id: &str, console: &str) -> String {
        let remembered = locked(&self.machines)
            .entries
            .get(id)
            .map(|e| e.secrets.clone())
            .filter(|secrets| !secrets.is_empty());
        let applied = read_spec(&self.config.state_dir, id);
        if remembered.is_none() && applied.is_none() {
            return String::new();
        }
        let mut secrets = remembered.unwrap_or_default();
        secrets.extend(applied.into_iter().flat_map(|spec| spec.env.into_values()));
        redact(console, secrets.iter().map(String::as_str))
    }

    // UNIT_BOUNDARY_DESCRIPTION: a guest that boots and never answers has no failure to report — its start call returned — so without this the Agent reads not ready for as long as it stays stuck, and why is only on the console. The prober writes the note once the boot is SLOW_BOOT_AFTER old and refreshes it no more often than that. A recorded failure carries its own tail and wins. An answer ends the boot: from then on a probe the guest misses is a health blip, not a boot still waited on, so the note does not come back for it.
    fn note_slow_boot(&self, id: &str) {
        let at = {
            let machines = locked(&self.machines);
            let Some(entry) = machines.entries.get(id) else {
                return;
            };
            let Some(boot) = &entry.boot else {
                return;
            };
            let state = entry
                .action
                .map(Action::state)
                .or(entry.seen.as_ref().map(|seen| seen.state));
            let waiting = entry.failure.is_none()
                && state.is_some_and(reads_ready)
                && !entry.seen.as_ref().is_some_and(|seen| seen.ready);
            let due = boot.at.elapsed() >= SLOW_BOOT_AFTER
                && boot
                    .note
                    .as_ref()
                    .is_none_or(|(_, noted, _)| noted.elapsed() >= SLOW_BOOT_AFTER);
            if !waiting || !due {
                return;
            }
            boot.at
        };
        let tail = self.console_tail(id);
        let (message, reason) = match self.boot_trouble(&tail) {
            Some((why, explained)) => (with_console(&explained, &tail), Some(why)),
            None => (with_console(SLOW_BOOT, &tail), None),
        };
        let mut machines = locked(&self.machines);
        let Some(entry) = machines.entries.get_mut(id) else {
            return;
        };
        let Some(boot) = entry.boot.as_mut().filter(|boot| boot.at == at) else {
            return;
        };
        let changed = boot
            .note
            .as_ref()
            .is_none_or(|(old, _, was)| *old != message || *was != reason);
        boot.note = Some((message, Instant::now(), reason));
        if changed {
            self.bump(entry);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the scrape, with the gauges read as the runner stands now.
    pub fn metrics_text(&self) -> String {
        let committed = self
            .capacity()
            .committed(
                None,
                &self.committing(),
                &|other| self.known_running(other),
                &|other| self.resident(other),
                &|other| self.warming(other),
            )
            .ok();
        let cgroup = self.config.cgroup_dir.as_deref();
        // UNIT_BOUNDARY_DESCRIPTION: the sampler's last reading, absent until its first sample and wherever there is no cgroup to sample.
        let sampled = cgroup.and_then(|_| {
            let machines = locked(&self.machines);
            (machines.pressure.working_set_mib > 0).then(|| {
                (
                    machines.pressure.working_set_mib,
                    machines.pressure.pressured,
                )
            })
        });
        let oom_group = locked(&self.machines).pressure.oom_group;
        self.metrics.render(&Gauges {
            budget_bytes: self.config.image_budget,
            limit_mib: self.memory_limit_mib(),
            reserve_mib: self.config.reserve_mib,
            committed_mib: committed,
            storage: (self.config.measure_storage)(),
            cpu: cgroup.and_then(|c| crate::cgroup::stat(c).ok()),
            cpu_limit_milli: cgroup.and_then(|c| crate::cgroup::limit_milli(c).ok().flatten()),
            working_set_mib: sampled.map(|p| p.0),
            pressured: sampled.map(|p| p.1),
            oom_group,
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: the usage read: the claim's use, the memory admission counts against the limit, and each machine's state, measured memory and disk, built from what the runner has recorded like a status is.
    pub fn usage(&self) -> anyhow::Result<RunnerUsage> {
        let committed = self.capacity().committed(
            None,
            &self.committing(),
            &|other| self.known_running(other),
            &|other| self.resident(other),
            &|other| self.warming(other),
        )?;
        let storage = (self.config.measure_storage)().unwrap_or(StorageUse { used: 0, usable: 0 });
        let ids = self.list()?;
        let seed_bytes = ids
            .iter()
            .filter_map(|id| machine_dir(&self.config.state_dir, id))
            .map(|dir| share::seed_bytes(&dir.join(SHARE_DIR)))
            .sum();
        let machines = ids
            .into_iter()
            .map(|id| {
                let status = self.status(&id);
                // UNIT_BOUNDARY_DESCRIPTION: only a machine that runs carries a full home, since it means the agent's writes are failing now, and the app shows it beside that machine's own files.
                let (cpu_milli, home_full) = {
                    let machines = locked(&self.machines);
                    let entry = machines.entries.get(&id);
                    let cpu_milli = entry
                        .filter(|e| e.resident_mib.is_some() && status.state == STATE_RUNNING)
                        .map_or(0, |e| e.cpu_milli);
                    (
                        cpu_milli,
                        status.state == STATE_RUNNING && entry.is_some_and(|e| e.guest_full),
                    )
                };
                MachineUsage {
                    disk_used_bytes: self.runtime.disk_used_bytes(&id).unwrap_or(0),
                    cpu_milli,
                    id,
                    cpus: status.cpus,
                    memory_mib: status.memory_mib,
                    warming: status.warming,
                    state: status.state,
                    used_mib: status.used_mib,
                    disk_gib: status.disk_gib,
                    home_full,
                }
            })
            .collect();
        let cpu = self.config.cgroup_dir.as_deref().and_then(|cgroup| {
            let limit_milli = crate::cgroup::limit_milli(cgroup).ok().flatten();
            let stall = crate::cgroup::pressure_percent(cgroup);
            if limit_milli.is_none() && stall.is_none() {
                return None;
            }
            let (used_milli, throttled_percent) =
                locked(&self.machines).cpu.figures().unwrap_or((0, 0));
            Some(CpuUsage {
                limit_milli: limit_milli.unwrap_or(0),
                used_milli,
                throttled_percent,
                pressure_percent: stall.map(|stall| stall.max(throttled_percent)),
            })
        });
        Ok(RunnerUsage {
            storage: StorageUsage {
                used_bytes: storage.used,
                usable_bytes: storage.usable,
                seed_bytes,
            },
            memory: MemoryUsage {
                limit_mib: self.memory_limit_mib(),
                committed_mib: committed,
            },
            cpu,
            machines,
            machine_figures: true,
        })
    }

    fn storage_critical(&self) -> Option<StorageUse> {
        (self.config.measure_storage)().filter(StorageUse::critical)
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether bringing a machine to its spec writes much to the claim: a new machine's disk, or a first boot that restores a seed into its home before the guest is held to any room. A start or restart of an existing home writes only its logs and what its guest does, so a critical claim still lets it through. An image is fetched onto the node's disk, not the claim.
    fn writes_much(&self, id: &str, action: Option<Action>) -> bool {
        read_spec(&self.config.state_dir, id).is_none()
            || action == Some(Action::Create)
            || machine_dir(&self.config.state_dir, id)
                .map(|dir| dir.join(SHARE_DIR))
                .is_some_and(|share| {
                    !share::seeded(&share) && share.join(share::SEED_FILE).exists()
                })
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether a machine other than `id` may be writing to the claim, which on a full claim refuses the boot of `id`: one machine booting writes little, so an owner whose agents all sleep can still open one to clean it up, while a second could drain the reserve. Asked under the admission lock, which put and a worker's next action both hold until they record the boot they admit, so two boots cannot both find none up. A machine counts while any action or runtime call of its is in flight, a stop included, since its guest writes until the VMM is gone, and while its last state read is anything but stopped or absent. A machine with no state read of its own, as one left running by the runner before this one, is asked of the runtime. A listing of the machines that fails is no evidence that none is up.
    fn another_up(&self, id: &str) -> bool {
        let Ok(mut ids) = state::machine_ids(&self.config.state_dir) else {
            return true;
        };
        ids.extend(locked(&self.machines).entries.keys().cloned());
        ids.into_iter().filter(|other| other != id).any(|other| {
            let seen = locked(&self.machines).entries.get(&other).map(|e| {
                (
                    e.action.is_some() || Arc::strong_count(&e.calls) > 1,
                    e.seen.as_ref().map(|seen| seen.state),
                )
            });
            match seen {
                Some((true, _)) => true,
                Some((false, Some(State::Stopped | State::Absent))) => false,
                Some((false, Some(State::Unknown) | None)) | None => self.known_running(&other),
                Some((false, Some(_))) => true,
            }
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: on a critical claim a machine boots at the disk size it has, since a grow has ext4 fill in new block groups at boot; the larger size waits for a start that finds room, as any size change waits for the next start.
    fn hold_growth(&self, id: &str, spec: &mut MachineSpec) {
        if let Some(applied) = read_spec(&self.config.state_dir, id) {
            spec.storage_gib = spec.storage_gib.min(applied.storage_gib);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: why a guest that failed to come up failed, when its storage explains it: the owner's claim is critically full or the guest's own disk is full, as its console says. A guest whose writes fail fails its boot with nothing typed in the error, so the storage is what explains it; the claim comes first because a full claim also fails every guest's writes.
    fn boot_trouble(&self, tail: &str) -> Option<(&'static str, String)> {
        if let Some(full) = self.storage_critical() {
            return Some((REASON_STORAGE_FULL, full.refusal()));
        }
        home_full(tail).then(|| {
            (
                REASON_HOME_FULL,
                "This agent's storage is full, so it stops as it starts. Free space by deleting files from another running agent or deleting an agent you no longer need, or request more storage.".to_string(),
            )
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: one look at the claim, every STORAGE_CHECK and at every start. Every machine's share gets a grant of the bytes its guest may still add to the claim (StorageUse::guest_room), which platform-init holds the guest to, one at a time: the whole room above the claim's reserve to every machine that is neither stopped nor absent, not a part of it, so an agent that needs the room gets it beside idle siblings, and guests writing at once overcommit into the reserve until the next look. A stopping machine counts, since its guest can still write until the VMM is gone, and so does one whose recorded state is unknown, or not yet read, since a running guest granted nothing is held to the floor. A machine that is stopped or absent is granted nothing, because a grant outlives the look that wrote it: a stopped machine that is started before the next look would boot on a room its share held while it was stopped, which the claim may no longer have. A grant of nothing is the floor platform-init keeps for a guest held at nothing, room for SSH keys, a shell and the agent's own state, so a wake that finds no look of its own writes no further, and a start publishes the room again before its guest boots. A machine that is stopped and already holds a grant of nothing is left as it is, since its start takes a fresh look before its guest boots; a machine that is up is written at every look, a grant of nothing included, since platform-init counts its guest's writes from the grant it was given. A claim that cannot be measured grants nothing, so no guest is held to the claim at all: the runner says so in the log, once per change, and its storage gauges read as no level rather than as an empty claim. While it is short, every machine's share carries a request that its guest give back scratch: an id and the bytes asked of each running machine, its even part of what brings the claim SHED_STEP_PERCENT back under SHORT_PERCENT. A guest serves each request once, so a new one goes out only when the claim has filled SHED_STEP_PERCENT further since the last: the claim is mostly the agents' homes, which no guest gives back, and repeating the request would only have every guest delete its scratch again and again. What the guests keep beyond that is not the runner's to free.
    fn check_storage(&self) {
        // UNIT_BOUNDARY_DESCRIPTION: a look scans the machines and then writes every share, and the periodic look and a start's look run at once on different threads, so the whole of one holds this: a look that scanned before another must not write after it, which would leave a machine's guest with the room of a look that is no longer true, and the shares of a group summing past the room.
        let _looking = locked(&self.storage_look);
        let shares: Vec<(String, PathBuf)> = state::machine_ids(&self.config.state_dir)
            .unwrap_or_default()
            .into_iter()
            .filter_map(|id| {
                let share = machine_dir(&self.config.state_dir, &id)?.join(SHARE_DIR);
                share.is_dir().then_some((id, share))
            })
            .collect();
        let (up, stopping) = {
            let machines = locked(&self.machines);
            let (mut up, mut stopping) = (BTreeSet::new(), BTreeSet::new());
            for (id, entry) in &machines.entries {
                let state = entry
                    .action
                    .map(Action::state)
                    .or(entry.seen.as_ref().map(|s| s.state));
                if !matches!(state, Some(State::Stopped | State::Absent)) {
                    up.insert(id.clone());
                }
                if matches!(entry.action, Some(Action::Stop)) {
                    stopping.insert(id.clone());
                }
            }
            (up, stopping)
        };
        // UNIT_BOUNDARY_DESCRIPTION: the shed request is split among the machines that hold scratch to give back, so one a look has not seen run yet, or one on its way up, takes no part of it. Neither does a machine on its way down, for the whole of its stop: it frees all of its scratch by stopping, and asking it would only ask less of the machines that stay. A machine whose record cannot be read counts as running here on the same evidence admission asks for, so a restart on an undecodable record does not leave the shortage to the others.
        let running = up
            .iter()
            .filter(|id| !stopping.contains(*id) && self.known_running(id))
            .count();
        let storage = (self.config.measure_storage)();
        let look = self.versions.fetch_add(1, Ordering::Relaxed);
        for (id, share) in &shares {
            let stopped = !up.contains(id.as_str());
            let room = storage.map(|storage| if stopped { 0 } else { storage.guest_room() });
            // UNIT_BOUNDARY_DESCRIPTION: a stopped machine already holding a grant of nothing is not written again: its guest reads none, and its start takes a look of its own before that guest boots, so the write would only fsync the file and the share's directory on the owner's claim at every look of an idle runner. A machine that is up keeps a new grant at every look, a grant of nothing included, since platform-init counts its writes from the grant it was given.
            if stopped && room == Some(0) && share::granted_room(share) == Some(0) {
                continue;
            }
            let grant = room.map(|bytes| format!("{look} {bytes}\n"));
            if let Err(e) = share::grant_storage_room(share, grant.as_deref()) {
                tracing::warn!(machine = %id, error = %e, "vm runner: cannot grant the machine's guest its room on the claim");
            }
        }
        let was_unmeasured = self
            .storage_unmeasured
            .swap(storage.is_none(), Ordering::Relaxed);
        if storage.is_none() != was_unmeasured {
            tracing::warn!(
                unmeasured = storage.is_none(),
                "vm runner: the owner's storage claim changed between measurable and not; an unmeasurable claim grants no guest anything, so no guest's writes are held to it"
            );
        }
        let Some(storage) = storage else {
            return;
        };
        let was = self.storage_short.load(Ordering::Relaxed);
        let short = storage.short(was);
        self.storage_short.store(short, Ordering::Relaxed);
        let request = {
            let mut current = locked(&self.shed_request);
            let percent = storage.percent();
            if !short {
                *current = None;
            } else if current
                .as_ref()
                .is_none_or(|(at, _)| percent >= at + crate::storage::SHED_STEP_PERCENT)
            {
                let id = self.versions.fetch_add(1, Ordering::Relaxed);
                *current = Some((percent, format!("{id} {}\n", storage.to_shed(running))));
            }
            current.as_ref().map(|(_, text)| text.clone())
        };
        for (id, share) in shares {
            if let Err(e) = share::mark_storage_short(&share, request.as_deref()) {
                tracing::warn!(machine = %id, error = %e, "vm runner: cannot mark the machine's share with the claim's room");
            }
        }
        if short != was {
            tracing::warn!(
                percent = storage.percent(),
                used = storage.used,
                usable = storage.usable,
                short,
                "vm runner: the owner's storage claim changed between short of room and not"
            );
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the tree an install with no registry stages for this reference, beside the node cache's entries and under a name none of them can take, with a `rootfs` directory and a regular launch record beside it, which boots in place and before the cache is asked. A `docker save` archive staged under the same name is refused rather than passed over: smolvm flattens an archive inside the guest, which no guest does since platform-init became its init, and `image:stage-vm` stages a tree and removes the archive.
    fn staged_image(&self, image: &str) -> anyhow::Result<Option<(PathBuf, ImageLaunch)>> {
        use anyhow::Context;
        let tree = cache::staged_path(&self.config.image_dir, image);
        let rootfs = tree.join(ROOTFS_DIR);
        let rootfs_is_dir = match fs::metadata(&rootfs) {
            Ok(found) => found.is_dir(),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => false,
            Err(e) => {
                return Err(anyhow::Error::new(e).context(format!(
                    "checking the staged image tree {}",
                    rootfs.display()
                )));
            }
        };
        if rootfs_is_dir {
            let launch_path = tree.join(crate::launch::LAUNCH_FILE);
            if let Some(encoded) = crate::files::read_regular(&launch_path)
                .with_context(|| {
                    format!("reading the launch record beside {}", launch_path.display())
                })
                .map_err(|e| unusable(format!("{e:#}")))?
            {
                let launch = serde_json::from_slice::<ImageLaunch>(&encoded)
                    .with_context(|| {
                        format!("reading the launch record beside {}", launch_path.display())
                    })
                    .map_err(|e| unusable(format!("{e:#}")))?;
                return Ok(Some((rootfs, launch)));
            }
        }
        let archive = cache::archive_path(&self.config.image_dir, image);
        if archive.exists() {
            return Err(unusable(format!(
                "{} is a staged image archive, which the runner does not boot; restage the image with {}",
                archive.display(),
                restage_hint(&self.config.image_dir, cfg!(target_os = "macos")),
            )));
        }
        Ok(None)
    }

    // UNIT_BOUNDARY_DESCRIPTION: records the digest a machine is about to boot, before it boots, and holds it. The record is what this runner holds after a restart, when it knows its machines only from its state directory. With no digest the record is removed, because that machine boots a staged tree and holds no cache entry.
    fn record_digest(&self, id: &str, digest: Option<&str>) -> anyhow::Result<()> {
        let path = state::require_machine_dir(&self.config.state_dir, id)?.join(IMAGE_DIGEST_FILE);
        match digest {
            None => match fs::remove_file(&path) {
                Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
                _ => Ok(()),
            },
            Some(digest) => {
                crate::files::write(&path, digest.as_bytes(), 0o644)
                    .map_err(|e| anyhow::anyhow!("recording the image a machine boots: {e}"))?;
                self.hold_images();
                Ok(())
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the digest a machine recorded, or nothing when it recorded none. A record that cannot be read, or that holds no digest, is an error rather than nothing: the runner cannot tell what the machine boots then, and a machine that boots a cache entry would be refused for no reason. A record that is not there is no such evidence either way — it is not proof of a staged tree — so absence is answered as none and the tree itself decides.
    fn recorded_digest(&self, id: &str) -> anyhow::Result<Option<String>> {
        use anyhow::Context;
        let Some(dir) = machine_dir(&self.config.state_dir, id) else {
            return Ok(None);
        };
        let path = dir.join(IMAGE_DIGEST_FILE);
        let Some(encoded) = crate::files::read_regular(&path)
            .with_context(|| format!("reading the machine's image digest {}", path.display()))?
        else {
            return Ok(None);
        };
        let digest = std::str::from_utf8(&encoded)
            .with_context(|| format!("reading the machine's image digest {}", path.display()))?;
        let digest = digest.trim();
        anyhow::ensure!(
            cache::is_digest(digest),
            "{} does not hold an image digest; it holds \"sha256:\" and 64 lower-case hex digits",
            path.display()
        );
        Ok(Some(digest.to_string()))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the digests this runner's machines boot, read from their records on disk rather than tracked alongside them, because the records outlive the process that wrote them.
    fn held_digests(&self) -> BTreeSet<String> {
        state::machine_ids(&self.config.state_dir)
            .unwrap_or_default()
            .iter()
            .filter_map(|id| self.recorded_digest(id).ok().flatten())
            .collect()
    }

    // UNIT_BOUNDARY_DESCRIPTION: holds the digest of every machine that runs or is asked to, so the cache's eviction spares their trees. A stopped machine holds nothing: a hibernated agent would otherwise keep each image a deploy retires on the cache, and its start fetches the tree again when it is gone. A machine counts while the controller last asked for it running, so a wake holds it before the start checks it is there, or while it runs as last recorded or as the runtime says, so a stop in flight still holds the tree its guest reads, and so does every machine a runner adopts after a hand-off or a restart from its first hold, before the controller has sent it anything. It runs at start, after a machine records a new digest, before a start, and every HOLD_REFRESH. A hold that fails is reported and not returned: the machines keep running, and the next refresh tries again inside the lease.
    pub fn hold_images(&self) {
        let Some(images) = &self.config.images else {
            return;
        };
        let held: BTreeSet<String> = state::machine_ids(&self.config.state_dir)
            .unwrap_or_default()
            .iter()
            .filter(|id| {
                let asked = locked(&self.machines)
                    .entries
                    .get(*id)
                    .and_then(|e| e.desired.as_ref())
                    .is_some_and(|d| d.running);
                asked || self.known_running(id)
            })
            .filter_map(|id| self.recorded_digest(id).ok().flatten())
            .collect();
        if held.is_empty() {
            return;
        }
        if let Err(e) = images.hold(&held) {
            tracing::warn!(error = %format!("{e:#}"), "image cache: cannot hold the images this runner's machines boot");
        }
    }

    fn memory_limit_mib(&self) -> i32 {
        self.config
            .cgroup_dir
            .as_deref()
            .and_then(crate::cgroup::limit_mib)
            .and_then(|mib| i32::try_from(mib).ok())
            .unwrap_or(self.config.memory_mib)
    }

    fn capacity(&self) -> Capacity<'_> {
        Capacity {
            state_dir: &self.config.state_dir,
            limit_mib: self.memory_limit_mib(),
            reserve_mib: self.config.reserve_mib,
            headroom_mib: self.config.headroom_mib,
            boot_mib: self.config.boot_mib,
        }
    }

    fn warming(&self, id: &str) -> bool {
        locked(&self.machines)
            .entries
            .get(id)
            .is_some_and(MachineEntry::warming)
    }

    // UNIT_BOUNDARY_DESCRIPTION: what the prober last measured the machine holding, with whether that figure is from before a read that has failed since, which admission counts at least at the warm-up floor.
    fn resident(&self, id: &str) -> Option<(i32, bool)> {
        locked(&self.machines)
            .entries
            .get(id)
            .and_then(|e| e.resident_mib.map(|mib| (mib, e.resident_stale)))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the memory each machine a worker is converging holds or is about to. A machine being created has no spec on disk yet, so without this two creates racing each other would both fit into the room for one. What counts is the action in flight as well as the spec stored behind it: a machine still booting holds its memory even when the spec behind the boot is a stop, and a restart may be moving between the applied size and the desired one, so it is counted at the larger of the two.
    fn committing(&self) -> BTreeMap<String, i32> {
        let converging: Vec<(String, Option<i32>, Option<i32>)> = locked(&self.machines)
            .entries
            .iter()
            .filter(|(_, entry)| entry.converging)
            .map(|(id, entry)| {
                let booting = entry
                    .action
                    .filter(|action| *action != Action::Stop)
                    .map(|_| entry.acting_mib);
                let desired = entry
                    .desired
                    .as_ref()
                    .filter(|d| d.running)
                    .map(|d| d.memory_mib);
                (id.clone(), booting, desired)
            })
            .collect();
        converging
            .into_iter()
            .filter(|(_, booting, desired)| booting.is_some() || desired.is_some())
            .map(|(id, booting, desired)| {
                let applied = booting
                    .and_then(|_| read_spec(&self.config.state_dir, &id))
                    .map(|s| s.memory_mib);
                let mib = [booting, desired, applied].into_iter().flatten().max();
                (id, mib.unwrap_or(0))
            })
            .collect()
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the machine fits the runner's memory, counting the machines running and the ones being brought up. Running is what the prober last recorded, so admitting one machine costs no probe per machine. The controller also caps admission at the memory the node granted the pod, which is below the limit the runner is held to while an in-place resize waits for room. A machine the cap refuses but the limit would take is refused as waiting for the node, not as the owner's memory being full: the room it lacks is the one the controller is already asking the node for, so no machine is hibernated for it and the controller retries it at once rather than at the parked tick. A machine both bounds refuse reports the limit's shortfall, since the node cannot grant room the runner never had. A restart of a machine the runner counts as running is admitted against the limit alone: its boot replaces memory it already holds, and the request the cap comes from is sized from the use it holds while idle, which is below that boot.
    fn room_for(
        &self,
        id: &str,
        spec: &MachineSpec,
        fresh: bool,
    ) -> Result<(), (&'static str, anyhow::Error)> {
        let mut capacity = self.capacity();
        let limit = capacity.limit_mib;
        // UNIT_BOUNDARY_DESCRIPTION: a restart of a machine already running replaces its own footprint, and boots at the warm-up floor, which is above the idle use the controller's request was sized from: capping it at that request refuses a roll, an image or env change, a CA rotation and a guest gone quiet for good, since the machine's use cannot shrink further to make the request grow. The same holds for a boot already running: both were admitted when they started, and a second verdict on the same operation can only end it, which the controller reads as a start that will not fit and answers by stopping the machine behind it. The exemption therefore lasts as long as the operation does, so an ensure that lands mid-boot, or between the stop and the boot of a restart, is not refused.
        // UNIT_BOUNDARY_DESCRIPTION: an action the convergence loop plans after one ended is a new operation whatever the entry still says about the action that returned: it is admitted on the spec it will run with, so a boot that failed cannot leave its admission to the retry that follows it. Only the ended operation's admission is dropped for it: a machine the runtime reports running is exempt whatever is planned next, since replacing its VMM replaces memory it already holds — whether that plan comes from this loop or from the next PUT.
        let admitted = self.known_running(id) || (!fresh && self.boot_admitted(id));
        let capped = !admitted && spec.admit_mib > 0 && (limit == 0 || spec.admit_mib < limit);
        let committing = self.committing();
        let running = |other: &str| self.known_running(other);
        let resident = |other: &str| self.resident(other);
        let warming = |other: &str| self.warming(other);
        let admits = |capacity: &Capacity| {
            capacity.room_for(
                id,
                spec.memory_mib,
                &committing,
                &running,
                &resident,
                &warming,
            )
        };
        if capped {
            capacity.limit_mib = spec.admit_mib;
        }
        let Err(refused) = admits(&capacity) else {
            return Ok(());
        };
        if capped {
            capacity.limit_mib = limit;
            return match admits(&capacity) {
                Ok(()) => Err((
                    REASON_AWAITING_ALLOCATION,
                    anyhow::anyhow!(
                        "this machine's {} MiB does not fit the {} MiB the node has allocated this runner so far, less the {} MiB the runner keeps for itself: it starts once the node grants the rest, which the controller is asking it for",
                        spec.memory_mib,
                        spec.admit_mib,
                        self.config.reserve_mib
                    ),
                )),
                Err(over_limit) => Err((REASON_OUT_OF_CAPACITY, over_limit)),
            };
        }
        Err((REASON_OUT_OF_CAPACITY, refused))
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the machine has been quiet past its limit. A guest that answered is remembered in this process's memory and also in the share's seeded record, which outlives the process. After a hand-off, a runner restart or a crash the memory is empty, so the record is what lets the new runner restart a guest that answered before and went quiet before or during the change.
    fn dead_for_long(&self, id: &str) -> bool {
        let foreign = self.foreign(id);
        let share = machine_dir(&self.config.state_dir, id).map(|dir| dir.join(SHARE_DIR));
        let seeded = share.as_deref().is_some_and(share::seeded);
        locked(&self.machines).entries.get(id).is_some_and(|e| {
            let limit = if copies_disk(e) {
                crate::plan::COPYING_RESTART
            } else {
                quiet_limit(foreign, e.boot.is_none(), e.gave_up.map(|at| at.elapsed()))
            };
            let health = Health {
                ever_ready: e.health.ever_ready || seeded,
                ..e.health
            };
            health.quiet_beyond(SystemTime::now(), limit)
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the machine's running VMM was booted by another VM runtime than this runner's — an older release's, which handed the machine over. A machine with no record of its runtime was started before runtimes were recorded, and counts as foreign. Such a machine is managed as if the two runtimes were compatible; a runtime error on it, or a guest gone quiet past plan::FOREIGN_UNHEALTHY_RESTART, reboots it onto this runner's runtime instead of waiting.
    fn foreign(&self, id: &str) -> bool {
        self.config
            .runtime
            .as_ref()
            .is_some_and(|own| state::runtime(&self.config.state_dir, id).as_ref() != Some(own))
    }

    // UNIT_BOUNDARY_DESCRIPTION: what the runtime and the guest say about the machine now. The guest is asked only in a state its answer may be believed in.
    fn look(&self, id: &str) -> Seen {
        match self.runtime.state(id) {
            Ok(state) => Seen {
                state,
                ready: reads_ready(state) && healthy(state::port(&self.config.state_dir, id)),
                error: None,
            },
            Err(e) => Seen {
                state: State::Unknown,
                ready: false,
                error: Some(format!("{e:#}")),
            },
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether what was last recorded about the machine is as current as the prober keeps it: no older than its probe cadence, or about a stopped or absent machine, which only an action changes. A PUT then plans from that record rather than looking again: a look at a running machine pings its guest agent and asks the guest's health endpoint, which costs a wake's PUT about 100 ms right after the start that already looked, and a quiet guest three seconds. A record that holds a runtime error, or one about a machine being deleted, is looked at again.
    fn seen_lately(&self, id: &str) -> bool {
        locked(&self.machines).entries.get(id).is_some_and(|e| {
            !e.deleting
                && e.seen.as_ref().is_some_and(|seen| seen.error.is_none())
                && probe_every(e)
                    .is_none_or(|every| e.probed.is_some_and(|at| at.elapsed() < every))
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: looks at the machine now and records it. A machine's own worker records what it saw unconditionally; anyone else passes `guarded`, and what they saw is dropped if something newer was recorded while they looked.
    fn observe(&self, id: &str, guarded: bool) -> Seen {
        let guard = guarded.then(|| {
            locked(&self.machines)
                .entries
                .get(id)
                .map_or(0, |e| e.looked)
        });
        let seen = self.look(id);
        self.record(id, seen.clone(), guard);
        seen
    }

    // UNIT_BOUNDARY_DESCRIPTION: stores what was seen, and moves the status version only when the status it reports changes. A machine the runner has no entry for is remembered only once it exists, so asking about names that are not machines here leaves nothing behind, and a probe answering after its machine was deleted puts no entry back. The first answer from the guest ends the boot the runner was waiting on and is timed under the action that started it, before the status moves, so a reader that sees the machine ready also sees how long it took.
    fn record(&self, id: &str, seen: Seen, guard: Option<u64>) {
        // UNIT_BOUNDARY_DESCRIPTION: written before the lock is taken, so a stalled disk holds up only this machine, and before the answer marks it ready, so a status that reads ready reads the record.
        if seen.ready {
            let ending = locked(&self.machines)
                .entries
                .get(id)
                .filter(|e| guard.is_none_or(|looked| looked == e.looked))
                .and_then(|e| e.boot.as_ref().map(|boot| boot.seed.clone()));
            if let Some(seed) = ending {
                self.record_seeded(id, seed.as_deref());
            }
        }
        let mut machines = locked(&self.machines);
        let known = machines.entries.get(id).map(|e| e.looked);
        if guard.is_some_and(|looked| looked != known.unwrap_or(0)) {
            return;
        }
        if seen.state == State::Absent && known.is_none() {
            return;
        }
        let entry = machines.entries.entry(id.to_string()).or_default();
        let answered = if seen.ready { entry.boot.take() } else { None };
        if let Some(boot) = &answered {
            self.metrics.became_ready(boot.action, boot.at.elapsed());
        }
        // UNIT_BOUNDARY_DESCRIPTION: a guest that answered again is a machine the kill no longer explains, so the reason goes with the boot that answered it.
        if seen.ready {
            entry.killed = None;
        }
        let mut seen = seen;
        let now = SystemTime::now();
        let settled = entry.action.is_none() && seen.state == State::Running;
        // UNIT_BOUNDARY_DESCRIPTION: an answer counts whatever the machine is doing — a guest that answered while its start call still ran has answered, and would otherwise flap on the first miss after the call returned. A miss counts only for a settled machine: during an action, and in every other state, silence is expected.
        if seen.ready || settled {
            entry.health.observed_running(seen.ready, now);
        }
        seen.ready |= settled && entry.boot.is_none() && entry.health.within_grace(now);
        let mut changed = entry.seen.as_ref() != Some(&seen);
        changed |= answered.as_ref().is_some_and(|boot| boot.note.is_some());
        // UNIT_BOUNDARY_DESCRIPTION: a machine the runtime says is stopped or gone holds no memory, and stopped machines are not probed again, so the figure goes with the VMM here: left behind, it outlives a stop and counts again if the launch record later stops decoding, as evidence that a VMM still holds the machine.
        if matches!(seen.state, State::Stopped | State::Absent) {
            entry.resident_mib = None;
            entry.resident_stale = false;
        }
        entry.seen = Some(seen);
        entry.looked += 1;
        entry.probed = Some(Instant::now());
        if changed {
            self.bump(entry);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: a guest that answers has booted past platform-init, which starts the image only once the agent's home is on the disk. So the first answer of a boot is when the runner records, in the machine's share, that its disk holds a home; from then on platform-init refuses a boot that finds it gone. When the boot expected a seed, the record names it: platform-init starts the image only once the home came from exactly that seed, so the answer proves which seed the home holds, and that is what the status reports as the seed the home came from. Both are learned from the answer rather than read off the disk, because the host does not parse a filesystem a guest has had root on. A record that cannot be written is logged, and the next boot's answer tries again.
    fn record_seeded(&self, id: &str, from: Option<&str>) {
        let Some(share) =
            state::machine_dir(&self.config.state_dir, id).map(|dir| dir.join(SHARE_DIR))
        else {
            return;
        };
        if share.is_dir() && !share::seeded(&share) {
            if let Err(e) = share::record_seeded(&share, from) {
                tracing::warn!(machine = %id, error = %format!("{e:#}"), "could not record that the machine's disk holds a home");
            }
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: gives a machine's port another try, and remembers whether it still has no listener so the prober comes back at REPUBLISH_PROBE instead of at the steady cadence. Nothing else would republish it: a guest that keeps answering plans no action, and the controller sends no new spec for a machine that already matches its own. The start of an episode is said once, since a machine no Service can reach is worth a line, and not once per retry; a machine the prober has no entry for is a stopped one, whose port nothing reaches and whose next start publishes it and fails loudly if it cannot.
    fn republish(&self, id: &str) {
        let port = state::port(&self.config.state_dir, id);
        let error = (port != 0 && !self.forwarder.is_published(id))
            .then(|| self.forwarder.publish(id, port).err())
            .flatten();
        let failed = error.is_some();
        let said = {
            let mut machines = locked(&self.machines);
            match machines.entries.get_mut(id) {
                Some(entry) => {
                    let said = entry.unpublished != failed;
                    entry.unpublished = failed;
                    said
                }
                None => false,
            }
        };
        if let Some(e) = error.filter(|_| said) {
            tracing::warn!(machine = %id, error = %format!("{e:#}"), "could not publish the machine's port; retrying it");
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: one probe of one machine. While an action is in flight the runtime is not asked — the action is the state — but the guest is, because it can answer before the start call that booted it returns. A probe that finds the machine quiet past its limit restarts it at once, by ensuring the latest spec the controller sent, rather than waiting for the controller's next reconcile to do the same. A probe whose read of the resident memory fails keeps the figure the last one read, as the adoption of a handed-off machine does, and one whose read of the machine's state fails keeps both figures too, since the runtime did not say the VMM stopped: neither a failed measurement nor an unread state is a machine holding nothing, and either leaves a figure no probe could refresh, which admission counts at least at the warm-up floor. A machine known not to be running holds none, so no figure outlives its VMM.
    fn probe(self: &Arc<Self>, id: &str) {
        let Some((action, looked)) = locked(&self.machines)
            .entries
            .get(id)
            .map(|e| (e.action, e.looked))
        else {
            return;
        };
        let seen = match action {
            Some(action) => Seen {
                state: action.state(),
                ready: reads_ready(action.state())
                    && healthy(state::port(&self.config.state_dir, id)),
                error: None,
            },
            None => self.look(id),
        };
        let running = seen.state == State::Running;
        let unread = seen.state == State::Unknown;
        let resident = running.then(|| self.runtime.resident_mib(id)).flatten();
        let cpu = running
            .then(|| self.runtime.cpu_usec(id))
            .flatten()
            .map(|usec| (Instant::now(), usec));
        self.record(id, seen, Some(looked));
        if running {
            self.republish(id);
            self.note_guest_room(id);
        }
        if let Some(entry) = locked(&self.machines).entries.get_mut(id) {
            if !running && !unread {
                entry.resident_mib = None;
                entry.resident_stale = false;
            } else if resident.is_some() {
                entry.resident_mib = resident;
                entry.resident_stale = false;
            } else {
                entry.resident_stale = entry.resident_mib.is_some();
            }
            if !unread {
                entry.cpu_milli = match (entry.cpu, cpu) {
                    (Some((from, before)), Some((to, now))) if now >= before => {
                        let micros = to.duration_since(from).as_micros() as u64;
                        ((now - before) * 1000)
                            .checked_div(micros)
                            .unwrap_or(entry.cpu_milli)
                    }
                    _ => 0,
                };
                entry.cpu = cpu;
            }
        }
        self.note_slow_boot(id);
        if !self.dead_for_long(id) {
            return;
        }
        let desired = locked(&self.machines)
            .entries
            .get(id)
            .filter(|e| !e.converging && !e.deleting)
            .and_then(|e| e.desired.clone());
        if let Some(spec) = desired {
            let _ = self.put(id, spec);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether a running guest's agent has room to write, from the marks platform-init prints on the console (guest::GUEST_FULL, guest::GUEST_NEARLY_FULL, guest::GUEST_ROOM): the room its storage grant leaves it, so a guest whose agent filled its disk says so while it keeps running, which neither a boot that failed nor an entrypoint that exited can. The kernel log is read from where the last probe stopped, since the VMM logs a line for every connection it relays and a mark from a minute ago is not at its end; a boot starts the read again. The file is read outside the lock, so a boot that starts, or a cut that rewrites the log, while this probe runs would make its offset and its mark the previous log's: the write is dropped unless the machine is still the boot and the log still the cut the read began on (read_current).
    fn note_guest_room(&self, id: &str) {
        let Some(path) = self.runtime.kernel_log(id) else {
            return;
        };
        let (from, boot, cuts) =
            locked(&self.machines)
                .entries
                .get(id)
                .map_or((0, None, 0), |entry| {
                    (
                        entry.kernel_read,
                        entry.boot.as_ref().map(|b| b.at),
                        entry.kernel_cuts,
                    )
                });
        let (read, text) = kernel_since(&path, from);
        let mark = room_full(&text);
        let mut machines = locked(&self.machines);
        let Some(entry) = machines.entries.get_mut(id) else {
            return;
        };
        if !Self::read_current(entry, boot, cuts) {
            return;
        }
        entry.kernel_read = read;
        if let Some(full) = mark {
            entry.guest_full = full;
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether a probe's read of the kernel log still describes the log the machine has: a boot that started meanwhile, or a cut (forget_kernel_read) that rewrote the file, moves where its lines begin, so an offset read under one and stored under another begins in the middle of them, and the mark it carries is the one the guest had before the newest lines the cut kept.
    fn read_current(entry: &MachineEntry, boot: Option<Instant>, cuts: u64) -> bool {
        entry.boot.as_ref().map(|b| b.at) == boot && entry.kernel_cuts == cuts
    }

    // UNIT_BOUNDARY_DESCRIPTION: sends the next probe back to the start of the machine's kernel log, for a trim that rewrote it: the retained tail begins at no offset the last read counted from, so reading on from there would begin in the middle of the lines the trim kept. A log that got shorter is read whole anyway, which leaves only a cut of a log the probe had read less of than the tail it keeps. The cut is counted as well, so a probe that began before it drops what it read and writes neither the offset nor the mark: those describe the log as it was, and the next probe reads the log the cut left from its start.
    pub fn forget_kernel_read(&self, id: &str) {
        if let Some(entry) = locked(&self.machines).entries.get_mut(id) {
            entry.kernel_read = 0;
            entry.kernel_cuts = entry.kernel_cuts.wrapping_add(1);
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: starts a probe of each machine that is due and has none in flight, up to PROBES_IN_FLIGHT at once. Each runs on its own blocking thread, so a guest that hangs its health check costs its own probe the timeout and does not stretch the cadence of every other machine on its way up.
    fn probe_due(self: &Arc<Self>) {
        let due: Vec<String> = {
            let mut machines = locked(&self.machines);
            if machines.closed {
                return;
            }
            let room = PROBES_IN_FLIGHT
                .saturating_sub(machines.entries.values().filter(|e| e.probing).count());
            let due: Vec<String> = machines
                .entries
                .iter()
                .filter(|(_, entry)| {
                    !entry.probing
                        && probe_every(entry).is_some_and(|every| {
                            entry.probed.is_none_or(|at| at.elapsed() >= every)
                        })
                })
                .map(|(id, _)| id.clone())
                .take(room)
                .collect();
            for id in &due {
                if let Some(entry) = machines.entries.get_mut(id) {
                    entry.probing = true;
                }
            }
            due
        };
        for id in due {
            let server = self.clone();
            self.work.spawn_blocking(move || {
                let _probing = Probing {
                    server: &server,
                    id: &id,
                };
                server.probe(&id);
            });
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: whether the machine runs, as last recorded, or as the runtime says when nothing has been recorded yet. The guest is never asked: admission asks this of every machine under its lock, and a silent guest would hold every start for its health timeout. A machine whose state cannot be read counts as running only when something says a VMM may hold it — this runner measured it, or a VMM process holds its directory — because a record that no longer decodes would otherwise hold the whole handout on a stopped machine and refuse every start for its owner.
    // UNIT_BOUNDARY_DESCRIPTION: whether an admission this runner already made is still carrying out: the boot of a machine that was stopped, or the restart of one that was running, which the worker runs as one action across a stop. Both hold the machine's own memory rather than asking for new room, and both were admitted when they began, so neither is admitted again while it runs. An action planned after one of them ended is not covered: it is admitted where it is planned.
    fn boot_admitted(&self, id: &str) -> bool {
        locked(&self.machines).entries.get(id).is_some_and(|e| {
            e.converging
                && matches!(
                    e.action,
                    Some(Action::Create | Action::Start | Action::Restart { .. })
                )
                && e.desired.as_ref().is_some_and(|d| d.running)
        })
    }

    fn known_running(&self, id: &str) -> bool {
        let (recorded, measured) = locked(&self.machines)
            .entries
            .get(id)
            .map(|e| {
                (
                    e.seen.as_ref().map(|seen| seen.state),
                    e.resident_mib.is_some(),
                )
            })
            .unwrap_or_default();
        match recorded {
            Some(State::Running) => true,
            Some(State::Unknown) => measured || self.runtime.holds_vmm(id),
            Some(_) => false,
            None => match self.runtime.state(id) {
                Ok(state) => state == State::Running,
                Err(_) => measured || self.runtime.holds_vmm(id),
            },
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: what the controller is told about a machine, built from what the runner has recorded: no runtime call and no probe, except for a machine nothing has been recorded about yet. An action in flight is reported as the machine's state. A guest that answers its health endpoint is ready even before the start call that booted it returns — but only on the way up.
    pub fn status(&self, id: &str) -> MachineStatus {
        self.report(id).1
    }

    fn report(&self, id: &str) -> (State, MachineStatus) {
        let unseen = locked(&self.machines)
            .entries
            .get(id)
            .is_none_or(|e| e.action.is_none() && e.seen.is_none());
        let looked = unseen.then(|| self.observe(id, true));
        let port = state::port(&self.config.state_dir, id);
        let applied = read_spec(&self.config.state_dir, id);
        let machines = locked(&self.machines);
        let entry = machines.entries.get(id);
        let action = entry.and_then(|e| e.action);
        let seen = entry.and_then(|e| e.seen.clone()).or(looked);
        let failed = entry.and_then(|e| e.failure.clone());
        let state = action
            .map(Action::state)
            .or(seen.as_ref().map(|seen| seen.state))
            .unwrap_or(State::Absent);
        let mut status = MachineStatus {
            state: state.to_string(),
            reason: failed
                .as_ref()
                .map(|f| f.reason.to_string())
                .unwrap_or_default(),
            restarts: entry.map_or(0, |e| e.restarts),
            port: i32::from(port),
            ready: reads_ready(state) && seen.as_ref().is_some_and(|seen| seen.ready),
            message: failed
                .as_ref()
                .map(|f| f.message.clone())
                .unwrap_or_default(),
            version: entry.map_or(0, |e| e.version),
            ..MachineStatus::default()
        };
        if let Some(spec) = applied {
            status.cpus = spec.cpus;
            status.memory_mib = spec.memory_mib;
            status.disk_gib = spec.storage_gib;
            status.nested = spec.nested_virtualization && self.runtime.nests();
        }
        status.used_mib = entry
            .and_then(|e| e.resident_mib)
            .filter(|_| matches!(state, State::Running | State::Unknown))
            .unwrap_or(0);
        status.warming = state == State::Running && entry.is_some_and(MachineEntry::warming);
        if state == State::Unknown && status.message.is_empty() {
            status.message = seen.and_then(|seen| seen.error).unwrap_or_default();
        }
        let note = entry
            .and_then(|e| e.boot.as_ref())
            .and_then(|boot| boot.note.as_ref())
            .filter(|_| failed.is_none() && !status.ready && reads_ready(state));
        // UNIT_BOUNDARY_DESCRIPTION: a boot copying a disk is the reason the machine is not up yet, and the controller exempts that boot from its not-ready bound and holds it past its idle cap, so a kill from before it does not explain it: the copy reads over the kill until the guest answers.
        let copying = failed.is_none()
            && !status.ready
            && reads_ready(state)
            && entry.is_some_and(copies_disk);
        if copying {
            status.reason = REASON_COPYING_DISK.into();
            status.message = COPYING_DISK.into();
        }
        if let Some((note, _, reason)) = note {
            if let Some(reason) = reason {
                status.reason = reason.to_string();
            }
            status.message = if status.message.is_empty() {
                note.clone()
            } else {
                format!("{}; {note}", status.message)
            };
        }
        // UNIT_BOUNDARY_DESCRIPTION: what took the machine's VMM down is said until the guest answers again, through the boot that follows it: a machine the kernel killed for memory, or one its seccomp filter killed, is not a machine that flapped for no reason. A failure of the machine's own, such as a boot that failed, wins over it, and so does a boot that copies a disk.
        if let Some(killed) = entry.and_then(|e| e.killed.as_ref()) {
            if failed.is_none() && !copying {
                status.reason = killed.reason.to_string();
                status.message = killed.message.clone();
            }
        }
        drop(machines);
        // UNIT_BOUNDARY_DESCRIPTION: read after the lock is let go, so a stalled disk holds up only this read. A guest's first answer writes the seeded record before it marks the machine ready, so a status that read ready above reads the record from that answer.
        let dir = machine_dir(&self.config.state_dir, id);
        status.home_seeded_from = dir
            .as_ref()
            .map(|dir| share::seeded_from(&dir.join(SHARE_DIR)))
            .unwrap_or_default();
        (state, status)
    }
}

// UNIT_BOUNDARY_DESCRIPTION: whether the boot the runner waits on copies a disk before its guest first answers: its spec expects a migration's seed, which platform-init restores before it starts the image. Such a boot is held up to plan::COPYING_RESTART and reported as REASON_COPYING_DISK, so neither the runner nor the controller takes its silence for a failed start.
fn copies_disk(entry: &MachineEntry) -> bool {
    entry.boot.as_ref().is_some_and(|boot| boot.seed.is_some())
}

const COPYING_DISK: &str =
    "the guest is copying its disk before it starts the agent; a large home can take hours";

// UNIT_BOUNDARY_DESCRIPTION: the VM runtime that could not grow the machine, kept beside its spec. While it names this runner's runtime, the machine boots whole: a guest that cannot grow would otherwise pay a small boot and a failed grow on every start. A runner release with another runtime tries the grow again. It goes with the machine on delete.
pub const BOOT_WHOLE_FILE: &str = "boot-whole";

// UNIT_BOUNDARY_DESCRIPTION: boots a machine with `boot` MiB of guest RAM and then grows it to its `size`, and answers whether the grow failed. A guest's kernel writes a page descriptor for every page of its RAM before it runs anything, and under nested virtualization that costs 65 to 85 ms per GiB, so a 12 GiB machine booted whole spends most of a second on RAM it does not need yet. The grow runs as soon as the start returns, while the workload is starting, and readiness does not wait for it: the prober reports the guest ready when it answers. A machine that cannot grow and whose guest has not answered yet is booted again at its full size. A guest that already answered is left running at its boot size, because the agent reads ready by then, and a reboot would drop a prompt sent to it; its next start boots it whole. A grow whose VMM a signal took is handed back as the start's failure instead, carrying the pid and signal that were read: one kill says nothing about whether the machine can grow, so the machine is neither booted again whole nor recorded as one that cannot grow, and its next start boots it small and grows it again.
fn boot_and_grow(
    runtime: &dyn Runtime,
    id: &str,
    boot: i32,
    size: i32,
    entry: Option<(&str, &Path)>,
    answered: impl Fn() -> bool,
    claim: impl Fn(),
) -> anyhow::Result<bool> {
    let (digest, record_dir) = entry.unzip();
    runtime.start(id, boot, size, digest, record_dir)?;
    if boot == size {
        return Ok(false);
    }
    let Err(e) = runtime.grow(id, size) else {
        return Ok(false);
    };
    // UNIT_BOUNDARY_DESCRIPTION: one read is all there is of the death a grow may have ended in, whether the kernel took the machine for memory or its seccomp filter killed it: it is read by the pid the machine still names, and the error below is where that pid and signal are carried, since nothing else reads them for an action in flight.
    let killed = runtime.vmm_pid(id).and_then(|pid| {
        let signal = match ended(pid) {
            Ended::Signalled(signal) => Some(signal),
            Ended::Exited => None,
            Ended::Running => Some(runtime.vmm_exit_signal(pid)?),
        };
        signal.map(|signal| (pid, signal))
    });
    let Some((pid, signal)) = killed else {
        if answered() {
            tracing::warn!(machine = id, error = %format!("{e:#}"), boot_mib = boot, memory_mib = size, "the guest could not grow to its size and already answered; it runs at its boot size until its next start");
            return Ok(true);
        }
        tracing::warn!(machine = id, error = %format!("{e:#}"), boot_mib = boot, memory_mib = size, "the guest could not grow to its size; booting it again whole");
        runtime.stop(id)?;
        runtime.start(id, size, size, digest, record_dir)?;
        return Ok(true);
    };
    // UNIT_BOUNDARY_DESCRIPTION: a grow that ended in a SIGKILL made a counted kill, claimed the moment it is read: the error carrying it is reported only once the start's call returns, and the tick samples and expires that count in the meantime, so a hold made later would have nothing left to be assigned from.
    if signal == libc::SIGKILL {
        claim();
    }
    tracing::warn!(machine = id, error = %format!("{e:#}"), pid, signal, boot_mib = boot, memory_mib = size, "a signal killed the machine's VMM while it grew; it is not booted again whole, and its next start grows it again");
    Err(e.context(crate::runtime::VmmKilled { pid, signal }))
}

// UNIT_BOUNDARY_DESCRIPTION: what a seed capability may seed, beyond the machine it is signed for. The machine must be marked as created for a migration in the latest spec the runner holds for it, so a capability never reaches a machine that is not being migrated. Its disk must hold no home yet — no guest has answered from it — so a capability never replaces a home. A seed already stored but not yet booted from may be replaced: an attempt can store its seed and still fail, its answer lost, and only the next Job's fresh capability can then finish the copy, since the controller removes a seed only once the guest has booted from it. The controller moves past the copy only after a Job succeeds, and drops the migration mark then, so no capability reaches a seed it has accepted. And the capability must not have been spent: each one seeds once, recorded on the runner's claim beside the machine, where it outlives a runner restart.
fn capability_may_seed(
    id: &str,
    latest: &MachineSpec,
    dir: &std::path::Path,
    capability: &Verified,
) -> Result<(), Rejected> {
    let share = dir.join(SHARE_DIR);
    if latest.migration.is_none() {
        return Err(Rejected::conflict(format!(
            "machine {id} is not being migrated; a seed capability seeds only a machine created for a migration"
        )));
    }
    if share::seeded(&share) {
        return Err(Rejected::conflict(format!(
            "machine {id} already holds a home; a seed capability does not replace one"
        )));
    }
    if spent_capabilities(dir).contains(&capability.nonce) {
        return Err(Rejected::conflict(format!(
            "this seed capability was already used on machine {id}; each seeds once"
        )));
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the nonces of the seed capabilities a machine was seeded with, one per line, in its state directory rather than its share, since nothing in the guest has a reason to read them. It goes with the machine on delete.
pub const SPENT_CAPABILITIES_FILE: &str = "seed-capabilities";

fn spent_capabilities(dir: &std::path::Path) -> Vec<String> {
    fs::read_to_string(dir.join(SPENT_CAPABILITIES_FILE))
        .unwrap_or_default()
        .lines()
        .map(str::to_string)
        .collect()
}

fn spend_capability(dir: &std::path::Path, nonce: &str) -> std::io::Result<()> {
    let mut spent = spent_capabilities(dir);
    spent.push(nonce.to_string());
    crate::files::write(
        &dir.join(SPENT_CAPABILITIES_FILE),
        format!("{}\n", spent.join("\n")).as_bytes(),
        state::SPEC_MODE,
    )
}

// UNIT_BOUNDARY_DESCRIPTION: how often, in bytes written, a seed upload looks at the claim's room. A look is a statvfs, cheap but not free at every chunk of a many-GiB home; the claim can pass the line by at most this much before the upload stops.
const SEED_ROOM_CHECK: u64 = 64 << 20;

// UNIT_BOUNDARY_DESCRIPTION: a seed write the claim had no room for is the owner's storage being full, and is reported as such, with the ways to free it, rather than as the runner's own failure.
fn seed_write_refused(step: &str, e: &std::io::Error) -> Rejected {
    if matches!(e.raw_os_error(), Some(libc::ENOSPC | libc::EDQUOT)) {
        return Rejected::insufficient_storage(format!(
            "{step} the seed: {e}. Your VM agents' shared storage is full. To free space, delete a VM agent you no longer need or files from this agent's home, or request more storage."
        ));
    }
    Rejected::internal(format!("{step} the seed: {e}"))
}

// UNIT_BOUNDARY_DESCRIPTION: one seed upload, holding its machine's seed claim. Every chunk is counted against the machine's disk size before it is written. A commit renames the seed into the share unless the machine was deleted meanwhile; dropped uncommitted, the staged file is removed. Either way the claim is released, so the machine can be booted. `capability` is the seed capability that let the upload in, when the token did not.
pub struct Seeding {
    server: Arc<Server>,
    id: String,
    limit: u64,
    file: Option<SeedFile>,
    capability: Option<Verified>,
}

impl Seeding {
    pub fn write(&mut self, chunk: &[u8]) -> Result<(), Rejected> {
        let file = self
            .file
            .as_mut()
            .ok_or_else(|| Rejected::internal("the seed was not staged"))?;
        let (before, after) = (
            file.bytes(),
            file.bytes().saturating_add(chunk.len() as u64),
        );
        if after > self.limit {
            return Err(Rejected::too_large(format!(
                "the seed is larger than machine {}'s {} byte disk",
                self.id, self.limit
            )));
        }
        if before / SEED_ROOM_CHECK != after / SEED_ROOM_CHECK {
            if let Some(refusal) =
                (self.server.config.measure_storage)().and_then(|claim| claim.seed_refusal(after))
            {
                return Err(Rejected::insufficient_storage(refusal));
            }
        }
        file.write(chunk)
            .map_err(|e| seed_write_refused("writing", &e))
    }

    // UNIT_BOUNDARY_DESCRIPTION: a capability is spent before the seed is stored, so it never seeds twice even when storing fails; the retry then takes the fresh capability the controller mints for its next Job. Every stored seed goes on the security trail with its size, digest and what let it in, naming a capability only by its fingerprint.
    pub fn commit(mut self) -> Result<SeedResult, Rejected> {
        let file = self
            .file
            .take()
            .ok_or_else(|| Rejected::internal("the seed was not staged"))?;
        let deleting = locked(&self.server.machines)
            .entries
            .get(&self.id)
            .is_none_or(|e| e.deleting);
        if deleting {
            return Err(Rejected::conflict(format!(
                "machine {} was deleted while its seed was uploaded",
                self.id
            )));
        }
        let dir = state::require_machine_dir(&self.server.config.state_dir, &self.id)
            .map_err(|e| Rejected::bad_request(e.to_string()))?;
        if let Some(capability) = &self.capability {
            spend_capability(&dir, &capability.nonce)
                .map_err(|e| Rejected::internal(format!("recording the seed capability: {e}")))?;
        }
        share::forget_seed_digest(&dir)
            .map_err(|e| Rejected::internal(format!("replacing the seed's record: {e}")))?;
        let stored = file
            .commit()
            .map_err(|e| seed_write_refused("storing", &e))?;
        share::record_seed_digest(&dir, &stored)
            .map_err(|e| Rejected::internal(format!("recording the seed: {e:#}")))?;
        let (authority, fingerprint, expires) = match &self.capability {
            Some(c) => ("capability", c.fingerprint.as_str(), c.expires),
            None => ("token", "", 0),
        };
        tracing::info!(
            target: "security",
            event = "seed.accept",
            machine = %self.id,
            bytes = stored.bytes,
            sha256 = %stored.sha256,
            authority,
            capability = fingerprint,
            expires,
            "a seed was stored"
        );
        Ok(stored)
    }
}

impl Drop for Seeding {
    fn drop(&mut self) {
        drop(self.file.take());
        if let Some(entry) = locked(&self.server.machines).entries.get_mut(&self.id) {
            entry.seeding = false;
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how often a bounded wait looks at its token.
const BOUNDED_TICK: Duration = Duration::from_millis(50);

// UNIT_BOUNDARY_DESCRIPTION: runs `work` on a thread of its own and waits for its answer until `limit` passes or `cancel` is cancelled. Work that cannot be interrupted is then no longer waited on: it runs on to its end and its answer is dropped. With `tracker` the thread joins that barrier, so closing the runner still waits for it. Without one it is a plain thread, which is what a runtime call needs: one stuck in the kernel then never holds up the close. A panic in `work` is an error here, not a panic of the caller.
fn bounded<T: Send + 'static>(
    what: &str,
    limit: Option<Duration>,
    cancel: Option<&CancellationToken>,
    tracker: Option<&TaskTracker>,
    work: impl FnOnce() -> anyhow::Result<T> + Send + 'static,
) -> anyhow::Result<T> {
    let (answer, answered) = std::sync::mpsc::sync_channel(1);
    let run = move || {
        let _ = answer.send(work());
    };
    match tracker {
        Some(tracker) => drop(tracker.spawn_blocking(run)),
        None => drop(
            std::thread::Builder::new()
                .name("bounded".into())
                .spawn(run)?,
        ),
    }
    let deadline = limit.map(|limit| Instant::now() + limit);
    loop {
        let tick = deadline.map_or(BOUNDED_TICK, |deadline| {
            deadline
                .saturating_duration_since(Instant::now())
                .min(BOUNDED_TICK)
        });
        if tick.is_zero() {
            anyhow::bail!(
                "{what} did not return within {}s",
                limit.unwrap_or_default().as_secs()
            );
        }
        match answered.recv_timeout(tick) {
            Ok(result) => return result,
            Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => {
                anyhow::bail!("{what} ended without an answer")
            }
            Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                if cancel.is_some_and(CancellationToken::is_cancelled) {
                    anyhow::bail!("{what} was cancelled: the machine is being deleted or the runner is closing");
                }
            }
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: clears a machine's probing mark when its probe ends, however it ends. A probe that panicked would otherwise leave the mark set, and the prober never probes that machine again.
struct Probing<'a> {
    server: &'a Server,
    id: &'a str,
}

impl Drop for Probing<'_> {
    fn drop(&mut self) {
        if let Some(entry) = locked(&self.server.machines).entries.get_mut(self.id) {
            entry.probing = false;
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: ends a machine's worker. On the worker's own ways out it ends it under the lock that decided to, and is disarmed; dropped still armed — a panic — it ends the worker on the way out, so a delete waiting for the worker is never left waiting and the next spec can start a new one.
struct Settle<'a> {
    server: &'a Server,
    id: &'a str,
    armed: bool,
}

impl Settle<'_> {
    // UNIT_BOUNDARY_DESCRIPTION: whether the worker is done — the runner closed, the machine deleted or gone, or, given `asked`, no spec arrived after the `asked`-th — and if so ends it while the caller still holds the lock. A PUT then either lands first and is acted on, or lands after and starts a worker of its own.
    fn settles(&mut self, machines: &mut Machines, asked: Option<u64>) -> bool {
        let closed = machines.closed;
        let Some(entry) = machines.entries.get_mut(self.id) else {
            self.armed = false;
            return true;
        };
        if !closed && !entry.deleting && asked != Some(entry.asked) {
            return false;
        }
        self.server.end_worker(self.id, entry);
        self.armed = false;
        true
    }
}

impl Drop for Settle<'_> {
    fn drop(&mut self) {
        if self.armed {
            if let Some(entry) = locked(&self.server.machines).entries.get_mut(self.id) {
                self.server.end_worker(self.id, entry);
            }
        }
        self.server.settled.notify_all();
    }
}

#[cfg(test)]
#[path = "server_tests/mod.rs"]
mod tests;
