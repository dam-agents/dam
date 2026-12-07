// UNIT_BOUNDARY_DESCRIPTION: the init of every vm-backend machine, its PID 1. It sets the VM up as smolvm's guest agent and crun did (vm.rs), mounts the machine's storage disk, boots the image on a root of its own that lasts as long as the image does, mounts the agent's home from the disk, gives it empty temporary folders, and starts the image's own entrypoint, which it then supervises. It exists so persistence is the platform's to guarantee rather than the image's to implement: the runner supplies this binary, so an image that has never heard of this platform still keeps its agent's home across a stop, and a machine that cannot mount its disk does not boot at all rather than losing its work at the first stop.
use std::collections::HashSet;
use std::ffi::{CString, OsStr, OsString};
use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io::{self, Seek, SeekFrom, Write};
use std::os::fd::{AsRawFd, FromRawFd, IntoRawFd, OwnedFd};
use std::os::unix::ffi::OsStrExt;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Component, Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::guest::{self, SeedDigest};
use crate::pool_guard::{
    disk_short, disk_size, eviction_pass, guard_look, guard_note, guest_room, read_grant, room_of,
    ClaimRequest, EvictionKind, EvictionPass, PoolGuard, Room, EVICT_AGES, EVICT_BELOW_PERCENT,
    POOL_GUARD_STEP,
};

const BOOT_LOG_CAP: u64 = 32 << 20;
const TRUST_CACHE_ENV: &str = "PLATFORM_TRUST_CACHE";
const TRUST_CACHE_PATH: &str = "/var/cache/platform/trust";
const BOOT_LOG_NAME: &str = "agent-runtime.log";

// UNIT_BOUNDARY_DESCRIPTION: what a container runtime searches when an image names a bare command and its config sets no PATH. Without this an image that boots as a container would fail as a machine, on nothing but the absence of a variable it never had to set.
const DEFAULT_PATH: &str = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin";

// UNIT_BOUNDARY_DESCRIPTION: one line to stderr, written in a single call. Stderr is the boot log once it is open, and the log is on the disk, so a write can fail with the disk full; that must not stop the boot, so the error is dropped.
pub(crate) fn log(message: std::fmt::Arguments) {
    let line = format!("platform-init: {message}\n");
    let _ = io::stderr().write_all(line.as_bytes());
}

macro_rules! logf {
    ($($arg:tt)*) => { log(format_args!($($arg)*)) };
}

// UNIT_BOUNDARY_DESCRIPTION: every caller is a condition under which the guest would come up without its persisted paths. An agent that runs and quietly discards its work looks healthy until the machine stops, so a machine that cannot persist does not boot at all. A step that failed because the disk has no space or no inode left says the home is full (guest::HOME_FULL), so the runner reports a full home and its fix, more storage, rather than a boot that failed for no reason it names.
macro_rules! fatal {
    ($($arg:tt)*) => {{
        announce(&fatal_line(&format!("{}", format_args!($($arg)*))));
        exit(1)
    }};
}

fn fatal_line(message: &str) -> String {
    let full = [libc::ENOSPC, libc::EDQUOT]
        .iter()
        .any(|code| message.contains(&io::Error::from_raw_os_error(*code).to_string()));
    if full {
        format!("FATAL: {message}; {}", guest::HOME_FULL)
    } else {
        format!("FATAL: {message}")
    }
}

fn announce_console(message: &str) {
    let _ = OpenOptions::new()
        .write(true)
        .open(KMSG)
        .and_then(|mut kmsg| kmsg.write_all(console_line(message).as_bytes()));
}

// UNIT_BOUNDARY_DESCRIPTION: a line the runner must be able to read as well as the boot log. The boot log is on the guest's disk, which the host never reads, and before it is open stderr is /dev/null. The kernel log reaches the machine's console, whose end the runner puts in the Agent's status when a boot fails or goes quiet, so these lines go there too. The steps of a boot are among them, so a boot the host cut short says how far it had got.
fn announce(message: &str) {
    log(format_args!("{message}"));
    announce_console(message);
}

const KMSG: &str = "/dev/kmsg";

// UNIT_BOUNDARY_DESCRIPTION: one kernel log record. The kernel takes a record of about a kilobyte, and prints it to the console only when its level is below the console's, which smolvm's quiet kernel sets to errors, so an error-level record stays in the ring buffer and never leaves the guest. So the line is cut to fit and sent at critical level, which reaches the console while its level is above that. A console quieter still would need emergency level, the one level every console prints.
const CONSOLE_LINE_MAX: usize = 900;

fn console_line(message: &str) -> String {
    let mut line = format!("<2>platform-init: {message}");
    if line.len() > CONSOLE_LINE_MAX {
        let mut cut = CONSOLE_LINE_MAX;
        while !line.is_char_boundary(cut) {
            cut -= 1;
        }
        line.truncate(cut);
    }
    line.push('\n');
    line
}

// UNIT_BOUNDARY_DESCRIPTION: ends platform-init, and with it the machine's workload. A thread of this process writes the boot log, so the log is flushed and the thread waited for first. Without that, the line that explains the exit is the one that never reaches the disk. As the guest's PID 1, its exit panics the kernel, which resets the VM before the console has passed on its last lines, the one that explains the exit among them, so it gives the console a second first.
fn exit(code: i32) -> ! {
    close_boot_log();
    if std::process::id() == 1 {
        std::thread::sleep(std::time::Duration::from_secs(1));
    }
    std::process::exit(code)
}

mod vm;

pub use vm::stage0;

pub fn run() -> ! {
    // UNIT_BOUNDARY_DESCRIPTION: a panic of the guest's init ends the guest, and its message would go only to the boot log, which a thread may not have written out yet; it goes to the console too, where the runner reads why a boot ended, with the second the console needs before the reset (see exit).
    std::panic::set_hook(Box::new(|info| {
        if crate::satellite_fuse::in_callback() {
            log(format_args!(
                "WARNING: a satellite mount thread panicked: {info}"
            ));
            return;
        }
        announce(&format!("FATAL: {info}"));
        std::thread::sleep(std::time::Duration::from_secs(1));
    }));
    block_signals();
    stop_propagation();
    let machine = vm::prepare();
    let disk = machine.disk.clone();
    let booting_record = Path::new(guest::STAGE0_SHARE).join(
        Path::new(guest::IMAGE_PATH)
            .strip_prefix(guest::SHARE_PATH)
            .expect("the image record is in the share"),
    );
    let generation = match prepare_disk_for_boot(
        &disk,
        &booting_record,
        announce_console,
        attach_boot_log,
        |line| log(format_args!("{line}")),
    ) {
        Ok(generation) => generation,
        Err(e) => fatal!("{e}"),
    };
    fresh_root(&disk, &machine, generation);
    vm::serve(machine.launch.env.clone());
    let root = PathBuf::from(guest::DISK_PATH);
    bind_ca();
    let expected = match expected_seed(Path::new(guest::SEED_EXPECTED_PATH)) {
        Ok(expected) => expected,
        Err(e) => fatal!("reading the seed the runner expects: {e}"),
    };
    persist_home(
        &root,
        fs::metadata(guest::SEEDED_PATH).is_ok(),
        expected.as_ref(),
    );
    let mut since = std::time::Instant::now();
    let trust = offer_trust_cache();
    step(&mut since, "the trust cache");
    show_boot_log(&root);
    step(&mut since, "the boot log's view");
    let dir = guard_dir(&root);
    let guard = dir
        .as_ref()
        .and_then(pool_guard)
        .and_then(|file| Guard::new(file).ok());
    step(&mut since, "the storage guard");
    leave_disk(&root);
    step(&mut since, "detaching the disk");
    share_mounts();
    step(&mut since, "the shared mount tree");
    crate::satellite_fuse::start(&machine.launch.env);
    step(&mut since, "the satellite mount");
    enter_workdir(Path::new(machine.launch.workdir.as_deref().unwrap_or("/")));
    step(&mut since, "the working directory");

    let command: Vec<OsString> = machine.launch.command.iter().map(OsString::from).collect();
    let env = &machine.launch.env;
    let search = env
        .iter()
        .find(|(key, _)| key == "PATH")
        .map(|(_, value)| OsString::from(value));
    let binary = match look_path(&command[0], search) {
        Ok(binary) => binary,
        Err(e) => fatal!(
            "the image's entrypoint {:?} is not executable in this guest: {e}",
            command[0]
        ),
    };
    step(&mut since, "finding the image's entrypoint");
    let swapping = compressed_swap();
    step(&mut since, "the compressed swap");
    std::thread::spawn(move || reclaim_cold_cache(swapping));
    let scratch = scratch_folders(Path::new(guest::AGENT_HOME));
    std::thread::spawn(move || evict_scratch(&scratch));
    std::thread::spawn(trim_disk);
    if let (Some(guard), Some(dir)) = (guard, dir) {
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) = Some(guard);
        std::thread::spawn(move || guard_pool(dir));
    }
    vm::serve_link(env);
    step(&mut since, "the background threads");
    let openrc = Path::new(OPENRC).exists();
    if openrc {
        let mut stopping = false;
        for runlevel in ["sysinit", "boot", "default"] {
            run_openrc(runlevel, env, &mut stopping);
            if stopping {
                break;
            }
        }
        if stopping {
            stop(openrc);
        }
    }
    supervise(&binary, &command, env, trust.as_deref(), openrc)
}

fn step(since: &mut std::time::Instant, what: &str) {
    let took = since.elapsed();
    announce(&format!("{what} took {} ms", took.as_millis()));
    *since = std::time::Instant::now();
}

// UNIT_BOUNDARY_DESCRIPTION: an image that ships openrc opts in to its services: platform-init stays PID 1 and runs openrc's runlevels before the entrypoint, as an init that boots openrc would, and openrc's shutdown when the machine stops. An image without it boots its entrypoint alone.
const OPENRC: &str = "/sbin/openrc";

// UNIT_BOUNDARY_DESCRIPTION: a runlevel that fails is a line on the console and not a failed boot: the entrypoint, which is the agent, may not need the service that failed. It is waited for as the entrypoint is, reaping every orphan meanwhile: a service's daemon is an orphan of PID 1, and openrc stopping one waits until its process is gone, which a zombie never is. A stop that arrives meanwhile is passed on to openrc and noted in `stopping`. openrc runs in the entrypoint's environment, of which its rc_env_allow passes on only what the image names, such as the gateway a service pulls through.
fn run_openrc(runlevel: &str, env: &[(String, String)], stopping: &mut bool) {
    let since = std::time::Instant::now();
    finish_openrc(runlevel, spawn_openrc(runlevel, env), stopping);
    announce(&format!(
        "openrc {runlevel} took {} ms",
        since.elapsed().as_millis()
    ));
}

// UNIT_BOUNDARY_DESCRIPTION: starts `openrc <runlevel>` as a child of the init, unblocked for it, or reports why not and gives none.
fn spawn_openrc(runlevel: &str, env: &[(String, String)]) -> Option<std::process::Child> {
    let mut openrc = std::process::Command::new(OPENRC);
    openrc.arg(runlevel).env_clear().env("PATH", DEFAULT_PATH);
    match unblocked(openrc.envs(env.iter().map(|(key, value)| (key, value)))).spawn() {
        Ok(child) => Some(child),
        Err(e) => {
            announce(&format!("WARNING: running openrc {runlevel}: {e}"));
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: waits out an `openrc` child and reports how it ended, splitting a runlevel that failed from one that did not.
fn finish_openrc(runlevel: &str, child: Option<std::process::Child>, stopping: &mut bool) {
    match child.map(|child| wait_for(child.id(), stopping)) {
        Some(0) => logf!("openrc {runlevel} done"),
        Some(status) => announce(&format!(
            "WARNING: openrc {runlevel} {}",
            exit_description(status)
        )),
        None => {}
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a guest keeps the files it read in its page cache until something needs the memory, and the host counts that cache as memory the machine holds, so an agent that once read a large tree holds it long after. Every RECLAIM_INTERVAL some of the cache on the kernel's inactive list — what nothing has touched lately — is handed to the root cgroup's proactive reclaim, as much as reclaim_step asks for, and the pages it frees go back to the host through free-page reporting within seconds. With compressed swap (`swapping`) the inactive anonymous memory is handed over too, so what the agent's processes hold but have not touched lately is compressed into zram and the rest of its pages go back to the host; without it reclaim drops only file pages. A guest kernel without cgroup v2 reclaim gives nothing to read or write, and the loop does nothing.
const RECLAIM_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);
const RECLAIM_FLOOR: u64 = 64 << 20;

fn reclaim_cold_cache(swapping: bool) {
    // SAFETY: sysconf has no preconditions.
    let page = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).unwrap_or(4096);
    let order = fs::read_to_string("/sys/module/page_reporting/parameters/page_reporting_order")
        .ok()
        .and_then(|text| text.trim().parse().ok())
        .unwrap_or(DEFAULT_REPORTING_ORDER);
    let mut settled = scattered_free(order).unwrap_or(0);
    let mut asked = 0;
    let mut seen = None;
    loop {
        std::thread::sleep(RECLAIM_INTERVAL);
        if let Some((cold, refaults)) = fs::read_to_string("/sys/fs/cgroup/memory.stat")
            .ok()
            .and_then(|stat| {
                let anon = if swapping {
                    stat_value(&stat, "inactive_anon")?
                } else {
                    0
                };
                Some((
                    stat_value(&stat, "inactive_file")? + anon,
                    stat_value(&stat, "workingset_refault_anon")?
                        + stat_value(&stat, "workingset_refault_file")?,
                ))
            })
        {
            let refaulted = refaults
                .saturating_sub(seen.unwrap_or(refaults))
                .saturating_mul(page);
            seen = Some(refaults);
            asked = reclaim_step(cold, refaulted, asked);
            if asked > 0 {
                let _ = fs::write("/sys/fs/cgroup/memory.reclaim", asked.to_string());
            }
        }
        let Some(scattered) = scattered_free(order) else {
            continue;
        };
        if scattered >= settled + SCATTERED_RISE {
            let _ = fs::write(
                "/sys/fs/cgroup/memory.reclaim",
                (scattered - settled).to_string(),
            );
            let _ = fs::write("/proc/sys/vm/compact_memory", "1");
            settled = scattered_free(order).unwrap_or(scattered);
        } else {
            settled = settled.min(scattered);
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the bytes one pass asks proactive reclaim for, 0 for none, given what the last pass asked for (`asked`, 0 for none), the bytes read back from zram or disk since then (`refaulted`) and the `cold` bytes on the inactive lists now. memory.reclaim keeps scanning, and ages the active lists to do it, until it has freed what it was asked for or has retried many times. So a pass that asked for the whole inactive list also evicted pages touched seconds before: on dev, a guest with 15 to 24 GB free put about 2.5 GB into zram per pass and read about 1 GB a minute back. A pass asks for twice what the last one asked, from RECLAIM_FLOOR up to the cold memory there is, so an idle agent's cache and heap still go within minutes. When more than an eighth (REFAULT_SHARE) of the last request, or of the floor if it was less, came back, the agent is using what was taken: the pass asks for nothing, and the next one starts again at the floor. The request is a probe, so a busy agent still loses some memory it uses each time the request grows into it; MGLRU (CONFIG_LRU_GEN), which the guest kernel is built without, would reclaim by age instead. The scattered-memory reclaim below is not held to this request.
const REFAULT_SHARE: u64 = 8;

fn reclaim_step(cold: u64, refaulted: u64, asked: u64) -> u64 {
    if cold < RECLAIM_FLOOR || refaulted > asked.max(RECLAIM_FLOOR) / REFAULT_SHARE {
        return 0;
    }
    asked.saturating_mul(2).clamp(RECLAIM_FLOOR, cold)
}

// UNIT_BOUNDARY_DESCRIPTION: free-page reporting hands the host only free blocks of at least the reporting order, 2 MiB on the guests' kernel, so memory a program frees between pages the guest still uses stays counted on the host: on dev about 600 MiB after a burst of processes ended, for as long as the pages pinning it lived. When the free memory in smaller blocks has risen by SCATTERED_RISE since the last look, that much cold cache and slab is reclaimed and the guest's memory compacted, which merges the free pages into blocks the host takes back, in about a quarter of a second of guest time. A guest whose memory stays scattered is not compacted again until more is freed.
const SCATTERED_RISE: u64 = 128 << 20;
const DEFAULT_REPORTING_ORDER: usize = 9;

fn scattered_free(order: usize) -> Option<u64> {
    let buddy = fs::read_to_string("/proc/buddyinfo").ok()?;
    // SAFETY: sysconf has no preconditions.
    let page = u64::try_from(unsafe { libc::sysconf(libc::_SC_PAGESIZE) }).ok()?;
    Some(free_below_order(&buddy, order) * page)
}

// UNIT_BOUNDARY_DESCRIPTION: free pages in blocks smaller than `order`, over every zone of /proc/buddyinfo, whose lines are "Node N, zone NAME" and then the count of free blocks of each order from 0.
fn free_below_order(buddyinfo: &str, order: usize) -> u64 {
    buddyinfo
        .lines()
        .flat_map(|line| {
            line.split_whitespace()
                .skip(4)
                .take(order)
                .enumerate()
                .filter_map(|(o, count)| count.parse::<u64>().ok().map(|count| count << o))
        })
        .sum()
}

fn stat_value(stat: &str, key: &str) -> Option<u64> {
    stat.lines()
        .find_map(|line| line.strip_prefix(key)?.strip_prefix(' '))?
        .trim()
        .parse()
        .ok()
}

// UNIT_BOUNDARY_DESCRIPTION: makes zram swap: memory the guest's processes hold but no longer touch is kept compressed in RAM rather than whole, so a machine of the same size holds about half to a quarter as much of it on the host. The guest boots below its size and grows once it is up, so the device takes ZRAM_BOOT_RAM_MULTIPLE times the RAM it boots with in uncompressed pages, a quarter to the whole of the machine's size; an unused device costs only its table. Pages are compressed with zstd: on an idle V8 heap it stored 1.5 GB in 163 MB where lz4 needed about 420 MB, and reading the heap back took 1.0 s against 0.86 s, and compression runs in the reclaim pass, off any request; swappiness 100 weighs a page in zram like a page of file cache, since reading one back costs about as little, and page-cluster 0 reads back one page at a time, as zram has no seek to amortise. The container's /sys is read-only and its /dev has no zram node, so the device is set up through a sysfs of platform-init's own, mounted at ZRAM_SYSFS and detached again, and its node is made from the numbers sysfs gives. A kernel without zram, or a device that will not set up, leaves the guest without swap, as before. True when swap is on.
const ZRAM_BOOT_RAM_MULTIPLE: u64 = 2;
const ZRAM_SYSFS: &str = "/run/platform-zram-sysfs";

fn compressed_swap() -> bool {
    let Ok(numbers) = fs::read_to_string("/sys/block/zram0/dev") else {
        return false;
    };
    // SAFETY: sysconf has no preconditions.
    let page = unsafe { libc::sysconf(libc::_SC_PAGESIZE) } as usize;
    let sysfs = Path::new(ZRAM_SYSFS);
    let result = (|| -> io::Result<()> {
        let (major, minor) = numbers
            .trim()
            .split_once(':')
            .and_then(|(major, minor)| Some((major.parse().ok()?, minor.parse().ok()?)))
            .ok_or_else(|| io::Error::other(format!("zram0 is device {numbers:?}")))?;
        let node = CString::new("/dev/zram0").expect("static path");
        // SAFETY: a NUL-terminated path; an existing node is left as it is.
        if unsafe {
            libc::mknod(
                node.as_ptr(),
                libc::S_IFBLK | 0o600,
                libc::makedev(major, minor),
            )
        } != 0
            && io::Error::last_os_error().kind() != io::ErrorKind::AlreadyExists
        {
            return Err(io::Error::last_os_error());
        }
        fs::create_dir_all(sysfs)?;
        let (source, fstype, target) = (
            CString::new("sysfs").expect("static"),
            CString::new("sysfs").expect("static"),
            CString::new(ZRAM_SYSFS).expect("static path"),
        );
        // SAFETY: NUL-terminated source, target and type, and no data.
        if unsafe {
            libc::mount(
                source.as_ptr(),
                target.as_ptr(),
                fstype.as_ptr(),
                0,
                std::ptr::null(),
            )
        } != 0
        {
            return Err(io::Error::last_os_error());
        }
        let zram = sysfs.join("block/zram0");
        let configured = (|| -> io::Result<()> {
            let ram = fs::read_to_string("/proc/meminfo")?
                .lines()
                .find_map(|line| {
                    line.strip_prefix("MemTotal:")?
                        .trim()
                        .strip_suffix(" kB")?
                        .parse::<u64>()
                        .ok()
                })
                .ok_or_else(|| io::Error::other("no MemTotal in /proc/meminfo"))?;
            fs::write(zram.join("comp_algorithm"), "zstd")?;
            fs::write(
                zram.join("disksize"),
                (ram * 1024 * ZRAM_BOOT_RAM_MULTIPLE).to_string(),
            )
        })();
        // SAFETY: the NUL-terminated target mounted above.
        unsafe { libc::umount2(target.as_ptr(), libc::MNT_DETACH) };
        configured?;
        let size = fs::read_to_string("/sys/block/zram0/size")?
            .trim()
            .parse::<u64>()
            .map_err(io::Error::other)?
            * 512;
        OpenOptions::new()
            .write(true)
            .open("/dev/zram0")?
            .write_all(&swap_header(page, size))?;
        let device = CString::new("/dev/zram0").expect("static path");
        // SAFETY: a NUL-terminated path to the device the header was just written to.
        if unsafe { libc::swapon(device.as_ptr(), 0) } != 0 {
            return Err(io::Error::last_os_error());
        }
        fs::write("/proc/sys/vm/swappiness", "100")?;
        fs::write("/proc/sys/vm/page-cluster", "0")
    })();
    match result {
        Ok(()) => true,
        Err(e) => {
            logf!("WARNING: setting up zram swap ({e}); the guest runs without swap");
            false
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the first page of a swap area, as mkswap writes it (struct swap_header, version 1): the last usable page at 1028, no bad pages, and the magic `SWAPSPACE2` in the page's last ten bytes.
fn swap_header(page: usize, size: u64) -> Vec<u8> {
    let mut header = vec![0; page];
    header[1024..1028].copy_from_slice(&1u32.to_ne_bytes());
    header[1028..1032].copy_from_slice(&((size / page as u64 - 1) as u32).to_ne_bytes());
    header[page - 10..].copy_from_slice(b"SWAPSPACE2");
    header
}

// UNIT_BOUNDARY_DESCRIPTION: the kernel refuses to move a mount out of a shared parent, and refuses pivot_root when either root's parent is shared. So the tree is made a slave before the disk is moved: mounts made elsewhere in the guest still arrive, and nothing this boot does leaves it. A private tree is left as it is.
fn stop_propagation() {
    if let Err(e) = mount(Path::new(""), Path::new("/"), libc::MS_REC | libc::MS_SLAVE) {
        logf!(
            "WARNING: making the mount tree a slave ({e}); moving the disk and the root may fail"
        );
    }
}

// UNIT_BOUNDARY_DESCRIPTION: announces the mounted disk on the console, checks layout compatibility and both root-generation records read-only, then rotates the boot log, writes the mount line to the new log, and writes any missing layout mark. Emitting the console line first keeps a stalled or failing read from hiding the mount milestone, while validating read-only first keeps an incompatible layout or unreadable generation record from rotating old logs or rewriting an empty layout mark before the boot stops.
fn prepare_disk_for_boot(
    disk: &Path,
    booting_record: &Path,
    emit_console: impl FnOnce(&str),
    attach_log: impl FnOnce(CappedLog),
    write_boot_log: impl FnOnce(&str),
) -> io::Result<RootGeneration> {
    let mounted = format!("storage disk mounted at {}", disk.display());
    emit_console(&mounted);
    let needs_layout_mark = check_layout(disk, guest::LAYOUT_VERSION)
        .map_err(|e| io::Error::new(e.kind(), format!("reading the disk's layout: {e}")))?;
    let generation = FreshRoot::on(disk).check_generation(booting_record)?;
    if let Some(log) = rotate_boot_log(disk) {
        attach_log(log);
        write_boot_log(&mounted);
    }
    if needs_layout_mark {
        claim_layout(disk)?;
    }
    Ok(generation)
}

// UNIT_BOUNDARY_DESCRIPTION: holds the boot to a disk whose layout this platform-init knows, before anything else is written to the disk's root or home. A disk marked with a newer layout was written by a newer platform-init — a runner rolled back past it — and this one would misread it, so the boot stops rather than seed or mount by the wrong names. A disk with no mark is in the one layout the storage mount boots (vm::mount_storage), and gets the mark now; a mark that names an older layout means the disk is not what its mark says, and the boot stops rather than guess. A mark that is empty or only zeros counts as no mark: a disk with no journal can lose a file's data to an unclean stop and keep its name, and the home under it is still intact.
fn claim_layout(root: &Path) -> io::Result<()> {
    match mark_layout(root, guest::LAYOUT_VERSION) {
        Ok(Some(version)) => {
            announce(&format!("marked the disk as layout {version}"));
            Ok(())
        }
        Ok(None) => Ok(()),
        Err(e) => Err(io::Error::new(
            e.kind(),
            format!("reading the disk's layout: {e}"),
        )),
    }
}

fn check_layout(root: &Path, layout: u32) -> io::Result<bool> {
    let path = guest::system_store(root, guest::LAYOUT_FILE);
    let text = match fs::read_to_string(&path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    let text = text.trim_matches(|c: char| c == '\0' || c.is_whitespace());
    if text.is_empty() {
        return Ok(true);
    }
    match text.parse::<u32>() {
        Ok(version) if version == layout => Ok(false),
        Ok(version) if version > guest::LAYOUT_VERSION => Err(io::Error::other(format!(
            "the disk is in layout {version}, and this platform-init knows layouts up to {}. Refusing to boot a disk a newer platform-init wrote",
            guest::LAYOUT_VERSION
        ))),
        Ok(version) if version <= guest::LAYOUT_VERSION => Err(io::Error::other(format!(
            "the disk is marked as layout {version}, but holds layout {layout}"
        ))),
        _ => Err(io::Error::other(format!(
            "{} holds {:?}, which is not a layout this platform-init knows",
            path.display(),
            text
        ))),
    }
}

fn mark_layout(root: &Path, layout: u32) -> io::Result<Option<u32>> {
    if !check_layout(root, layout)? {
        return Ok(None);
    }
    let path = guest::system_store(root, guest::LAYOUT_FILE);
    write_record(&path, format!("{layout}\n").as_bytes())?;
    Ok(Some(layout))
}

// UNIT_BOUNDARY_DESCRIPTION: boots the image on the platform's root: an overlay whose lower layer is the image tree the VMM shares, and whose upper and work layers are on the disk. The upper layer is kept while the root's generation stays the same, as the runner names it in the share, and emptied when it changed or either side names none, so what an image writes outside HOME lasts as long as the generation it was written under: images that declare one generation share a root. A record that is there but cannot be read stops the boot before logs, the layout marker, or root layers are modified, since it says nothing about the generation. The VM's own mounts go in before the pivot: /dev, /proc and /sys move over from init.krun, /run is a fresh tmpfs, every share goes to the path it belongs at, and the platform's part of the disk to guest::DISK_PATH. Everything else of the agent rootfs, the whole disk among it, stays with the old root, which is detached. A failure is fatal: the image cannot run as an agent without its root.
fn fresh_root(disk: &Path, machine: &vm::Machine, generation: RootGeneration) {
    let layers = FreshRoot::on(disk);
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |since| since.as_secs());
    if let Err(e) = layers.clear(generation.fresh.is_some(), stamp) {
        fatal!("{e}");
    }
    let RootGeneration { booting, fresh } = generation;
    let make = || {
        [&layers.upper, &layers.work, &layers.merged]
            .into_iter()
            .try_for_each(|dir| {
                mkdir_all(dir).map_err(|e| {
                    io::Error::new(e.kind(), format!("creating {}: {e}", dir.display()))
                })
            })
    };
    if let Err(e) = make().or_else(|e| {
        if !out_of_room(&e) {
            return Err(e);
        }
        announce(&format!(
            "{e}; deleting what earlier boots left to delete, and trying again"
        ));
        free_room_for_boot(disk);
        make()
    }) {
        fatal!("{e}");
    }
    match (fresh, booting.as_deref()) {
        (None, _) => announce(&format!(
            "keeping the root of the last boot, which ran this image too ({})",
            booting.as_deref().unwrap_or_default()
        )),
        (Some(reason), Some(booting)) => {
            if let Err(e) = write_record(&layers.image, format!("{booting}\n").as_bytes()) {
                fatal!(
                    "recording the image of the root at {}: {e}",
                    layers.image.display()
                );
            }
            announce(&format!("booting on a fresh root: {reason}"));
        }
        (Some(reason), None) => announce(&format!("booting on a fresh root: {reason}")),
    }
    let stager = Path::new(guest::STAGE0_SHARE).join(
        Path::new(guest::UNPACKED_AS_PATH)
            .strip_prefix(guest::SHARE_PATH)
            .expect("the stager's record is in the share"),
    );
    let owners = image_read_as_root(&machine.image, &stager);
    let image = owners.as_deref().unwrap_or(&machine.image);
    if let Err(e) = layers.fresh_scratch(image, stamp) {
        fatal!("{e}");
    }
    let accounts = machine.image.with_file_name("accounts");
    let mut lowers = vec![image];
    match accounts_layer(image, &accounts) {
        Ok(true) => lowers.insert(0, &accounts),
        Ok(false) => {}
        Err(e) => logf!(
            "WARNING: building the boot's /etc/passwd ({e}); SSH logins as agent do not land as root"
        ),
    }
    if let Err(e) = layers.mount(&lowers) {
        fatal!(
            "mounting the platform's root at {}: {e}",
            layers.merged.display()
        );
    }
    let merged = &layers.merged;
    if let Err(e) = vm_mounts(merged, disk, machine) {
        fatal!("{e}");
    }
    vm::name_resolution(merged, machine);
    layers.purge_discarded();
    let put_old = merged.join(OLD_ROOT);
    if let Err(e) = DirBuilder::new().mode(0o700).create(&put_old) {
        if e.kind() != io::ErrorKind::AlreadyExists {
            fatal!("creating {}: {e}", put_old.display());
        }
    }
    if let Err(e) = pivot_root(merged, &put_old) {
        fatal!("pivoting into the platform's root: {e}");
    }
    if let Err(e) = std::env::set_current_dir("/") {
        fatal!("entering the platform's root: {e}");
    }
    let old = Path::new("/").join(OLD_ROOT);
    if let Err(e) = unmount_detached(&old) {
        fatal!("detaching the old root, which still reaches the whole disk: {e}");
    }
    let _ = fs::remove_dir(&old);
    logf!(
        "what the image writes outside {} stays until the machine boots another image",
        guest::AGENT_HOME
    );
}

// UNIT_BOUNDARY_DESCRIPTION: the image tree as the guest must read it: the tree itself when the runner staged nothing about an unprivileged unpack, which is every tree a runner in the cluster unpacks as root, or a view of it that turns the one owner the host runner's unprivileged unpack gave every file into the guest's root. The host runner cannot restore an image's owners on a Mac, so ssh, sudo and sudoers refuse their configuration as not root's; one owner and one mapping repair the whole tree without copying it. The owner comes from the stager's positive record and never from the tree's own metadata: a privileged unpack can leave a foreign-owned top directory over files it kept root's, and mapping those would turn the system files this repair is for into nobody. A kernel or platform that cannot map the tree is a warning and the tree as it is: a machine without root-owned configuration still runs, and a boot that fails would lose the agent's work.
fn image_read_as_root(image: &Path, marker: &Path) -> Option<PathBuf> {
    let owner = match unpacked_without_privilege(marker) {
        Ok(Some(owner)) => owner,
        Ok(None) => return None,
        Err(e) => {
            logf!(
                "WARNING: reading {} ({e}); the image's files keep the owners the stager gave them",
                marker.display()
            );
            return None;
        }
    };
    match idmapped(image, owner) {
        Ok(view) => Some(view),
        Err(e) => {
            logf!(
                "WARNING: reading {} as root ({e}); ssh and sudo may refuse its files as not root's",
                image.display()
            );
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the uid and gid the stager unpacked a tree as, from the record it wrote beside that tree: one line, two numbers. Nothing is when the record is absent, which is how a tree unpacked with privilege asks for no mapping, and an unreadable or malformed record is an error the caller warns about and boots without, since a record nobody can read is no proof of who owns the tree.
fn unpacked_without_privilege(marker: &Path) -> io::Result<Option<(u32, u32)>> {
    let text = match fs::read_to_string(marker) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut ids = text.split_whitespace();
    let owner = ids.next().and_then(|id| id.parse().ok());
    let gid = ids.next().and_then(|id| id.parse().ok());
    match (owner, gid) {
        (Some(uid), Some(gid)) if ids.next().is_none() => Ok(Some((uid, gid))),
        _ => Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "a record that is not a uid and a gid",
        )),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a clone of the image mount whose files the guest reads as root's. A mount is idmapped by a user namespace instead of by a chown: the VMM shares the tree read-only, so nothing in the guest may write it, and a mapping costs no copy. The mapping holds one id, `owner`, so every file the stager's unprivileged unpack made its own reads as root's; a file of another owner reads as nobody rather than as a wrong owner, and restoring an image's named owners instead takes a manifest of them and a copy-up of its metadata, which no platform image needs today.
fn idmapped(image: &Path, owner: (u32, u32)) -> io::Result<PathBuf> {
    let (userns, _child) = one_owner_namespace(owner)?;
    let tree = cloned_mount(image)?;
    set_idmap(&tree, &userns)?;
    let view = image.with_file_name("image-owners");
    mkdir_all(&view)?;
    move_mount(&tree, &view)?;
    announce(&format!(
        "the image's files are owned by {}:{}, as the host runner unpacked them; the guest reads them as root's",
        owner.0, owner.1
    ));
    Ok(view)
}

const MOUNT_ATTR_IDMAP: u64 = 0x0010_0000;
const OPEN_TREE_CLONE: libc::c_int = 0x01;
const MOVE_MOUNT_F_EMPTY_PATH: libc::c_int = 0x04;
const AT_EMPTY_PATH: libc::c_int = 0x1000;

// UNIT_BOUNDARY_DESCRIPTION: mount_setattr(2)'s argument, which libc does not export. The id set and the user namespace are the two fields a mapping uses; the mount keeps its flags, so the view is read-only as the image mount is.
#[repr(C)]
struct MountAttr {
    attr_set: u64,
    attr_clr: u64,
    propagation: u64,
    userns_fd: u64,
}

// UNIT_BOUNDARY_DESCRIPTION: a child that has unshared a user namespace with one id, kept only until the mount that reads through it has its mapping: `fork` is the one way into a namespace, and the mapping must be written by a process that still holds CAP_SETUID over the id, which after the unshare only the parent does. The child makes no call that a fork may not, and a signal this process blocked is no obstacle to the SIGKILL that ends it. The mapping outlives the child: the mount holds its own reference to the namespace.
fn one_owner_namespace(owner: (u32, u32)) -> io::Result<(OwnedFd, Child)> {
    let mut ready = [0; 2];
    // SAFETY: pipe2 writes two descriptors into the array, which holds exactly two, and reads nothing else.
    if unsafe { libc::pipe2(ready.as_mut_ptr(), libc::O_CLOEXEC) } != 0 {
        return Err(io::Error::last_os_error());
    }
    // SAFETY: fork takes no arguments; the child below only unshares, writes to its own pipe and sleeps.
    let pid = unsafe { libc::fork() };
    if pid < 0 {
        let e = io::Error::last_os_error();
        // SAFETY: both descriptors are this process's own and are closed once.
        unsafe {
            libc::close(ready[0]);
            libc::close(ready[1]);
        }
        return Err(e);
    }
    if pid == 0 {
        // SAFETY: the child closes its parent's end and writes one byte to its own; nothing outlives the call.
        unsafe {
            libc::close(ready[0]);
            if libc::unshare(libc::CLONE_NEWUSER) == 0 {
                libc::write(ready[1], b"1".as_ptr().cast(), 1);
            }
            libc::close(ready[1]);
            loop {
                libc::pause();
            }
        }
    }
    let child = Child(pid);
    // SAFETY: the parent keeps the read end, which it closes once.
    unsafe { libc::close(ready[1]) };
    let mut unshared = 0u8;
    // SAFETY: the read end is closed below, the buffer is one byte, and the child writes at most one.
    let read = unsafe { libc::read(ready[0], (&mut unshared as *mut u8).cast(), 1) };
    // SAFETY: the same read end, closed once.
    unsafe { libc::close(ready[0]) };
    if read != 1 {
        return Err(io::Error::other(
            "the guest could not create the namespace that reads the image's files as root's",
        ));
    }
    let proc = |file: &str| format!("/proc/{pid}/{file}");
    fs::write(proc("setgroups"), b"deny")?;
    fs::write(proc("uid_map"), format!("{} 0 1\n", owner.0))?;
    fs::write(proc("gid_map"), format!("{} 0 1\n", owner.1))?;
    let userns = File::open(proc("ns/user"))?;
    Ok((userns.into(), child))
}

// UNIT_BOUNDARY_DESCRIPTION: the child a mapping was read from, ended and reaped when the mapping is no longer needed. A child of the guest's init is nobody's to reap but this process, and one left alive would hold the namespace open for the machine's whole life.
struct Child(libc::pid_t);

impl Drop for Child {
    fn drop(&mut self) {
        // SAFETY: the pid is this process's own child and nothing else waits for it; kill and waitpid read no memory.
        unsafe {
            libc::kill(self.0, libc::SIGKILL);
            libc::waitpid(self.0, std::ptr::null_mut(), 0);
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a detached copy of a mount, which is the only kind a mapping may be set on: the image mount itself stays where the VMM put it, and the overlay reads the copy.
fn cloned_mount(path: &Path) -> io::Result<OwnedFd> {
    let path = cstring(path.as_os_str())?;
    // SAFETY: `path` is NUL-terminated and outlives the call, and the call returns a descriptor this process owns and closes once.
    let fd = unsafe {
        libc::syscall(
            libc::SYS_open_tree,
            libc::AT_FDCWD,
            path.as_ptr(),
            OPEN_TREE_CLONE,
        )
    };
    succeeded(fd >= 0)?;
    // SAFETY: the call returned a live descriptor and nothing else holds it.
    Ok(unsafe { OwnedFd::from_raw_fd(fd as libc::c_int) })
}

// UNIT_BOUNDARY_DESCRIPTION: gives a detached mount `userns` as its idmap, so the ids the filesystem holds are read through the one mapping it names.
fn set_idmap(mount: &OwnedFd, userns: &OwnedFd) -> io::Result<()> {
    let attr = MountAttr {
        attr_set: MOUNT_ATTR_IDMAP,
        attr_clr: 0,
        propagation: 0,
        userns_fd: userns.as_raw_fd() as u64,
    };
    // SAFETY: the descriptor names the detached mount, the path is an empty NUL-terminated string with AT_EMPTY_PATH, and `attr` is a live struct of exactly the size given.
    let rc = unsafe {
        libc::syscall(
            libc::SYS_mount_setattr,
            mount.as_raw_fd(),
            c"".as_ptr(),
            AT_EMPTY_PATH,
            &attr as *const MountAttr,
            std::mem::size_of::<MountAttr>(),
        )
    };
    succeeded(rc == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: attaches a detached mount at `target`, which the guest then reads through it.
fn move_mount(tree: &OwnedFd, target: &Path) -> io::Result<()> {
    let target = cstring(target.as_os_str())?;
    // SAFETY: the descriptor names the detached mount, the source path is an empty NUL-terminated string with MOVE_MOUNT_F_EMPTY_PATH, and `target` is NUL-terminated and outlives the call.
    let rc = unsafe {
        libc::syscall(
            libc::SYS_move_mount,
            tree.as_raw_fd(),
            c"".as_ptr(),
            libc::AT_FDCWD,
            target.as_ptr(),
            MOVE_MOUNT_F_EMPTY_PATH,
        )
    };
    succeeded(rc == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: the mounts the image's root gets from the VM before the pivot. Each mount point is made in the new root, which is the overlay's upper layer, so an image that lacks one still gets it.
fn vm_mounts(root: &Path, disk: &Path, machine: &vm::Machine) -> io::Result<()> {
    let at = |path: &str| root.join(path.trim_start_matches('/'));
    let point = |target: &Path| -> io::Result<()> {
        mkdir_all(target)
            .map_err(|e| io::Error::new(e.kind(), format!("creating {}: {e}", target.display())))
    };
    for kernel in ["/dev", "/proc", "/sys"] {
        point(&at(kernel))?;
        mount(Path::new(kernel), &at(kernel), libc::MS_MOVE).map_err(|e| {
            io::Error::new(
                e.kind(),
                format!("moving {kernel} into the platform's root: {e}"),
            )
        })?;
    }
    point(&at("/run"))?;
    vm::mount_typed(
        "tmpfs",
        &at("/run"),
        "tmpfs",
        libc::MS_NOSUID | libc::MS_NODEV,
        "mode=0755",
    )
    .map_err(|e| io::Error::new(e.kind(), format!("mounting /run: {e}")))?;
    point(&at("/run/lock"))?;
    point(&at("/dev/mqueue"))?;
    if let Err(e) = vm::mount_typed("mqueue", &at("/dev/mqueue"), "mqueue", 0, "") {
        logf!("WARNING: mounting /dev/mqueue ({e}); POSIX message queues are unavailable");
    }
    for (staged, target) in &machine.shares {
        let to = root.join(target.strip_prefix("/").unwrap_or(target));
        point(&to)?;
        mount(staged, &to, libc::MS_MOVE).map_err(|e| {
            io::Error::new(
                e.kind(),
                format!(
                    "moving the share for {} into the platform's root: {e}",
                    target.display()
                ),
            )
        })?;
    }
    let disk_path = at(guest::DISK_PATH);
    point(&disk_path)?;
    mount(disk, &disk_path, libc::MS_BIND).map_err(|e| {
        io::Error::new(
            e.kind(),
            format!("binding the storage disk into the platform's root: {e}"),
        )
    })
}

// UNIT_BOUNDARY_DESCRIPTION: one root-generation record, the runner's in the share or the disk's beside the root, as its one line. The line is the key an image declares for its root generation, else the image's own identity: it names the root the boot may keep, not the image that wrote it. A record that is absent or empty names no generation. One that cannot be read, or holds bytes that are not text, is an error and not a record of nothing: the caller has no proof the generation changed, and must not discard a root on no proof.
fn image_record(path: &Path) -> io::Result<Option<String>> {
    let text = match fs::read_to_string(path) {
        Ok(text) => text,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(None),
        Err(e) => {
            return Err(io::Error::new(
                e.kind(),
                format!("reading the image record at {}: {e}", path.display()),
            ))
        }
    };
    let line = text.trim();
    Ok((!line.is_empty()).then(|| line.to_string()))
}

// UNIT_BOUNDARY_DESCRIPTION: why this boot starts from an empty upper layer, or nothing when it keeps the last one. A root is kept only when the runner names the generation of this boot and the disk records that same generation for the root. A share that names none is from a runner that does not write the record; a disk that records none is new, from the layout that emptied the root on every boot, or was cut short while its root was cleared. Either way nothing says the root came from this image, so it is not kept.
fn fresh_reason(booting: Option<&str>, recorded: Option<&str>) -> Option<&'static str> {
    match (booting, recorded) {
        (None, _) => Some("the runner names no image for this boot"),
        (Some(_), None) => Some("the disk records no image for its last root"),
        (Some(booting), Some(recorded)) if booting != recorded => Some(
            "the image changed since the last boot, which is normal after the agent's image was updated",
        ),
        _ => None,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: smolvm starts this process in the image's WORKDIR, and the image's command counts on that: `node dist/main.js` under WORKDIR /app names a file that exists only relative to /app. pivot_root leaves the process in a directory of the old root, so fresh_root has to enter the new root's "/", and nothing else would ever leave it — so the directory saved before the pivot is entered again here. The path is absolute, and the platform root's merged view carries the whole image tree, so it resolves to the same directory of the same image. It is entered only once every mount is in place: a WORKDIR under HOME entered before the home is mounted is the image's copy, which the mount then hides, and the entrypoint would work in a directory nothing keeps. One the platform's root somehow lacks is a warning and a start at "/", not a failed boot: the entrypoint may not need it at all.
fn enter_workdir(saved: &Path) {
    if let Err(e) = std::env::set_current_dir(saved) {
        logf!(
            "WARNING: the image's working directory {} is not in the platform's root ({e}); its entrypoint starts at /",
            saved.display()
        );
    }
}

// UNIT_BOUNDARY_DESCRIPTION: where pivot_root puts the root the image came up on, inside the platform's. It is detached and removed before the image runs; a kept root may still hold it from a boot cut short, and it is used again.
const OLD_ROOT: &str = ".platform-old-root";

// UNIT_BOUNDARY_DESCRIPTION: the overlay features off, so a kept upper layer may sit over a lower that changed while it was not mounted, which is every new image of the root's generation. With them on, overlayfs records each copied-up directory's origin in the lower and verifies it at the next mount: the smolvm guest's kernel then refuses a fresh mount with a stale file handle, or, over platform-init's root, hides a new image's files under every directory the agent ever wrote into — a later image's baked tools vanished under a `mise use` this way. The kernel documents changing the lower between mounts as safe only with these off.
const LOWER_MAY_CHANGE: &str = ",index=off,redirect_dir=off,metacopy=off,xino=off,uuid=off";

const KEPT: &str = "kept";
const WORK: &str = "work";
const DISCARDED_LAYERS: [&str; 2] = [KEPT, WORK];

#[derive(Debug, PartialEq, Eq)]
struct RootGeneration {
    booting: Option<String>,
    fresh: Option<&'static str>,
}

// UNIT_BOUNDARY_DESCRIPTION: the platform root's layers. The lower layer is the image tree the VMM shares, read-only. The upper and work layers are on the disk and not in memory, so an agent that writes a lot outside HOME fills its disk and not its RAM. The kept upper layer and the record of the image that wrote it share a directory of their own, `kept`.
struct FreshRoot {
    store: PathBuf,
    kept: PathBuf,
    upper: PathBuf,
    image: PathBuf,
    work: PathBuf,
    merged: PathBuf,
}

impl FreshRoot {
    fn on(disk: &Path) -> Self {
        let store = guest::system_store(disk, guest::ROOTFS_DIR);
        FreshRoot {
            kept: store.join(KEPT),
            upper: store.join(KEPT).join("upper"),
            image: store.join(KEPT).join("image"),
            work: store.join(WORK),
            merged: store.join("merged"),
            store,
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: reads both root-generation records, the runner's from the share and the disk's from beside the kept root, and returns the verdict (fresh_reason) beside the generation the runner names without modifying logs, the layout marker, or root layers. A record that cannot be read fails here, before the boot rotates logs, writes the layout marker, or moves any layer.
    fn check_generation(&self, booting: &Path) -> io::Result<RootGeneration> {
        let booting = image_record(booting)?;
        let recorded = image_record(&self.image)?;
        let fresh = fresh_reason(booting.as_deref(), recorded.as_deref());
        Ok(RootGeneration { booting, fresh })
    }

    // UNIT_BOUNDARY_DESCRIPTION: empties the work layer, and with `fresh` the kept upper and its image record together, so a boot cut short leaves no record and the next boot is fresh too. Each is renamed aside, which is one step however many files it holds; only a rename that fails deletes in place.
    fn clear(&self, fresh: bool, stamp: u64) -> io::Result<()> {
        let mut cleared = vec![&self.work];
        if fresh {
            cleared.push(&self.kept);
        }
        for dir in cleared {
            discard(dir, stamp)
                .map(drop)
                .or_else(|_| remove_all(dir))
                .map_err(|e| io::Error::other(format!("clearing {}: {e}", dir.display())))?;
        }
        Ok(())
    }

    // UNIT_BOUNDARY_DESCRIPTION: gives the root an empty /tmp and /var/tmp for this boot, as plain directories of its upper layer: what the last boot left there is moved aside into the store, out of the root, and deleted in the background with the other discarded layers, and each comes back empty, root's, with its mode, and opaque, so it starts empty whatever the image ships there. A parent the upper layer lacks takes the image's owner and mode, which is what the root shows for it.
    fn fresh_scratch(&self, lower: &Path, stamp: u64) -> io::Result<()> {
        for (dir, mode) in SCRATCH_DIRS {
            let relative = dir.trim_start_matches('/');
            let path = self.upper.join(relative);
            if fs::symlink_metadata(&path).is_ok() {
                let aside = self
                    .store
                    .join(format!("{}{DISCARDED_INFIX}{stamp}", scratch_name(dir)));
                fs::rename(&path, &aside).map_err(|e| {
                    io::Error::new(e.kind(), format!("moving the last boot's {dir} aside: {e}"))
                })?;
            }
            if let Some(parent) = Path::new(relative)
                .parent()
                .filter(|p| !p.as_os_str().is_empty())
            {
                let upper_parent = self.upper.join(parent);
                if fs::symlink_metadata(&upper_parent).is_err() {
                    mkdir_all(&upper_parent)?;
                    if let Ok(image) = fs::metadata(lower.join(parent)) {
                        std::os::unix::fs::chown(
                            &upper_parent,
                            Some(image.uid()),
                            Some(image.gid()),
                        )?;
                        fs::set_permissions(
                            &upper_parent,
                            fs::Permissions::from_mode(image.mode() & 0o7777),
                        )?;
                    }
                }
            }
            DirBuilder::new().mode(0o700).create(&path)?;
            std::os::unix::fs::chown(&path, Some(0), Some(0))?;
            fs::set_permissions(&path, fs::Permissions::from_mode(mode))?;
            let at = cstring(path.as_os_str())?;
            // SAFETY: `at` and the attribute's name are NUL-terminated, and the value is readable for its length; all outlive the call.
            let set = unsafe {
                libc::setxattr(
                    at.as_ptr(),
                    c"trusted.overlay.opaque".as_ptr(),
                    b"y".as_ptr().cast(),
                    1,
                    0,
                )
            };
            succeeded(set == 0)
                .map_err(|e| io::Error::new(e.kind(), format!("making {dir} start empty: {e}")))?;
        }
        Ok(())
    }

    // UNIT_BOUNDARY_DESCRIPTION: deletes the layers fresh_root moved aside, in the background. A kept upper can hold millions of files, which would hold up the boot for minutes. leave_disk detaches the disk's root before the delete is done, so the store is reached through a descriptor opened now.
    fn purge_discarded(&self) {
        match File::open(&self.store) {
            Err(e) => logf!("WARNING: opening the root's store ({e}); the old root's layers stay on the disk until a later boot"),
            Ok(store) => {
                std::thread::spawn(move || {
                    let store = PathBuf::from(format!("/proc/self/fd/{}", store.as_raw_fd()));
                    purge_discarded(&store, &DISCARDED_LAYERS);
                    purge_discarded(&store, &scratch_layers());
                });
            }
        }
    }

    fn options(&self, lowers: &[&Path]) -> io::Result<CString> {
        for dir in lowers
            .iter()
            .copied()
            .chain([self.upper.as_path(), self.work.as_path()])
        {
            if dir
                .as_os_str()
                .as_bytes()
                .iter()
                .any(|b| b",:\\".contains(b))
            {
                return Err(io::Error::new(
                    io::ErrorKind::InvalidInput,
                    format!("{} cannot be named in overlay options", dir.display()),
                ));
            }
        }
        let mut options = OsString::from("lowerdir=");
        options.push(
            lowers
                .iter()
                .map(|dir| dir.as_os_str())
                .collect::<Vec<_>>()
                .join(OsStr::new(":")),
        );
        options.push(",upperdir=");
        options.push(&self.upper);
        options.push(",workdir=");
        options.push(&self.work);
        options.push(LOWER_MAY_CHANGE);
        cstring(&options)
    }

    fn mount(&self, lowers: &[&Path]) -> io::Result<()> {
        let options = self.options(lowers)?;
        let target = cstring(self.merged.as_os_str())?;
        // SAFETY: the source, target, type and options are NUL-terminated strings that outlive the call, and overlayfs reads its options as a string.
        let rc = unsafe {
            libc::mount(
                c"overlay".as_ptr(),
                target.as_ptr(),
                c"overlay".as_ptr(),
                0,
                options.as_ptr().cast(),
            )
        };
        succeeded(rc == 0)
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a layer of this boot alone, over the image, holding the image's /etc/passwd with `agent` as uid 0: SSH logins come as `agent`, and on a machine the harness runs as root. A layer rather than a write keeps the entry out of the kept upper, so the next image's /etc/passwd shows through, and the file is an ordinary one of the root, which useradd copies up as it replaces it. The layer's /etc and passwd take the image's owners and modes, which the root shows for them. An image whose /etc/passwd names `agent` already gets that entry as uid 0 with the agent's home, keeping its shell; an image without /etc/passwd gets no layer.
fn accounts_layer(image: &Path, layer: &Path) -> io::Result<bool> {
    let image_passwd = image.join("etc/passwd");
    let Some(passwd) = fs::read_to_string(&image_passwd)
        .ok()
        .and_then(|text| accounts_passwd(&text))
    else {
        return Ok(false);
    };
    let etc = layer.join("etc");
    mkdir_all(&etc)?;
    fs::write(etc.join("passwd"), passwd)?;
    for (from, to) in [(image_passwd, etc.join("passwd")), (image.join("etc"), etc)] {
        let meta = fs::metadata(&from)?;
        std::os::unix::fs::chown(&to, Some(meta.uid()), Some(meta.gid()))?;
        fs::set_permissions(&to, fs::Permissions::from_mode(meta.mode() & 0o7777))?;
    }
    Ok(true)
}

// UNIT_BOUNDARY_DESCRIPTION: the image's /etc/passwd with `agent` at its end as uid 0, with HOME as its home and root's shell, or the image's own `agent` entry rewritten to uid and gid 0 with HOME as its home, keeping its shell.
fn accounts_passwd(image: &str) -> Option<String> {
    if image.lines().any(|line| line.starts_with("agent:")) {
        return Some(
            image
                .split_inclusive('\n')
                .map(|line| match line.strip_prefix("agent:") {
                    Some(rest) => {
                        let fields: Vec<&str> = rest.splitn(6, ':').collect();
                        match fields.as_slice() {
                            [password, _, _, gecos, _, shell] => format!(
                                "agent:{password}:0:0:{gecos}:{}:{shell}",
                                guest::AGENT_HOME
                            ),
                            _ => line.to_string(),
                        }
                    }
                    None => line.to_string(),
                })
                .collect(),
        );
    }
    let shell = image
        .lines()
        .find(|line| line.starts_with("root:"))
        .and_then(|line| line.rsplit(':').next())
        .filter(|shell| !shell.is_empty())
        .unwrap_or("/bin/sh");
    let mut passwd = image.to_string();
    if !passwd.is_empty() && !passwd.ends_with('\n') {
        passwd.push('\n');
    }
    passwd.push_str(&format!(
        "agent:x:0:0:Agent User:{}:{shell}\n",
        guest::AGENT_HOME
    ));
    Some(passwd)
}

fn pivot_root(new_root: &Path, put_old: &Path) -> io::Result<()> {
    let new_root = cstring(new_root.as_os_str())?;
    let put_old = cstring(put_old.as_os_str())?;
    // SAFETY: both paths are NUL-terminated strings that outlive the call, and pivot_root(2) takes exactly these two.
    succeeded(
        unsafe { libc::syscall(libc::SYS_pivot_root, new_root.as_ptr(), put_old.as_ptr()) } == 0,
    )
}

fn unmount_detached(target: &Path) -> io::Result<()> {
    let target = cstring(target.as_os_str())?;
    // SAFETY: the target is a NUL-terminated string that outlives the call.
    succeeded(unsafe { libc::umount2(target.as_ptr(), libc::MNT_DETACH) } == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: rotates the previous boot's log aside and opens a fresh bounded log file on the disk. Each boot starts a fresh file and moves the one before it aside, so the history is one boot deep: enough that a machine which died still explains itself on the boot after.
fn rotate_boot_log(root: &Path) -> Option<CappedLog> {
    let dir = guest::system_store(root, "log");
    if let Err(e) = mkdir_all(&dir) {
        logf!("WARNING: no boot log directory ({e}); this machine's output stays discarded");
        return None;
    }
    let path = dir.join(BOOT_LOG_NAME);
    let previous = with_suffix(&path, ".prev");
    if let Err(e) = fs::rename(&path, &previous) {
        if e.kind() != io::ErrorKind::NotFound {
            logf!("WARNING: rotating the boot log ({e})");
        }
    }
    let _ = fs::remove_file(with_suffix(&path, ROTATED_SUFFIX));
    keep_tail(&previous, BOOT_LOG_CAP);

    match CappedLog::open(&path, BOOT_LOG_CAP) {
        Ok(log) => Some(log),
        Err(e) => {
            logf!("WARNING: opening the boot log ({e}); this machine's output stays discarded");
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a machine's console goes nowhere — stdout and stderr in the guest are both /dev/null — so without this a guest that dies explains itself to nobody. Pointing both at a pipe drained by a thread of this process puts the whole boot in the bounded log on disk, so an agent that logs without pause cannot fill its disk.
fn attach_boot_log(log: CappedLog) {
    let mut ends = [0; 2];
    // SAFETY: pipe2 writes two descriptors into the array it is given, which holds exactly two.
    if unsafe { libc::pipe2(ends.as_mut_ptr(), libc::O_CLOEXEC) } < 0 {
        let e = io::Error::last_os_error();
        logf!("WARNING: no pipe for the boot log ({e}); this machine's output stays discarded");
        return;
    }
    let [read, write] = ends;
    for fd in [libc::STDOUT_FILENO, libc::STDERR_FILENO] {
        // SAFETY: dup3 reads no memory, and the pipe end it duplicates is open until it is closed below.
        if unsafe { libc::dup3(write, fd, 0) } < 0 {
            let e = io::Error::last_os_error();
            logf!("WARNING: redirecting fd {fd} to the boot log ({e})");
        }
    }
    // SAFETY: `write` is this function's own descriptor, and stdout and stderr hold duplicates of it.
    unsafe { libc::close(write) };
    // SAFETY: `read` was just returned by pipe2 and nothing else owns it.
    let source = unsafe { <File as std::os::fd::FromRawFd>::from_raw_fd(read) };
    let (done, finished) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        log.drain(source);
        let _ = done.send(());
    });
    if let Ok(mut logger) = LOGGER.lock() {
        *logger = Some(finished);
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how the exit path learns that the thread writing the boot log has written everything. The thread ends when the pipe has no writer left, and it says so on this channel.
static LOGGER: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>> =
    std::sync::Mutex::new(None);

// UNIT_BOUNDARY_DESCRIPTION: how long the exit path waits for the boot log to be written. A process this one did not end may still hold the pipe, and the log is not worth a machine that never exits.
const LOG_FLUSH_WAIT: std::time::Duration = std::time::Duration::from_secs(2);

// UNIT_BOUNDARY_DESCRIPTION: stdout and stderr are pointed away from the pipe, so its last writer is gone and the thread writing the log drains it and ends.
fn close_boot_log() {
    let Some(finished) = LOGGER.lock().ok().and_then(|mut logger| logger.take()) else {
        return;
    };
    if let Ok(null) = OpenOptions::new().write(true).open("/dev/null") {
        for fd in [libc::STDOUT_FILENO, libc::STDERR_FILENO] {
            // SAFETY: dup3 reads no memory, and /dev/null stays open until the end of this function.
            unsafe { libc::dup3(null.as_raw_fd(), fd, 0) };
        }
    }
    let _ = finished.recv_timeout(LOG_FLUSH_WAIT);
}

// UNIT_BOUNDARY_DESCRIPTION: the boot log of the running boot, bounded. When the next write would take the file past the cap, the file is moved aside to the rotated name, over the one moved there before, and a new file is started. So the boot keeps at most twice the cap on the disk, and always its most recent output. A write the disk refuses is dropped: the pipe must keep draining, or every process writing to it would block.
const ROTATED_SUFFIX: &str = ".1";

struct CappedLog {
    path: PathBuf,
    cap: u64,
    file: Option<File>,
    written: u64,
}

impl CappedLog {
    fn open(path: &Path, cap: u64) -> io::Result<Self> {
        let file = Self::create(path)?;
        let written = file.metadata()?.len();
        Ok(CappedLog {
            path: path.to_path_buf(),
            cap,
            file: Some(file),
            written,
        })
    }

    fn create(path: &Path) -> io::Result<File> {
        OpenOptions::new()
            .create(true)
            .append(true)
            .mode(0o644)
            .open(path)
    }

    fn write(&mut self, chunk: &[u8]) {
        let length = u64::try_from(chunk.len()).unwrap_or(u64::MAX);
        if self.written > 0 && self.written.saturating_add(length) > self.cap {
            self.file = None;
            let _ = fs::rename(&self.path, with_suffix(&self.path, ROTATED_SUFFIX));
            self.file = Self::create(&self.path).ok();
            self.written = 0;
        }
        if self.file.is_none() {
            self.file = Self::create(&self.path).ok();
        }
        if let Some(file) = self.file.as_mut() {
            if file.write_all(chunk).is_ok() {
                self.written = self.written.saturating_add(length);
            }
        }
    }

    fn drain(mut self, mut source: impl io::Read) {
        let mut buffer = vec![0; 64 << 10];
        loop {
            match source.read(&mut buffer) {
                Ok(0) => return,
                Ok(n) => self.write(&buffer[..n]),
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(_) => return,
            }
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a failure shows at the end of a log, so a cap has to trim the start and never the whole file.
fn keep_tail(path: &Path, limit: u64) {
    let Ok(info) = fs::metadata(path) else {
        return;
    };
    if info.len() <= limit {
        return;
    }
    let Ok(mut source) = File::open(path) else {
        return;
    };
    if source.seek(SeekFrom::Start(info.len() - limit)).is_err() {
        return;
    }
    let trimmed = with_suffix(path, ".trim");
    let Ok(mut destination) = File::create(&trimmed) else {
        return;
    };
    let copied = io::copy(&mut source, &mut destination);
    let closed = close(destination);
    if copied.is_err() || closed.is_err() || fs::rename(&trimmed, path).is_err() {
        let _ = fs::remove_file(&trimmed);
    }
}

// UNIT_BOUNDARY_DESCRIPTION: where the guest reads its boot log: this boot's and the one before, read-only. The log lives in the platform's part of the disk, which is detached once the boot is through with it (leave_disk), and the host never reads the disk, so without this bind the log, which holds the harness's output, is readable by no one. Read-only, so nothing in the guest can rewrite what the platform recorded.
const BOOT_LOG_VIEW: &str = "/var/log/platform";

fn show_boot_log(root: &Path) {
    let target = Path::new(BOOT_LOG_VIEW);
    if let Err(e) =
        mkdir_all(target).and_then(|()| bind_read_only(&guest::system_store(root, "log"), target))
    {
        logf!("WARNING: showing the boot log at {BOOT_LOG_VIEW} ({e}); it is still written to the disk");
    }
}

// UNIT_BOUNDARY_DESCRIPTION: an install whose gateway intercepts nothing mounts no CA, and every host then serves a certificate the public roots already cover — so a missing share is silence rather than a warning.
fn bind_ca() {
    let share = Path::new(guest::SHARE_CA_DIR);
    let guest_dir = Path::new(guest::GUEST_CA_DIR);
    if fs::metadata(share).is_err() {
        return;
    }
    if let Err(e) = mkdir_all(guest_dir) {
        logf!(
            "WARNING: creating {} ({e}); intercepted hosts may fail TLS",
            guest_dir.display()
        );
        return;
    }
    if let Err(e) = bind_read_only(share, guest_dir) {
        logf!(
            "WARNING: binding the CA to {} ({e}); intercepted hosts may fail TLS",
            guest_dir.display()
        );
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the folders that only ever hold temporary files or caches. The system ones are plain directories of the root's upper layer on the disk, empty on every boot, owned by root with the mode the image expects of them (FreshRoot::fresh_scratch), so they are bounded by the disk and not by the guest's memory, and nothing under them is the image's own. /var/cache is not one of them: an image ships its font, package and linker caches there, and emptying it had every boot rebuild them, so it is part of the kept root, which lasts as long as the image's root generation. In the agent's home, npm's cache directory and the XDG cache directory are ordinary directories of the home and last as it does. evict_scratch deletes from all of them when the disk runs short.
const SCRATCH_DIRS: [(&str, u32); 2] = [("/tmp", 0o1777), ("/var/tmp", 0o1777)];
const HOME_CACHES: [&str; 2] = [".cache", ".npm"];

fn out_of_room(e: &io::Error) -> bool {
    matches!(e.raw_os_error(), Some(libc::ENOSPC | libc::EDQUOT))
        || e.kind() == io::ErrorKind::StorageFull
}

// UNIT_BOUNDARY_DESCRIPTION: what a boot that found the disk full deletes at once, before the step that failed is tried again: the root layers and scratch folders earlier boots moved aside, which are otherwise deleted in the background only after a boot that succeeded, and the last boot's /tmp and /var/tmp, which this boot would empty anyway. A disk with no inode left cannot even create the empty work layer the boot needs, so without this the agent never boots again although its home is intact. Nothing of the home or the kept root is touched.
fn free_room_for_boot(disk: &Path) {
    let layers = FreshRoot::on(disk);
    purge_discarded(&layers.store, &DISCARDED_LAYERS);
    purge_discarded(&layers.store, &scratch_layers());
    for (dir, _) in SCRATCH_DIRS {
        let _ = remove_all(&layers.upper.join(dir.trim_start_matches('/')));
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the names /tmp and /var/tmp are moved aside under in the root's store (FreshRoot::fresh_scratch).
fn scratch_layers() -> Vec<String> {
    SCRATCH_DIRS.map(|(dir, _)| scratch_name(dir)).to_vec()
}

fn scratch_name(dir: &str) -> String {
    dir.trim_start_matches('/').replace('/', "-")
}

// UNIT_BOUNDARY_DESCRIPTION: the name a discarded folder is moved to, beside itself, so the move is a rename on the same disk however many files it holds. The background delete finds discarded folders by this name, so one a stop cut short is deleted on the next boot. It is the agent image entrypoint's own pattern for its discarded caches.
const DISCARDED_INFIX: &str = ".discarded.";

// UNIT_BOUNDARY_DESCRIPTION: makes a path ready to start empty: nothing there, or an empty directory, is left as it is. Anything else is renamed aside and its new name returned. The rename never follows a symlink.
fn discard(path: &Path, stamp: u64) -> io::Result<Option<PathBuf>> {
    match fs::symlink_metadata(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
        Ok(info) if info.is_dir() && fs::read_dir(path)?.next().is_none() => Ok(None),
        Ok(_) => {
            let aside = with_suffix(path, &format!("{DISCARDED_INFIX}{stamp}"));
            fs::rename(path, &aside)?;
            Ok(Some(aside))
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: deletes the entries of `dir` that discard moved aside from one of `names`, by this boot or an earlier one. Only those names are touched, so nothing else in the directory is. A delete that fails is left for the next boot.
fn purge_discarded(dir: &Path, names: &[impl AsRef<str>]) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let name = entry.file_name();
        let name = name.to_string_lossy();
        if names
            .iter()
            .any(|kept| name.starts_with(&format!("{}{DISCARDED_INFIX}", kept.as_ref())))
        {
            let _ = remove_all(&entry.path());
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: scratch on the disk shares it with the agent's home, so a tool that fills a home cache could leave the agent no room for its work. Every EVICT_INTERVAL, while the disk has less than EVICT_BELOW_PERCENT of it free, those folders lose whole entries, until EVICT_UNTIL_PERCENT is free or nothing is left EVICT_AGES allows. Only the folders a specification defines as caches are served — the home's XDG cache directory and npm's cache (HOME_CACHES) — and no other: /tmp and /var/tmp hold whatever the agent put there on purpose, and a pass cannot tell a tree it may delete from working state a tool is about to reuse. A directory's identity, its mark file, its times and the locks and descriptors on it are all things a tool can change under a running pass — a directory can be renamed, have its tag removed and be written into between the check and the delete — so no protocol short of the tool's cooperation makes an arbitrary temporary directory safe to delete. What is left is the scope the specification gives: an entry of a cache folder is a cache by construction, and the tool that writes there writes caches. Within that scope an entry is one name directly in a cache folder, such as ~/.cache/go-build, and it goes whole or not at all: a tool that loses some of its cache's files and keeps the rest sees a half cache that looks complete, and fails on it with an error that says nothing about the disk. An entry counts as used at the newest modification or change time anywhere in it — a write moves those, and a read moves none of them on this guest, which mounts the disk noatime under a root whose overlayfs keeps its own gate, so a read is no clock here — and while any process holds a file in it open or sits in it (in_use), matched by device and inode, since a name through another mount is the same file. Each entry is opened where it stands before it is deleted and everything the delete rests on is read through that descriptor (open_authorized), with what processes hold read anew, and the delete then goes through the same descriptor (remove_authorized), whole. A request from the runner that the owner's claim is short (ClaimRequest) is served once, with one pass that stops at the bytes the runner asked this machine for and evicts nothing used within CLAIM_EVICT_AGE: the claim is mostly the agents' homes, which no eviction touches, so a claim that stays short would otherwise give every cache a ten-minute life with nothing gained. The shortage a pass was started for is read again before every entry it deletes (pass_stands), so a grant that comes back, or a claim the runner no longer calls short, ends a pass its absence started, and the levels a pass is judged by come from one state (pressure), so a grant and the guard's blocks it credits are never read from two different moments. A grant that is spent serves one pass per CLAIM_EVICT_AGE, the age its pass spares (pool_guard::eviction_pass). The disk is a sparse file on that claim, and the guest agent's trim hands what this frees back to it. Each eviction goes to the console, so the host sees why a cache vanished. A deleted file that is still open frees its space only when it is closed. A guest a grant holds back is not judged by this share at all but by the room its guard leaves it (POOL_GUARD_KEEP), so the pass that gives an agent down to its floor room again is the grant's own, run once per CLAIM_EVICT_AGE (pool_guard::eviction_pass).

struct ScratchEntry {
    root: File,
    name: OsString,
    shown: PathBuf,
    used: u64,
    bytes: u64,
    age: u64,
    disk: Option<u64>,
    mount: u64,
}

// UNIT_BOUNDARY_DESCRIPTION: a scratch folder opened for one pass. The pass names everything in it through `dir`'s descriptor and never by `shown`, so a folder swapped for a symlink after it was opened is not followed either. `mount` is the id of the mount it is on: nothing on another mount is scratch.
struct ScratchRoot {
    dir: File,
    shown: PathBuf,
    mount: u64,
    dev: Option<u64>,
}

const EVICT_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);

// UNIT_BOUNDARY_DESCRIPTION: the folders eviction serves, each with the mount it is on at boot, before the agent runs: only the home's XDG cache directory (user-specific, non-essential, regenerable data) and npm's documented cache folder, which are caches by specification and hold nothing the agent wrote on purpose. /tmp and /var/tmp are served by none: whatever an agent puts there it put there on purpose, and no descriptor, mark, timestamp or lock it can change under a running pass tells a cache a tool declared replaceable from work it started writing a moment later, so nothing there is deleted on the platform's own judgment. A folder whose mount cannot be read is not served.
fn scratch_folders(home: &Path) -> Vec<(PathBuf, u64)> {
    HOME_CACHES
        .iter()
        .map(|name| home.join(name))
        .filter_map(|dir| {
            match statx(libc::AT_FDCWD, &dir)
                .or_else(|_| statx(libc::AT_FDCWD, dir.parent().unwrap_or(&dir)))
            {
                Ok(info) => Some((dir, info.stx_mnt_id)),
                Err(e) => {
                    logf!("WARNING: reading the mount of {} ({e}); it is not evicted when the disk runs short", dir.display());
                    None
                }
            }
        })
        .collect()
}

// UNIT_BOUNDARY_DESCRIPTION: whether `dir` is on overlayfs, as /tmp and /var/tmp are on the platform's root. overlayfs gives its directories a device of its own but shows each file with its upper layer's, so a device check would reject every file there; the mount id is the boundary instead.
fn on_overlay(dir: &File) -> bool {
    const OVERLAYFS_SUPER_MAGIC: i64 = 0x794C_7630;
    // SAFETY: a zeroed statfs is a valid value for the kernel to fill, and `dir` keeps its descriptor open for the call.
    let mut info: libc::statfs = unsafe { std::mem::zeroed() };
    unsafe {
        libc::fstatfs(dir.as_raw_fd(), &mut info) == 0
            && info.f_type as i64 == OVERLAYFS_SUPER_MAGIC
    }
}

// UNIT_BOUNDARY_DESCRIPTION: opens the scratch folders for a pass, without following a symlink. A folder that is one, such as a ~/.cache an agent pointed at its work, is skipped, since what it points at is not scratch, and so is one that is no longer on the mount it had at boot, such as a work directory bound onto it. A missing folder is skipped quietly.
fn open_scratch_roots(dirs: &[(PathBuf, u64)]) -> Vec<ScratchRoot> {
    dirs.iter()
        .filter_map(|(shown, boot_mount)| {
            match OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW)
                .open(shown)
                .and_then(|dir| Ok((statx(dir.as_raw_fd(), Path::new(""))?, dir)))
            {
                Ok((info, _)) if info.stx_mnt_id != *boot_mount => {
                    logf!("WARNING: not evicting from {}, which is a mount it was not at boot: what is mounted there is not scratch", shown.display());
                    None
                }
                Ok((info, dir)) => Some(ScratchRoot {
                    dev: (!on_overlay(&dir))
                        .then(|| libc::makedev(info.stx_dev_major, info.stx_dev_minor)),
                    dir,
                    shown: shown.clone(),
                    mount: info.stx_mnt_id,
                }),
                Err(e) if e.kind() == io::ErrorKind::NotFound => None,
                Err(_) if fs::symlink_metadata(shown).is_ok_and(|info| info.is_symlink()) => {
                    logf!("WARNING: not evicting from {}, which is a symlink: what it points at is not scratch", shown.display());
                    None
                }
                Err(e) => {
                    logf!("WARNING: not evicting from {} ({e})", shown.display());
                    None
                }
            }
        })
        .collect()
}

fn evict_scratch(dirs: &[(PathBuf, u64)]) {
    let home = Path::new(guest::AGENT_HOME);
    let request_at = Path::new(guest::STORAGE_SHORT_PATH);
    let (mut stuck, mut served) = (false, None::<String>);
    let mut swept: Option<u64> = None;
    loop {
        std::thread::sleep(EVICT_INTERVAL);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |since| since.as_secs());
        let request = claim_request(request_at);
        if request.is_none() {
            served = None;
        }
        // UNIT_BOUNDARY_DESCRIPTION: a look whose guard state moved under it selects nothing: the next one, a minute later, reads it again.
        let Some(state) = pressure(home) else {
            continue;
        };
        let Some(pass) = eviction_pass(
            state.state.granted,
            state.state.room,
            state.share,
            request.as_ref(),
            served.as_deref(),
            swept,
            now,
        ) else {
            stuck = false;
            continue;
        };
        // UNIT_BOUNDARY_DESCRIPTION: the request this pass serves, by id, which every entry it reaches is held to: a request cleared or replaced while the pass runs is another request, and this one ends.
        let started = request.as_ref().map(|request| request.id.clone());
        let run = PassRun {
            started: started.as_deref(),
            served: served.as_deref(),
            swept_at: swept,
            now,
            freed: 0,
        };
        let (mut freed, mut deleted) = (0, Vec::new());
        let Some(locked) = locks_table() else {
            continue;
        };
        let Some(held) = in_use(Path::new("/proc")) else {
            logf!("WARNING: reading /proc; no scratch is evicted, since a file a tool has open could not be told apart");
            continue;
        };
        let roots = open_scratch_roots(dirs);
        for entry in scratch_entries(&roots, &locked, &held, now, pass.youngest) {
            if !entry_stands(&pass, home, request_at, PassRun { freed, ..run }) {
                break;
            }
            let (Some(locked), Some(held)) = (locks_table(), in_use(Path::new("/proc"))) else {
                logf!("WARNING: reading /proc; the rest of this pass's scratch is kept, since a file a tool has open or locked could not be told apart");
                break;
            };
            match evict(&entry, &locked, &held, now) {
                Ok(true) => {
                    freed += entry.bytes;
                    deleted.push(entry.shown.display().to_string());
                }
                Ok(false) => {}
                Err(e) => logf!("WARNING: evicting {} ({e})", entry.shown.display()),
            }
        }
        if let Some(request) = request.filter(|_| pass.kind == EvictionKind::Claim) {
            served = Some(request.id);
        }
        if pass.kind == EvictionKind::Grant {
            swept = Some(now);
        }
        if !deleted.is_empty() {
            announce(&format!(
                "the {} is short of room: deleted {freed} bytes of unused cache: {}",
                if pass.kind == EvictionKind::Claim {
                    "owner's storage"
                } else {
                    "disk"
                },
                deleted.join(" ")
            ));
        }
        let short = pass.kind == EvictionKind::Disk
            && disk_short(
                pressure(home).and_then(|state| state.share),
                EVICT_BELOW_PERCENT,
            );
        if short && !stuck {
            announce(&format!(
                "the disk is still short of room: no cache is left that was unused for {} s, so writes to the agent's home may fail",
                EVICT_AGES[EVICT_AGES.len() - 1]
            ));
        }
        stuck = short;
    }
}

// UNIT_BOUNDARY_DESCRIPTION: every entry of the scratch folders that a pass may delete at `now` — what a tool marked with the Cache Directory Tagging Specification's signature, and any entry of a folder a specification calls a cache — in the order to evict them: by the first EVICT_AGES pass it is old enough for, then oldest first. An entry whose folder is no cache by specification is read for a mark first and skipped without a walk when it has none, so a pass spends nothing on the agent's own work. An entry is left out when it was used within `youngest` seconds, when a process holds a file open in it or sits in it (one of `held`), when it holds a socket or fifo a process may still listen on, a mount, or a file in `locked`, or when it cannot be read. Each entry carries the age it was listed for, so the pass that reaches it can open it again where it stands and hold the delete to the descriptor it opened (open_authorized).
fn scratch_entries(
    roots: &[ScratchRoot],
    locked: &HashSet<(u32, u32, u64)>,
    held: &HashSet<(u32, u32, u64)>,
    now: u64,
    youngest: u64,
) -> Vec<ScratchEntry> {
    let mut entries: Vec<(usize, ScratchEntry)> = Vec::new();
    for root in roots {
        let at = format!("/proc/self/fd/{}", root.dir.as_raw_fd());
        let Ok(names) = fs::read_dir(at) else {
            continue;
        };
        for name in names.flatten() {
            let name = name.file_name();
            let (Ok((dir, info)), Ok(root_dir)) = (open_at(&root.dir, &name), root.dir.try_clone())
            else {
                continue;
            };
            let Some((used, bytes)) = tree_use_at(&dir, &info, root.dev, root.mount, locked, held)
            else {
                continue;
            };
            let pass = EVICT_AGES
                .iter()
                .take_while(|age| **age >= youngest)
                .position(|age| used < now.saturating_sub(*age));
            let Some(pass) = pass else {
                continue;
            };
            entries.push((
                pass,
                ScratchEntry {
                    root: root_dir,
                    shown: root.shown.join(&name),
                    name,
                    used,
                    bytes,
                    age: EVICT_AGES[pass],
                    disk: root.dev,
                    mount: root.mount,
                },
            ));
        }
    }
    entries.sort_by_key(|(pass, entry)| (*pass, entry.used));
    entries.into_iter().map(|(_, entry)| entry).collect()
}

// UNIT_BOUNDARY_DESCRIPTION: the entry `name` names inside `dir`, opened without following a link, with the identity the descriptor itself carries: a directory comes back readable, so a pass can walk and empty the tree it validated through that descriptor, and anything else comes back path-only, which the kernel still names by device and inode. Reading the identity from the descriptor and not from the name is what keeps the tree a pass authorized and the tree it deletes one file, though the name be given to another in between.
fn open_at(dir: &File, name: &OsStr) -> io::Result<(File, libc::statx)> {
    let seen = statx(dir.as_raw_fd(), Path::new(name))?;
    let dir_flags = libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC;
    let flags = if u32::from(seen.stx_mode) & libc::S_IFMT == libc::S_IFDIR {
        dir_flags
    } else {
        libc::O_PATH | libc::O_NOFOLLOW | libc::O_CLOEXEC
    };
    let c_name = cstring(name)?;
    // SAFETY: c_name is NUL-terminated and outlives the call, and openat hands back a descriptor nothing else owns.
    let fd = unsafe { libc::openat(dir.as_raw_fd(), c_name.as_ptr(), flags) };
    succeeded(fd >= 0)?;
    // SAFETY: openat returned a descriptor nothing else owns.
    let file = unsafe { File::from_raw_fd(fd) };
    let info = statx(file.as_raw_fd(), Path::new(""))?;
    Ok((file, info))
}

// UNIT_BOUNDARY_DESCRIPTION: the newest time anything in the tree at `dir` was written, and the bytes it holds: its modification and change time, which every write and every rename moves. A read moves no clock this pass can see: the disk is mounted noatime, and the root's overlayfs keeps its own access-time gate over it, so a file read a minute ago keeps the time its last write left; a reader is caught by its descriptors instead (in_use), and a cache's own mark is what lets it go without one. Every name under it is opened inside the directory the walk holds, so the tree measured is the tree the caller holds and not whatever a name denotes by then. None when the tree cannot be evicted whole: it leaves the disk's device or the scratch folder's `mount` — a bind mount on the same disk has the device but not the mount, and what it shows is someone's work — holds a socket or fifo, a file in `locked`, or a file or directory a process holds or sits in (one of `held`, by device and inode, so the same file held through another name, another mount or another root names it too), or a directory in it cannot be read.
fn tree_use_at(
    dir: &File,
    info: &libc::statx,
    disk: Option<u64>,
    mount: u64,
    locked: &HashSet<(u32, u32, u64)>,
    held: &HashSet<(u32, u32, u64)>,
) -> Option<(u64, u64)> {
    let kind = u32::from(info.stx_mode) & libc::S_IFMT;
    let id = (info.stx_dev_major, info.stx_dev_minor, info.stx_ino);
    if disk.is_some_and(|disk| libc::makedev(id.0, id.1) != disk)
        || info.stx_mnt_id != mount
        || ![libc::S_IFDIR, libc::S_IFREG, libc::S_IFLNK].contains(&kind)
        || locked.contains(&id)
        || held.contains(&id)
    {
        return None;
    }
    let mut used = u64::try_from(info.stx_mtime.tv_sec.max(info.stx_ctime.tv_sec)).unwrap_or(0);
    let mut bytes = info.stx_blocks * 512;
    if kind == libc::S_IFDIR {
        let names = fs::read_dir(format!("/proc/self/fd/{}", dir.as_raw_fd())).ok()?;
        for child in names {
            let name = child.ok()?.file_name();
            let (child, info) = open_at(dir, &name).ok()?;
            let (child_used, child_bytes) = tree_use_at(&child, &info, disk, mount, locked, held)?;
            used = used.max(child_used);
            bytes += child_bytes;
        }
    }
    Some((used, bytes))
}

// UNIT_BOUNDARY_DESCRIPTION: the look a pass makes at an entry before it deletes anything: the entry is opened by name once, and everything the delete rests on is read through that descriptor — that it is a directory, a file or a link on the scratch folder's mount and its disk, that nothing in it is held, locked, a mount, a socket or a fifo, and that nothing in it was written within the age the pass spares (tree_use_at). A BSD lock is taken on the entry and kept until the delete is done, so a tool that locks its cache as systemd-tmpfiles leaves it keeps it. None when any of that fails: an entry that cannot be looked at is kept, not deleted on a guess.
fn open_authorized(
    entry: &ScratchEntry,
    locked: &HashSet<(u32, u32, u64)>,
    held: &HashSet<(u32, u32, u64)>,
    now: u64,
) -> io::Result<Option<Authorized>> {
    let parent = entry.root.try_clone()?;
    let (dir, info) = open_at(&parent, &entry.name)?;
    let kind = u32::from(info.stx_mode) & libc::S_IFMT;
    if !matches!(kind, libc::S_IFDIR | libc::S_IFREG | libc::S_IFLNK)
        || info.stx_mnt_id != entry.mount
        || entry
            .disk
            .is_some_and(|disk| libc::makedev(info.stx_dev_major, info.stx_dev_minor) != disk)
    {
        return Ok(None);
    }
    // UNIT_BOUNDARY_DESCRIPTION: an O_PATH descriptor takes no flock, so a file is opened again to be read and locked, and the identity is read again with it, so the lock is on the file this pass authorized. A link is not opened again: it would be followed, and it takes no lock worth having, so it is unlinked by name under the identity check alone.
    let lock = if kind == libc::S_IFLNK {
        None
    } else {
        let file = reopen_at(&parent, &entry.name)?;
        let same = statx(file.as_raw_fd(), Path::new(""))?;
        if (same.stx_dev_major, same.stx_dev_minor, same.stx_ino)
            != (info.stx_dev_major, info.stx_dev_minor, info.stx_ino)
        {
            return Ok(None);
        }
        // SAFETY: the descriptor is open for the call and flock takes no pointer.
        if unsafe { libc::flock(file.as_raw_fd(), libc::LOCK_EX | libc::LOCK_NB) } != 0 {
            let e = io::Error::last_os_error();
            return if e.kind() == io::ErrorKind::WouldBlock {
                Ok(None)
            } else {
                Err(e)
            };
        }
        Some(file)
    };
    let Some((used, _)) = tree_use_at(&dir, &info, entry.disk, entry.mount, locked, held) else {
        return Ok(None);
    };
    Ok(
        (used < now.saturating_sub(entry.age)).then_some(Authorized {
            parent,
            name: entry.name.clone(),
            dir,
            info,
            _lock: lock,
        }),
    )
}

// UNIT_BOUNDARY_DESCRIPTION: an entry a pass authorized, held open: the directory it was found in and the name it wore there, the descriptor of the entry itself with the identity that descriptor carries, and the lock taken on it, which lives until the delete is done. The name is kept for a file or a link alone, which are unlinked through it under an identity check; a directory's name is never resolved again after the walk, so nothing the pass does can reach whatever that name denotes by then.
struct Authorized {
    parent: File,
    name: OsString,
    dir: File,
    info: libc::statx,
    _lock: Option<File>,
}

// UNIT_BOUNDARY_DESCRIPTION: deletes the tree `open_authorized` authorized, and nothing else: the entry is emptied through its own descriptor, so what goes is the tree that was validated even though the name it wore now names another. A directory's emptied name is then left where it is, and never resolved again: removing it would be a check and a removal, two calls a tool can act between, and a name given to a directory of its own in that instant would be removed — the emptied directory left behind costs a name inside a cache folder, and a later pass finds it empty and changes nothing. Nothing of the entry survives but that name, which its tool recreates or reuses as it likes. A file or a link is unlinked while the name still names it (same_entry), and a name that no longer names it is left alone.
fn remove_authorized(authorized: Authorized) -> io::Result<bool> {
    let Authorized {
        parent,
        name,
        dir,
        info,
        _lock,
    } = authorized;
    if u32::from(info.stx_mode) & libc::S_IFMT == libc::S_IFDIR {
        return Ok(remove_tree_at(&dir, info.stx_mnt_id)? > 0);
    }
    if same_entry(&parent, &name, &info) {
        unlink_at(&parent, &name, 0)?;
        return Ok(true);
    }
    Ok(false)
}

// UNIT_BOUNDARY_DESCRIPTION: empties the directory at `dir` through that descriptor, and answers how many names it removed: each child is opened inside it and removed by the name it had there, so a child swapped for a link or a mount meanwhile is not followed. A child on another mount is an error and stays with what is mounted there. One ceiling this leaves: an entry that was already emptied keeps its name, and its tool recreates it or does not, so a cache folder can hold empty directories for as long as the agent lives; they cost a name each and every later pass skips them for nothing, and reclaiming them would take the tool's cooperation.
fn remove_tree_at(dir: &File, mount: u64) -> io::Result<usize> {
    let mut removed = 0;
    for child in fs::read_dir(format!("/proc/self/fd/{}", dir.as_raw_fd()))? {
        let name = child?.file_name();
        let (child, info) = open_at(dir, &name)?;
        if info.stx_mnt_id != mount {
            return Err(io::Error::other(format!(
                "{} is a mount, kept with what it holds",
                Path::new(&name).display()
            )));
        }
        if u32::from(info.stx_mode) & libc::S_IFMT == libc::S_IFDIR {
            remove_tree_at(&child, mount)?;
            unlink_at(dir, &name, libc::AT_REMOVEDIR)?;
        } else {
            unlink_at(dir, &name, 0)?;
        }
        removed += 1;
    }
    Ok(removed)
}

// UNIT_BOUNDARY_DESCRIPTION: whether the name in `dir` names the entry the pass validated, by device and inode. It guards the removal of a file or a link, and it is a look and not a guarantee, since the removal resolves the name again: a file given that name in the instant between the two is removed instead. What that leaves exposed is one file inside a folder a specification declares a cache, which is the least any by-name delete can cost; a directory is never removed by name at all (remove_authorized).
fn same_entry(dir: &File, name: &OsStr, info: &libc::statx) -> bool {
    statx(dir.as_raw_fd(), Path::new(name)).is_ok_and(|now| {
        (now.stx_dev_major, now.stx_dev_minor, now.stx_ino)
            == (info.stx_dev_major, info.stx_dev_minor, info.stx_ino)
    })
}

// UNIT_BOUNDARY_DESCRIPTION: the entry `name` names inside `dir`, opened to be read and locked: a file takes no flock through the path-only descriptor open_at leaves, and reading it also proves it is the file the pass authorized, by the identity the descriptor carries.
fn reopen_at(dir: &File, name: &OsStr) -> io::Result<File> {
    let c_name = cstring(name)?;
    // SAFETY: c_name is NUL-terminated and outlives the call, and openat hands back a descriptor nothing else owns.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c_name.as_ptr(),
            libc::O_RDONLY | libc::O_NOFOLLOW | libc::O_NONBLOCK | libc::O_CLOEXEC,
        )
    };
    succeeded(fd >= 0)?;
    // SAFETY: openat returned a descriptor nothing else owns.
    Ok(unsafe { File::from_raw_fd(fd) })
}

fn unlink_at(dir: &File, name: &OsStr, flags: libc::c_int) -> io::Result<()> {
    let c_name = cstring(name)?;
    // SAFETY: c_name is NUL-terminated and outlives the call.
    succeeded(unsafe { libc::unlinkat(dir.as_raw_fd(), c_name.as_ptr(), flags) } == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: what processes hold right now, as the identity the kernel gives each thing — its device's major and minor numbers and its inode — and not as a name: a turn reading a checkout holds its files open and takes no lock, and the same file held through another name, another mount or another root is that entry's file all the same, which a name this namespace can spell cannot say. Every file held open, from every thread of every process, since a thread may hold a table of its own, and every directory a process sits in or is rooted at. A descriptor that closed, or a process that exited, holds nothing and is passed over. One the kernel refuses to name, by a policy or a permission, is not evidence that nothing is held: the scan then says nothing at all, and eviction waits for the next pass rather than delete what it could not see.
fn in_use(proc: &Path) -> Option<HashSet<(u32, u32, u64)>> {
    let mut held = HashSet::new();
    for task in fs::read_dir(proc).ok()? {
        let task = task.ok()?;
        if !task
            .file_name()
            .to_string_lossy()
            .bytes()
            .all(|b| b.is_ascii_digit())
        {
            continue;
        }
        match fs::read_dir(task.path().join("task")) {
            Ok(threads) => {
                for thread in threads {
                    let dir = thread.ok()?.path();
                    match fs::read_dir(dir.join("fd")) {
                        Ok(fds) => {
                            for fd in fds {
                                held_of(&mut held, &fd.ok()?.path())?;
                            }
                        }
                        Err(e) if e.kind() == io::ErrorKind::NotFound => continue,
                        Err(_) => return None,
                    }
                    for name in ["cwd", "root"] {
                        held_of(&mut held, &dir.join(name))?;
                    }
                }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(_) => return None,
        }
    }
    Some(held)
}

// UNIT_BOUNDARY_DESCRIPTION: the identity of what `path` names, following the kernel's own link as a descriptor's name is followed, added to `held`: what a process holds is the file its descriptor names, not the name it opened it by. A name that is gone — a closed descriptor, a thread that exited — holds nothing; one that cannot be read ends the scan, since a file a process holds and this cannot name is not a file to delete over.
fn held_of(held: &mut HashSet<(u32, u32, u64)>, path: &Path) -> Option<()> {
    match statx_following(path) {
        Ok(info) => {
            held.insert((info.stx_dev_major, info.stx_dev_minor, info.stx_ino));
            Some(())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => Some(()),
        Err(_) => None,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the kernel's lock table read for one look, or None when it cannot be read: without it a locked file cannot be told from an unused one, so the pass evicts nothing rather than take what a tool has said it still needs.
fn locks_table() -> Option<HashSet<(u32, u32, u64)>> {
    match fs::read_to_string("/proc/locks") {
        Ok(table) => Some(locked_files(&table)),
        Err(e) => {
            logf!("WARNING: reading /proc/locks ({e}); no scratch is evicted, since a file a tool has locked could not be told apart");
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: every file a process holds a lock on — BSD flock, POSIX or open file description — as its device's major and minor and its inode, from the kernel's lock table (/proc/locks), which platform-init, as the guest's first process, sees whole. A lock is how a tool says it still needs a file, wherever the file sits in an entry, so eviction keeps the entry whole. Reading the table takes no lock, so no tool is held up, and a lock taken after it is read is seen only by the next pass. A file open for writing without a lock is not looked for: its time moves as it is written, which keeps its entry.
fn locked_files(table: &str) -> HashSet<(u32, u32, u64)> {
    table
        .lines()
        .filter_map(|line| {
            line.split_whitespace().find_map(|field| {
                let mut parts = field.split(':');
                let (major, minor, inode) = (parts.next()?, parts.next()?, parts.next()?);
                if parts.next().is_some() {
                    return None;
                }
                Some((
                    u32::from_str_radix(major, 16).ok()?,
                    u32::from_str_radix(minor, 16).ok()?,
                    inode.parse().ok()?,
                ))
            })
        })
        .collect()
}

// UNIT_BOUNDARY_DESCRIPTION: deletes one scratch entry where it stands, whole, with nothing of it renamed: a name a pass made up to rename to is a name the agent's own file could wear, and a rename onto a file already so named would delete that file instead of the entry. What the delete is bound to is the descriptor (open_authorized), never the name the pass listed, so a cache whose name was given to another tree after the pass listed it is emptied where the cache went, and that name is left alone. False means the entry was kept, since something in it is held, locked, on a mount, unreadable, or was written within the age the pass spares.
fn evict(
    entry: &ScratchEntry,
    locked: &HashSet<(u32, u32, u64)>,
    held: &HashSet<(u32, u32, u64)>,
    now: u64,
) -> io::Result<bool> {
    let Some(authorized) = open_authorized(entry, locked, held, now)? else {
        return Ok(false);
    };
    remove_authorized(authorized)
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's request that this machine give back scratch because the owner's claim is short (pool_guard::ClaimRequest), read from `path`, which the guest's own boot points at guest::STORAGE_SHORT_PATH. A share with no file, or one from an older runner, holds no request. It is read again before every entry a pass deletes, and never once for the whole pass: a request the runner clears or replaces while a pass runs is not the request that pass serves.
fn claim_request(path: &Path) -> Option<ClaimRequest> {
    fs::read_to_string(path)
        .ok()
        .map(|text| crate::pool_guard::parse_claim_request(&text))
}

// UNIT_BOUNDARY_DESCRIPTION: a guest's disk is a sparse file sized at the owner's whole claim, which every other disk of the owner shares, so the guest sees room the claim no longer has, and a write past the claim's last block fails as a broken disk would, for every agent of the owner at once. So platform-init holds the guest to the room the runner grants it (guest::STORAGE_ROOM_PATH): every POOL_GUARD_INTERVAL it preallocates room in a set of unnamed files on the disk, so that what the guest can still write is the grant, less what the guest wrote since the grant came, or, once that is below POOL_GUARD_FLOOR, the floor once per shortage (pool_guard::PoolGuard). A write past it then fails inside the guest with "no space left on device", which the agent and its tools handle and the runner reports as a full home, and the claim stays writable for the other agents. Preallocated blocks are only marked in the guest's filesystem and never written, so the guard takes nothing from the claim that the guest could use. The guard is a set of whole files of one step each: a growth adds files and a shrink drops them (Guard::size). A filesystem returns a file's blocks only when it loses it, and btrfs kept the whole physical allocation of a preallocated extent whose tail alone a shorter length released, so the file's own stat would report the smaller size while the room stayed taken and the guest the guard held got nothing back. Dropping whole files is the one release both filesystems return in full. The files are unnamed temporaries: no older platform-init, no image and no agent can find them, and the guest's filesystem frees them whenever the guest stops, however it stops; a clean stop detaches the set from its slot and releases it, then syncs and freezes the disk (take_pool_guard, keeping_progress), so the next boot does not find their blocks still taken. btrfs counts an allocation in the free space statvfs reports only at its next transaction commit, about every 30 s, so the guard reads its own size from its files' blocks, syncs the filesystem before and after it moves, so the free space it reads counts what is pending and its own move, and moves at most once per POOL_GUARD_BACKOFF and only by more than POOL_GUARD_STEP (guard_look). btrfs's free space is an estimate that can pass the disk's own size, so the guard counts on no more than the disk holds beyond the guest's use, and when a preallocation is refused it finds what the disk takes and holds to that until the guest frees room, warning once (PoolGuard::grow). The floor keeps room for SSH keys, a shell and the agent's own state while every agent of an owner is held near zero, so with N agents running the claim can pass the runner's level by N times the floor. What the guard leaves the agent is its room, and every look marks it on the console: full below guest::HOME_FULL_BYTES, held below POOL_GUARD_FLOOR, and room again above it, each mark held until the room clears its level by pool_guard::ROOM_BAND and each carrying its own word (guest::GUEST_FULL, guest::GUEST_NEARLY_FULL, guest::GUEST_ROOM), which is how the runner hears that a running agent's writes are failing and when they stop. Eviction is decided on that room and not on the disk (pool_guard::eviction_pass): the disk is the owner's whole claim, so a healthy grant is a small share of it, and a guest down to its floor evicts its scratch while it runs — one pass per CLAIM_EVICT_AGE, of what it has not touched for that age — instead of being held behind the guard's blocks until it is restarted.
// UNIT_BOUNDARY_DESCRIPTION: the disk is a sparse file on the owner's claim, so a block the agent frees stays allocated there, and counted against the owner's storage, until the guest's filesystem discards it. btrfs discards on its own (`discard=async`), and in these machines that does not reach the claim: a guest that deleted 300 MiB saw the claim's use stay where it was for minutes, while a trim of the same disk returned it at once. So platform-init trims the disk itself: every TRIM_INTERVAL, and before the guard sizes itself, because the guard's preallocation takes the extents the guest just freed and no trim can reach an extent that is allocated (trim_freed).
const TRIM_INTERVAL: std::time::Duration = std::time::Duration::from_secs(60);
// UNIT_BOUNDARY_DESCRIPTION: _IOWR('X', 121, struct fstrim_range), the same on every architecture a guest runs; the libc crate does not export it.
const FITRIM: libc::c_ulong = 0xC018_5879;
// UNIT_BOUNDARY_DESCRIPTION: no minimum range. A minimum filters each contiguous free range, not the room they add up to, so a home of many small files — a dependency tree, a cache, what an agent is told to clean up — frees its room in ranges below any minimum and none of them is discarded; the filesystem skips ranges it cannot discard by itself.
const TRIM_MIN_BYTES: u64 = 0;

#[repr(C)]
struct FstrimRange {
    start: u64,
    len: u64,
    minlen: u64,
}

// UNIT_BOUNDARY_DESCRIPTION: returns every free extent of the filesystem holding `path` to the storage under it, and the bytes it returned. It is called every TRIM_INTERVAL, and by the storage guard before the guard sizes itself: a preallocated extent is allocated, so a trim skips it, and the room the guest freed would stay on the claim until the machine stopped if the guard took it first.
fn trim_freed(path: &Path) -> io::Result<u64> {
    let dir = File::open(path)?;
    let mut range = trim_request();
    // SAFETY: `dir` holds an open descriptor for the call, and `range` is a live fstrim_range the kernel reads and writes back.
    succeeded(unsafe { libc::ioctl(dir.as_raw_fd(), FITRIM as _, &mut range) } == 0)?;
    Ok(range.len)
}

// UNIT_BOUNDARY_DESCRIPTION: the whole disk, no range below the filesystem's own granularity, which it applies itself.
fn trim_request() -> FstrimRange {
    FstrimRange {
        start: 0,
        len: u64::MAX,
        minlen: TRIM_MIN_BYTES,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: trims the disk every TRIM_INTERVAL, so a delete the storage guard never moves for, one smaller than its step, still goes back to the claim within a minute. A trim that cannot run costs only the room it would have returned, so the warning is written once and the trim retried.
fn trim_disk() {
    let home = Path::new(guest::AGENT_HOME);
    let mut failing = false;
    loop {
        std::thread::sleep(TRIM_INTERVAL);
        match trim_freed(home) {
            Ok(_) => failing = false,
            Err(e) => {
                if !std::mem::replace(&mut failing, true) {
                    logf!("WARNING: trimming {} ({e}); the room the agent frees stays on the owner's storage", home.display());
                }
            }
        }
    }
}

const POOL_GUARD_INTERVAL: std::time::Duration = std::time::Duration::from_secs(2);
const POOL_GUARD_BACKOFF: std::time::Duration = std::time::Duration::from_secs(30);
// UNIT_BOUNDARY_DESCRIPTION: how often a mark that still stands is written again, so a cut of the console that loses one cannot leave the runner reading the guest's room as it was before: five minutes is far shorter than any pass that would act on it, and one line in five minutes is nothing beside the look that writes it every two seconds.
const GUEST_ROOM_REPEAT: std::time::Duration = std::time::Duration::from_secs(300);

static POOL_GUARD: std::sync::Mutex<Option<Guard>> = std::sync::Mutex::new(None);

// UNIT_BOUNDARY_DESCRIPTION: the platform's own directory on the storage disk, kept as a descriptor that outlives the mount: the disk is detached from the image once the boot has what it needs, so a guard file made after that has to be reached through a descriptor opened before it. The image never sees this subvolume, and a descriptor into it stays valid across the unmount.
fn guard_dir(root: &Path) -> Option<File> {
    let system = root.join(guest::SYSTEM_DIR);
    let named = system.join(guest::STORAGE_GUARD_DIR);
    // UNIT_BOUNDARY_DESCRIPTION: a disk too full for the directory keeps the guard in `system` itself, where it was before the directory had a name.
    let dir = match fs::create_dir(&named) {
        Err(e) if e.kind() != io::ErrorKind::AlreadyExists => system,
        _ => named,
    };
    match File::open(&dir) {
        Ok(file) => Some(file),
        Err(e) => {
            logf!("WARNING: opening {} for the guard file ({e}); this agent's writes are not held to the owner's storage", dir.display());
            None
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: makes the guard file in the disk directory `dir`, unnamed and unlinked from the start. `openat` rather than a path, because the disk's mount is gone by the time the guard is resized and only the descriptor still names the subvolume.
fn pool_guard(dir: &File) -> Option<File> {
    // SAFETY: `dir` holds a descriptor for the call, and the name is a NUL-terminated "." that lives for it.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c".".as_ptr(),
            libc::O_TMPFILE | libc::O_RDWR | libc::O_CLOEXEC,
            0o600,
        )
    };
    if fd < 0 {
        let e = io::Error::last_os_error();
        logf!("WARNING: making the guard file on the disk ({e}); this agent's writes are not held to the owner's storage");
        return None;
    }
    // SAFETY: the call returned a descriptor this code now owns, and nothing else holds it.
    Some(unsafe { <File as std::os::fd::FromRawFd>::from_raw_fd(fd) })
}

// UNIT_BOUNDARY_DESCRIPTION: the guard as a set of whole files, each one unit of room (POOL_GUARD_STEP), all unnamed and on the disk's own subvolume. It is a set rather than one file because a filesystem returns a file's blocks only when it loses the file or is cut to nothing: btrfs keeps the physical allocation of a preallocated extent that a shorter length alone only partly released, so a guard shortened in place reports the smaller size from its own stat while the room stays taken, and the guest it holds gets nothing back. A shrink therefore drops whole files and a growth adds them, so every release is whole extents and no partial one is ever asked for. `held` is kept as the blocks the files took, so a move reads each file's blocks once and not the whole set after every step: a guard of a large claim is thousands of files, and rescanning them per step made a move quadratic in the number of files. Files are created through the disk directory's descriptor (`pool_guard`), because the disk's mount is gone by the time the guard is resized and only that descriptor still names the subvolume. A refusal leaves the files it already placed in place, counts what they took, and reports the error.
struct Guard {
    files: Vec<File>,
    held: u64,
}

impl Guard {
    // UNIT_BOUNDARY_DESCRIPTION: makes a guard of one file, and reads what it holds: a preallocation the disk refused may have placed part of the unit it was asked for, and the blocks are what the disk took. A file that holds nothing is dropped, since the room is what the guard keeps and not the file: a guard is built from an empty file and only then sized.
    fn new(file: File) -> io::Result<Self> {
        let held = blocks(&file)?;
        Ok(Self {
            files: if held > 0 { vec![file] } else { Vec::new() },
            held,
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: what the guard holds, as the blocks its files took, from the count each move has kept up rather than from a stat per file.
    fn held(&self) -> u64 {
        self.held
    }

    // UNIT_BOUNDARY_DESCRIPTION: gives every block of the guard back: the files are unnamed, so dropping the last descriptor frees each one whole, and the filesystem frees a file it loses in full.
    fn release(&mut self) {
        self.files.clear();
        self.held = 0;
    }

    // UNIT_BOUNDARY_DESCRIPTION: sizes the guard to `size` bytes of preallocated room, or leaves it at what the disk took when it refuses more, and reports the refusal. A shrink drops whole files and never shortens one, and it drops a file only while the rest still holds `size`, so the guard never holds less than a step below the room it was asked to hold. A growth adds unit files, each `min(POOL_GUARD_STEP, what is still missing)`, so a guard that grows by a step at a time is a set of equal files and the last one is the remainder. Each file's blocks are read once as it is made or dropped, so a move costs one read per file rather than one per file per step.
    fn size(&mut self, dir: &File, size: u64) -> io::Result<()> {
        while let Some(last) = self.files.last() {
            let blocks = blocks(last)?;
            if self.held.saturating_sub(blocks) < size {
                break;
            }
            self.held = self.held.saturating_sub(blocks);
            self.files.pop();
        }
        while self.held < size {
            let Some(file) = pool_guard(dir) else {
                return Err(io::Error::other("no guard file could be made on the disk"));
            };
            let unit = (size - self.held).min(POOL_GUARD_STEP);
            let taken = preallocate(&file, unit);
            let blocks = blocks(&file)?;
            if blocks > 0 {
                self.held = self.held.saturating_add(blocks);
                self.files.push(file);
            }
            taken?;
        }
        Ok(())
    }
}

// UNIT_BOUNDARY_DESCRIPTION: what a file takes on the disk, from its own blocks and not its length: a preallocation the disk refused may have placed part of what it was asked for.
fn blocks(file: &File) -> io::Result<u64> {
    Ok(file.metadata()?.blocks().saturating_mul(512))
}

// UNIT_BOUNDARY_DESCRIPTION: takes `size` bytes of blocks for `file` from its start and reports a refusal. Every call allocates whole extents of its own file, which is why the guard is a set of files: no release ever has to free part of one.
fn preallocate(file: &File, size: u64) -> io::Result<()> {
    let length =
        libc::off_t::try_from(size).map_err(|_| io::Error::from(io::ErrorKind::InvalidInput))?;
    // SAFETY: `file` holds an open descriptor for the call, and fallocate takes no pointer.
    match unsafe { libc::fallocate(file.as_raw_fd(), 0, 0, length) } {
        0 => Ok(()),
        _ => Err(io::Error::last_os_error()),
    }
}

fn guard_pool(dir: File) {
    guard_pool_at(
        dir,
        Path::new(guest::AGENT_HOME),
        Path::new(guest::STORAGE_ROOM_PATH),
        Path::new(guest::STORAGE_GUARD_NOTE),
    );
}

// UNIT_BOUNDARY_DESCRIPTION: the guard's loop over the home it holds, the grant it reads and the note it writes, which the guest has at fixed paths (guard_pool) and a test has wherever it made them.
fn guard_pool_at(dir: File, home: &Path, room_at: &Path, note_at: &Path) {
    let mut state = PoolGuard::default();
    let mut moved: Option<std::time::Instant> = None;
    let mut marked: Option<Room> = None;
    let mut marked_at: Option<std::time::Instant> = None;
    let mut trim_failing = false;
    let mut size_failing = false;
    let mut noted = String::new();
    loop {
        std::thread::sleep(POOL_GUARD_INTERVAL);
        // UNIT_BOUNDARY_DESCRIPTION: the guard is read and the disk is looked at outside POOL_GUARD, and the mutex is taken only to size the file: a stop's release takes it to empty the file, and a stop must never wait on a trim or a sync, which is unbounded work, because the host gives a stop 5 s of silence before it cuts the machine down.
        let held = {
            let slot = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
            let Some(guard) = slot.as_ref() else {
                return;
            };
            guard.held()
        };
        let was = guest_state();
        if !publish_while_running(was.granted, was.room, held) {
            return;
        }
        let grant = fs::read_to_string(room_at)
            .ok()
            .as_deref()
            .and_then(read_grant);
        let backed_off = moved.is_none_or(|at| at.elapsed() >= POOL_GUARD_BACKOFF);
        let look = |state: &mut PoolGuard| {
            let stat = statvfs(home)?;
            #[allow(clippy::unnecessary_cast)]
            let (size, blocks, free, avail) = (
                stat.f_frsize as u64,
                stat.f_blocks as u64,
                stat.f_bfree as u64,
                stat.f_bavail as u64,
            );
            let used = blocks.saturating_sub(free).saturating_mul(size);
            let want = guard_look(
                state,
                grant.clone(),
                used,
                avail.saturating_mul(size),
                held,
                blocks.saturating_mul(size),
                backed_off,
            );
            Some((
                want,
                used.saturating_sub(held),
                guest_room(state.keep, grant.is_some(), avail.saturating_mul(size)),
                blocks.saturating_mul(size),
            ))
        };
        // UNIT_BOUNDARY_DESCRIPTION: the size the filesystem is to be set to, or None to leave it: it moves when that differs from its size `now` by more than POOL_GUARD_STEP, with no backoff, since a resize shows in statvfs the moment it returns (pool_guard::disk_size). Until the guard may move, the size also counts the blocks the guard holds now, so a size that leaves the guest its room under the hold it will move to cannot leave it less under the hold it still has. Without a grant it is the whole disk, which needs no read of the chunks. A disk whose size was not read at mount is left as it is, held by the guard files alone.
        let sized = |state: &PoolGuard, mine: u64, now: u64| -> io::Result<Option<u64>> {
            let disk = vm::DISK_BYTES.load(std::sync::atomic::Ordering::Relaxed);
            if disk == 0 {
                return Ok(None);
            }
            let (end, chunk) = match grant {
                Some(_) => vm::allocated_end(&dir)?,
                None => (0, 0),
            };
            let base = if backed_off {
                mine
            } else {
                mine.saturating_add(held)
            };
            let size = disk_size(
                grant.is_some().then_some(state.keep),
                base,
                end,
                chunk,
                now,
                disk,
            );
            Ok((size.abs_diff(now) > POOL_GUARD_STEP).then_some(size))
        };
        // UNIT_BOUNDARY_DESCRIPTION: what the agent may still write, marked every look and not only when the guard moves: a guest at its grant is held where it stands, so a look that changes nothing is exactly when it ran out. A boot's first look says nothing unless it is full, so a guest with room is not news.
        let Some((mut want, mine, mut room, now)) = look(&mut state) else {
            continue;
        };
        // UNIT_BOUNDARY_DESCRIPTION: a growth is applied before the look is published, and needs no sync: a guest given room, or no longer held at all, must not be read for even one look as a short disk, which would start an eviction pass on a filesystem that is only small because it was sized. A growth that fails is published only while a grant still holds the guest: the end of a grant is not published over a filesystem still at the size the grant set, and the next look tries again. A shrink waits for the sync below, which it is measured after. A chunk end that cannot be read leaves the size where it is: growing to the whole disk instead would leave the guest that disk under a grant the guard files take a backoff to catch up with, so the guest is held to its last size, which can only be less than its room, until the read works again.
        let mut resize = match sized(&state, mine, now) {
            Ok(Some(size)) if size > now => {
                let grown = {
                    let slot = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
                    if slot.is_none() {
                        return;
                    }
                    resize_to(&dir, size, now, &mut size_failing)
                };
                if grown {
                    state.resized();
                    let Some((after_want, _, after_room, _)) = look(&mut state) else {
                        continue;
                    };
                    (want, room) = (after_want, after_room);
                } else if grant.is_none() {
                    continue;
                }
                None
            }
            Ok(None) => {
                size_failing = false;
                None
            }
            Ok(shrink) => shrink,
            Err(e) => {
                if !std::mem::replace(&mut size_failing, true) {
                    logf!("WARNING: reading where the disk's chunks end ({e}); the filesystem keeps its size and the guard files hold the agent to its room");
                }
                None
            }
        };
        let sizing = !size_failing;
        // UNIT_BOUNDARY_DESCRIPTION: the room and the grant are published as one value with the guard's blocks, in a single store a reader cannot see half of: without a grant the room is nothing, since the disk's own room is not what the guard file holds back, and a room left from an earlier grant would read as an agent out of room.
        if !publish_while_running(
            grant.is_some(),
            if grant.is_some() { room } else { 0 },
            held,
        ) {
            return;
        }
        let note = guard_note(
            grant.is_some()
                && sizing
                && vm::DISK_BYTES.load(std::sync::atomic::Ordering::Relaxed) > 0,
            held,
            room,
        );
        let gone = fs::metadata(note_at).is_err();
        if (note != noted || gone) && fs::write(note_at, &note).is_ok() {
            noted = note;
        }
        let mark = room_of(room, marked);
        let since = marked_at.map_or(std::time::Duration::ZERO, |at| at.elapsed());
        let due = mark_due(marked, mark, since);
        if due {
            announce(&mark.line(room));
        }
        marked = Some(mark);
        if due || marked_at.is_none() {
            marked_at = Some(std::time::Instant::now());
        }
        if want.is_none() && resize.is_none() {
            continue;
        }
        if let Err(e) = flush_filesystem(home) {
            logf!("WARNING: syncing the disk before sizing the storage guard: {e}");
            continue;
        }
        match trim_freed(home) {
            Ok(_) => trim_failing = false,
            Err(e) => {
                if !std::mem::replace(&mut trim_failing, true) {
                    logf!("WARNING: trimming the disk before sizing the storage guard: {e}");
                }
            }
        }
        // UNIT_BOUNDARY_DESCRIPTION: a shrink is sized from what the guest holds once synced, and the guard files then hold only what lies between the room and the size (pool_guard::disk_size). The chunks' end is read and the resize made back to back under POOL_GUARD, as a guard move is, so a stop that took the guard is never followed by one and nothing of the guard's own sits between the two. No ioctl both reads where the chunks end and refuses to relocate past it, and a freeze would block the resize itself, so the read is no barrier: the chunk the size keeps past the end covers one the guest places between the two, a window with no bound on its length, and a guest that places more has btrfs relocate those chunks, with the scratch on the claim, the time under POOL_GUARD and the refusal a relocation can bring (resize_to).
        if resize.take().is_some() {
            let slot = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
            if slot.is_none() {
                return;
            }
            if let Some((_, mine, _, now)) = look(&mut state) {
                match sized(&state, mine, now) {
                    Ok(Some(size)) => {
                        if resize_to(&dir, size, now, &mut size_failing) {
                            state.resized();
                        }
                    }
                    Ok(None) => size_failing = false,
                    Err(e) => {
                        if !std::mem::replace(&mut size_failing, true) {
                            logf!("WARNING: reading where the disk's chunks end ({e}); the filesystem keeps its size and the guard files hold the agent to its room");
                        }
                    }
                }
            }
            drop(slot);
        }
        let Some((Some(want), mine, _, _)) = look(&mut state) else {
            continue;
        };
        let mut slot = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
        let Some(guard) = slot.as_mut() else {
            return;
        };
        moved = Some(std::time::Instant::now());
        let mut error = None;
        let mut size_to = |size: u64| match guard.size(&dir, size) {
            Ok(()) => true,
            Err(e) => {
                error = Some(e);
                false
            }
        };
        let warn = if want > held {
            state.grow(held, want, mine, size_to).1
        } else {
            size_to(want);
            error.is_some()
        };
        let sized_held = guard.held();
        drop(slot);
        if let Err(e) = flush_filesystem(home) {
            logf!("WARNING: syncing the disk after sizing the storage guard: {e}");
        }
        let held = sized_held;
        let state = guest_state();
        if !publish_while_running(state.granted, state.room, held) {
            return;
        }
        if let (true, Some(e)) = (warn, error) {
            logf!("WARNING: sizing the storage guard to {want} bytes, it holds {held}: {e}");
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how far a refused shrink grows the filesystem past the size it kept: a refused relocation leaves btrfs refusing writes into about a chunk of the room it still reports until the filesystem grows again (seen on kernels 6.12 and 6.18), and a growth of 64 MiB was enough to clear it. It is given once per failing run, so a guest whose shrinks keep failing gains at most this past its size until a resize succeeds, well under the floor every guest may write past its grant.
const SHRINK_RECOVERY: u64 = 64 << 20;

// UNIT_BOUNDARY_DESCRIPTION: sets the filesystem from `now` to `size`, with POOL_GUARD held by the caller, and reports whether its size changed, so the caller forgets what it learned at the old size (PoolGuard::resized). A refusal is warned of once per failing run. The first refused shrink of a run, whether btrfs ran out of room to relocate a chunk the guest placed past the size's bound or refused for another reason, grows the filesystem by SHRINK_RECOVERY so the room it reports is room the guest can write; later ones in the same run leave it as it is.
fn resize_to(dir: &File, size: u64, now: u64, failing: &mut bool) -> bool {
    let Err(e) = vm::resize_btrfs(dir, size) else {
        *failing = false;
        return true;
    };
    if std::mem::replace(failing, true) {
        return false;
    }
    logf!("WARNING: sizing the disk's filesystem from {now} to {size} bytes ({e}); the guard files hold the agent to its room");
    if size >= now {
        return false;
    }
    let disk = vm::DISK_BYTES.load(std::sync::atomic::Ordering::Relaxed);
    let grown = now.saturating_add(SHRINK_RECOVERY).min(disk);
    match vm::resize_btrfs(dir, grown) {
        Ok(()) => grown != now,
        Err(e) => {
            logf!("WARNING: growing the disk's filesystem to {grown} bytes after a refused shrink ({e}); writes may fail before `df` reaches zero");
            false
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: whether a look puts its mark on the console: when the mark changed, and once per GUEST_ROOM_REPEAT while it stands. The first look of a boot says nothing unless it is full, so a guest with room is not news. The repeat is what keeps the runner's reading of the guest right where the log is cut under it: a cut rewrites the file around the line a guest writes into it, and a line the cut loses would otherwise leave the runner reporting the mark it last read for as long as the machine runs.
fn mark_due(was: Option<Room>, mark: Room, since: std::time::Duration) -> bool {
    (was != Some(mark) && (was.is_some() || mark == Room::Full)) || since >= GUEST_ROOM_REPEAT
}

// UNIT_BOUNDARY_DESCRIPTION: runs `work` while reporting progress every `PROGRESS_SILENCE`, because the host cuts a machine down after 5 s without a frame and the guard's release, the filesystem's sync and the disk's freeze are all unbounded work on a loaded or fragmented disk. The work runs on a thread of its own so the frames keep coming while it blocks; the thread is scoped, so the work may borrow this frame's connection and files, and it is joined before this returns, so nothing outlives the stop.
fn keeping_progress(progress: &mut impl FnMut(), work: impl FnOnce() + Send) {
    let done = std::sync::atomic::AtomicBool::new(false);
    let finished = &done;
    std::thread::scope(|scope| {
        scope.spawn(move || {
            work();
            finished.store(true, std::sync::atomic::Ordering::Release);
        });
        while !finished.load(std::sync::atomic::Ordering::Acquire) {
            progress();
            std::thread::sleep(PROGRESS_SILENCE);
        }
    });
}

// UNIT_BOUNDARY_DESCRIPTION: the frame interval this keeps a stop inside, well under the 5 s of silence the host allows: a release that empties a guard of many files, a sync of a full disk and a freeze can each block past it.
const PROGRESS_SILENCE: std::time::Duration = std::time::Duration::from_millis(200);

// UNIT_BOUNDARY_DESCRIPTION: takes the guard out of the slot on a clean stop, so it is detached from it and cannot regrow, and reports progress while a guard move holds the mutex. The caller releases it under `keeping_progress`: an unnamed file's blocks are freed when the filesystem gets to it, which on btrfs once lasted 35 s into the next boot, holding that boot's guest to room it did not have.
// UNIT_BOUNDARY_DESCRIPTION: publishes what a look saw only while the guard is still in its slot, and reports whether it did. A stop takes the set out of the slot and publishes the stopped state, so a look that read its blocks before the take would otherwise store a live grant over the stopped state afterwards, and an eviction thread could see a stopped guest as granted until the disk is frozen. The slot's own lock orders the stop's clear with every publication, and is held across the check and the store and nothing more, so a stop still never waits on a trim or a sync.
fn publish_while_running(granted: bool, room: u64, held: u64) -> bool {
    let slot = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
    if slot.is_none() {
        return false;
    }
    publish(granted, room, held);
    true
}

fn take_pool_guard(mut progress: impl FnMut()) -> Option<Guard> {
    let taken = loop {
        match POOL_GUARD.try_lock() {
            Ok(mut slot) => {
                let taken = slot.take();
                publish(false, 0, 0);
                break taken;
            }
            // UNIT_BOUNDARY_DESCRIPTION: a guard move holds the mutex across a preallocation, which is unbounded work on a loaded disk, and the host cuts a machine down after 5 s without a progress frame, so the stop reports progress while it waits instead of waiting silently.
            Err(std::sync::TryLockError::WouldBlock) => {
                progress();
                std::thread::sleep(PROGRESS_SILENCE);
            }
            // UNIT_BOUNDARY_DESCRIPTION: a panic elsewhere poisoned the slot, so its guard is recovered rather than waited for; the set is taken and the state cleared under it exactly as on the clean path, since a stop that detached the guard must not leave a live state behind whichever way it got the lock.
            Err(std::sync::TryLockError::Poisoned(poisoned)) => {
                let mut slot = poisoned.into_inner();
                let taken = slot.take();
                publish(false, 0, 0);
                break taken;
            }
        }
    };
    taken
}

fn statvfs(path: &Path) -> Option<libc::statvfs> {
    let path = cstring(path.as_os_str()).ok()?;
    // SAFETY: statvfs is plain old data, and all-zero bytes are a valid value of it.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `path` is NUL-terminated and lives for the call, and `stat` is a live, writable statvfs.
    let rc = unsafe { libc::statvfs(path.as_ptr(), &mut stat) };
    (rc == 0).then_some(stat)
}

// UNIT_BOUNDARY_DESCRIPTION: what the guard last published about the guest, as one value: whether a grant holds it, the room its guard leaves it, and the blocks its guard holds. It is written and read under one lock and never field by field, so a reader has one whole state, never a grant from one look beside the blocks of another — which is how a guest with a healthy 4 GiB grant of a 100 GiB claim came to be read as a disk with 4 % free and swept ten-minutes deep. The lock holds a publication and nothing more: the guard takes its look with several reads of its own and no lock against eviction, so a reader can still see the state before a look and then the one after it, which is what `pressure` discards its reading for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
struct GuestState {
    granted: bool,
    room: u64,
    held: u64,
}

static POOL_STATE: std::sync::Mutex<GuestState> = std::sync::Mutex::new(GuestState {
    granted: false,
    room: 0,
    held: 0,
});

fn publish(granted: bool, room: u64, held: u64) {
    *POOL_STATE.lock().unwrap_or_else(|e| e.into_inner()) = GuestState {
        granted,
        room,
        held,
    };
}

fn guest_state() -> GuestState {
    *POOL_STATE.lock().unwrap_or_else(|e| e.into_inner())
}

// UNIT_BOUNDARY_DESCRIPTION: what a pass decides on: the guest's state, and the free share of its disk with the guard's blocks counted back as free while no grant holds it (free_share). The disk is read between two whole reads of the state, and the reading is taken only when the state did not move across it: a guard that grew while statvfs ran would otherwise be credited by the state that came before its blocks were held, and the disk would read as short while the guest has room. None when the state moved under the reading: the next look, a minute later, reads both again.
struct Pressure {
    state: GuestState,
    share: Option<u64>,
}

fn pressure(path: &Path) -> Option<Pressure> {
    let state = guest_state();
    let stat = statvfs(path)?;
    (guest_state() == state).then(|| Pressure {
        share: free_share(&stat, state.held, state.granted),
        state,
    })
}

// UNIT_BOUNDARY_DESCRIPTION: whether a pass may go on deleting: the shortage it was started for, read again from one state, still calls for it, and the bytes it is to free are not yet free (EvictionPass::continues). A grant that comes back ends the pass its absence started where it stands, and so does a claim the runner no longer calls short. Each kind is held to its own rule: a disk pass is measured against its goal and not the lower level a fresh pass starts at, so it goes on until the disk has its reserve back; a request is the same request, with the same byte target, as the one the pass serves; and a spent grant is still spent, which a pass already under way does not count as swept.
fn pass_stands(
    pass: &EvictionPass,
    state: GuestState,
    share: Option<u64>,
    request: Option<&ClaimRequest>,
    run: PassRun<'_>,
) -> bool {
    pass.continues(share, run.freed)
        && match pass.kind {
            EvictionKind::Disk => !state.granted,
            EvictionKind::Claim | EvictionKind::Grant => eviction_pass(
                state.granted,
                state.room,
                share,
                request,
                run.served,
                run.swept_at,
                run.now,
            )
            .is_some_and(|again| again.kind == pass.kind && again.bytes == pass.bytes),
        }
}

// UNIT_BOUNDARY_DESCRIPTION: what a pass serves and how far it has got: the request id it was started for, the last request the runner was served, the last time a spent grant's pass ran, the time of this look, and the bytes this pass has freed so far.
#[derive(Clone, Copy)]
struct PassRun<'a> {
    started: Option<&'a str>,
    served: Option<&'a str>,
    swept_at: Option<u64>,
    now: u64,
    freed: u64,
}

// UNIT_BOUNDARY_DESCRIPTION: whether the pass may delete this entry, read at the entry and not once for the pass: the guest's state and the disk (pressure) and the runner's request (claim_request) are read again now, and a pass that cannot read either, a request the runner has cleared, and a request replaced with another or with another byte target all end the pass where it stands — what such a pass would delete is not what it was started for. Everything else is pass_stands.
fn entry_stands(pass: &EvictionPass, home: &Path, request_at: &Path, run: PassRun<'_>) -> bool {
    let Some(pressure) = pressure(home) else {
        return false;
    };
    let request = claim_request(request_at);
    if pass.kind == EvictionKind::Claim
        && run.started != request.as_ref().map(|request| request.id.as_str())
    {
        return false;
    }
    pass_stands(pass, pressure.state, pressure.share, request.as_ref(), run)
}

// UNIT_BOUNDARY_DESCRIPTION: the smaller of the disk's free share of blocks and of inodes, with the guard's own blocks counted back as free while no grant holds the guest (pressure). A filesystem with a fixed inode count can run out of inodes with most of its space free under a home of many small files (dependency trees, checkouts), and a write then fails with "no space left on device" all the same; btrfs reports no inode count, and is judged by its blocks. The share says nothing about a granted guest's room: its disk is the owner's whole claim and the guard keeps the free space down to the grant, which the guard counts in bytes (pool_guard::eviction_pass).
#[allow(clippy::unnecessary_cast)]
fn free_share(stat: &libc::statvfs, held: u64, granted: bool) -> Option<u64> {
    let share = |free: u64, total: u64| (total > 0).then(|| free * 100 / total);
    let blocks = share(
        if granted {
            stat.f_bavail as u64
        } else {
            (stat.f_bavail as u64).saturating_add(held / (stat.f_frsize as u64).max(1))
        },
        stat.f_blocks as u64,
    )?;
    Some(
        share(stat.f_favail as u64, stat.f_files as u64)
            .map_or(blocks, |inodes| blocks.min(inodes)),
    )
}

// UNIT_BOUNDARY_DESCRIPTION: whether the home has less than guest::HOME_FULL_BYTES or guest::HOME_FULL_INODES left, so an agent that crashed for want of inodes is reported full as one that ran out of space is. A filesystem that reports no inode count at all is judged by its space alone.
fn home_full(path: &Path) -> bool {
    statvfs(path).is_some_and(|stat| {
        #[allow(clippy::unnecessary_cast)]
        let (bytes, inodes, files) = (
            (stat.f_bavail as u64).saturating_mul(stat.f_frsize as u64),
            stat.f_favail as u64,
            stat.f_files as u64,
        );
        bytes < guest::HOME_FULL_BYTES || (files > 0 && inodes < guest::HOME_FULL_INODES)
    })
}

// UNIT_BOUNDARY_DESCRIPTION: a directory an image's boot may keep its extracted trust store in rather than rebuilding it, named to the entrypoint in TRUST_CACHE_ENV. It is a plain directory of the root, so it lasts as long as the root does: an extracted trust store belongs to the image that extracted it, and a new image starts with none.
fn offer_trust_cache() -> Option<PathBuf> {
    let dir = Path::new(TRUST_CACHE_PATH);
    if let Err(e) = mkdir_all(dir) {
        logf!("WARNING: no trust cache directory ({e}); the image re-extracts its CA store every boot");
        return None;
    }
    Some(dir.to_path_buf())
}

// UNIT_BOUNDARY_DESCRIPTION: the disk's root stays mounted only as long as the boot needs it. Everything the image may keep is on it under other mounts by now — its home and the root's layers — and an open file such as the boot log keeps working once the mount is gone. Left mounted, the disk's root lets anything in the guest write outside HOME and past its root, straight into the record of which image wrote that root or the platform's own state.
fn leave_disk(root: &Path) {
    if let Err(e) = unmount_detached(root) {
        logf!(
            "WARNING: detaching the disk from {} ({e}); the image can still write to it outside {}",
            root.display(),
            guest::AGENT_HOME
        );
        return;
    }
    let _ = fs::remove_dir(root);
}

// UNIT_BOUNDARY_DESCRIPTION: stop_propagation left every mount a slave or private, and a container runtime or a cluster inside the guest needs its root shared: the kubelet refuses to start on a root that is not, and a bind mount made for one container would not reach another. Mounts made in this guest's namespace still do not reach smolvm's, because a slave never propagates back to its master.
fn share_mounts() {
    if let Err(e) = mount(
        Path::new(""),
        Path::new("/"),
        libc::MS_REC | libc::MS_SHARED,
    ) {
        logf!("WARNING: sharing the mount tree ({e}); a container runtime in the guest may refuse to start");
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the first boot seeds the home from whatever the image ships there, so a home an image baked is the home the agent starts from — or, for an agent moved here from the container backend, from the seed of its old volume the runner put in the share. Every later boot finds the store and mounts it as it is. `seeded_before` is the runner's record that this machine's disk has held a home; a disk that has lost it is refused rather than seeded again.
fn persist_home(root: &Path, seeded_before: bool, expected: Option<&SeedDigest>) {
    let path = Path::new(guest::AGENT_HOME);
    let store = guest::agent_store(root);
    if let Err(e) = prepare_home(
        path,
        Path::new(guest::SHARE_SEED_FILE),
        &store,
        seeded_before,
        expected,
    ) {
        fatal!("seeding {} onto the disk: {e}", path.display());
    }
    if let Err(e) = mountpoint(path) {
        fatal!("creating the guest mountpoint {}: {e}", path.display());
    }
    if let Err(e) = mount(&store, path, libc::MS_BIND) {
        fatal!("mounting {} from the disk: {e}", path.display());
    }
    announce(&format!("the home is on the disk at {}", path.display()));
}

// UNIT_BOUNDARY_DESCRIPTION: the home's mountpoint as a directory of the root. An image may ship the home as a link, to /root for example, and a bind onto a link lands wherever the link points. The link is replaced, so the disk is mounted at the home and nowhere else.
fn mountpoint(path: &Path) -> io::Result<()> {
    if fs::symlink_metadata(path).is_ok_and(|info| info.is_symlink()) {
        logf!(
            "{} is a link in the image; replacing it with a directory so the home is on the disk",
            path.display()
        );
        fs::remove_file(path)?;
    }
    mkdir_all(path)
}

// UNIT_BOUNDARY_DESCRIPTION: seeds the store once, on the boot that finds none. A seed in the share wins over the image's home, because it is the agent's own home from before the move; a store that exists is never touched, even with a seed still in the share, since it already holds everything the agent did since. When the runner expects a seed, the image's home is never the fallback: a store is restored from exactly that seed or the boot fails, and a store that exists boots only if it was restored from that seed. A migration whose seed went missing then fails where it is seen, instead of booting the image's home and being taken for done.
fn prepare_home(
    home: &Path,
    archive: &Path,
    store: &Path,
    seeded_before: bool,
    expected: Option<&SeedDigest>,
) -> io::Result<()> {
    let record = seeded_from_path(store);
    let linked = fs::symlink_metadata(store).is_ok_and(|info| info.is_symlink());
    if linked {
        logf!(
            "WARNING: the home store on the disk is a link, made by an older platform-init from an image whose {} is a link, so the home was never on the disk. Seeding it again from what {} holds now",
            home.display(),
            home.display()
        );
    }
    if !linked && !must_seed(store, seeded_before)? {
        return match expected {
            Some(expected) => restored_from(&record, expected),
            None => Ok(()),
        };
    }
    match fs::metadata(archive) {
        Ok(info) => {
            if let Some(expected) = expected.filter(|e| e.bytes != info.len()) {
                return Err(io::Error::other(format!(
                    "the seed in the share is {} bytes, but the runner expects seed {} of {} bytes. Refusing to restore the home from it",
                    info.len(),
                    expected.sha256,
                    expected.bytes
                )));
            }
            logf!("seeding {} from {}", home.display(), archive.display());
            let used = seed_from_archive(archive, home, store, expected, &record)?;
            logf!("seeded {} from seed {used}", home.display());
            Ok(())
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => match expected {
            Some(expected) => Err(io::Error::other(format!(
                "the runner expects this home to be restored from seed {}, and the share holds no seed. Refusing to seed it from the image instead",
                expected.sha256
            ))),
            None => seed(home, store),
        },
        Err(e) => Err(e),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the seed the runner put in the share as the one the home must come from, or none when the share names none. A record that is there but cannot be read is an error, because guessing would either boot the image's home or refuse a good one.
fn expected_seed(path: &Path) -> io::Result<Option<SeedDigest>> {
    match fs::read_to_string(path) {
        Ok(text) => SeedDigest::parse(&text).map(Some).ok_or_else(|| {
            io::Error::other(format!(
                "{} holds {:?}, which is not a SHA-256 and a byte count",
                path.display(),
                text.trim()
            ))
        }),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: where the disk records the seed its store was restored from: the system store beside the agent store, so the agent's own home cannot hold a file of that name.
fn seeded_from_path(store: &Path) -> PathBuf {
    guest::system_store(
        store.parent().unwrap_or_else(|| Path::new("/")),
        guest::SEEDED_FROM_FILE,
    )
}

// UNIT_BOUNDARY_DESCRIPTION: a store that exists while a seed is expected is a boot after the one that restored it — the controller keeps expecting the seed until it has seen the guest answer. It boots only if the disk records that very seed; any other home, the image's included, is not the one the migration brought.
fn restored_from(record: &Path, expected: &SeedDigest) -> io::Result<()> {
    let recorded = match fs::read_to_string(record) {
        Ok(text) => text.trim().to_string(),
        Err(e) if e.kind() == io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e),
    };
    if recorded == expected.sha256 {
        return Ok(());
    }
    let from = if recorded.is_empty() {
        "no seed".to_string()
    } else {
        format!("seed {recorded}")
    };
    Err(io::Error::other(format!(
        "the home on the disk was restored from {from}, but the runner expects seed {}. Refusing to boot a home the migration did not bring",
        expected.sha256
    )))
}

// UNIT_BOUNDARY_DESCRIPTION: smolvm formats a storage disk it cannot mount, and a disk it formatted has no store, exactly like a disk that was never seeded. Seeding that disk would boot the agent on an empty home and report it healthy. When the runner says this disk has held a home before, a missing store is therefore the loss of that home, and the boot stops so the loss is seen.
fn must_seed(store: &Path, seeded_before: bool) -> io::Result<bool> {
    let seed = needs_seed(store)
        .map_err(|e| io::Error::new(e.kind(), format!("reading it on the disk: {e}")))?;
    if seed && seeded_before {
        return Err(io::Error::other(
            "the agent's home is missing from a disk that held it before, so the disk was reformatted or lost it. Refusing to boot on a fresh home that would look like the old one",
        ));
    }
    Ok(seed)
}

fn needs_seed(store: &Path) -> io::Result<bool> {
    match fs::metadata(store) {
        Ok(_) => Ok(false),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(true),
        Err(e) => Err(e),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the copy lands beside its destination and is renamed into place, so a boot interrupted halfway leaves no half-seeded store to be mistaken for a complete one: the next boot finds nothing and seeds again. A home the image ships as a link is followed, and only there: the store is always a directory of the disk, holding what the link points at, because a store that is itself a link would put the bind, and so the agent's work, back on the root an image update discards.
fn seed(from: &Path, store: &Path) -> io::Result<()> {
    stage(store, |staged| match fs::metadata(from) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => mkdir_all(staged),
        Err(e) => Err(e),
        Ok(source) if source.is_dir() => copy_tree(from, staged, &source),
        Ok(_) => Err(io::Error::other(format!(
            "{} is not a directory in the image",
            from.display()
        ))),
    })
}

// UNIT_BOUNDARY_DESCRIPTION: restores the store from the seed and answers with the seed's SHA-256, hashed as it was read, so the check costs no second pass over a home of many GiB. A seed that is not the one expected fails before its store is renamed into place. The disk's record of the seed is written before that rename too, so no store restored from a seed is ever without it.
fn seed_from_archive(
    archive: &Path,
    home: &Path,
    store: &Path,
    expected: Option<&SeedDigest>,
    record: &Path,
) -> io::Result<String> {
    let mut used = String::new();
    stage(store, |staged| {
        let read = extract(archive, home, staged)?;
        if let Some(expected) = expected.filter(|e| **e != read) {
            return Err(io::Error::other(format!(
                "the seed in the share has SHA-256 {} and {} bytes, but the runner expects seed {} of {} bytes. Refusing to restore the home from it",
                read.sha256, read.bytes, expected.sha256, expected.bytes
            )));
        }
        write_record(record, read.sha256.as_bytes())?;
        used = read.sha256;
        Ok(())
    })?;
    Ok(used)
}

// UNIT_BOUNDARY_DESCRIPTION: a small file replaced whole: written beside itself, flushed and renamed over, and the directory flushed after the rename, so a boot cut short leaves the old record or the new one, also on a disk with no journal.
fn write_record(path: &Path, body: &[u8]) -> io::Result<()> {
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    mkdir_all(parent)?;
    let staged = with_suffix(path, ".new");
    let mut file = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(0o644)
        .open(&staged)?;
    file.write_all(body)?;
    file.sync_all()?;
    close(file)?;
    fs::rename(&staged, path)?;
    File::open(parent)?.sync_all()
}

// UNIT_BOUNDARY_DESCRIPTION: the seed's reader, counting and hashing every byte the tar reader takes from it.
struct Hashing<R> {
    inner: R,
    hasher: Sha256,
    bytes: u64,
}

impl<R: io::Read> io::Read for Hashing<R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.hasher.update(&buf[..n]);
        self.bytes += n as u64;
        Ok(n)
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the staged tree is flushed to the disk before the rename, and the directory that holds the store after it, so the store is whole on the disk once it has its name. A store that exists is never seeded again, so a stop before the data reached the disk — on a disk with no journal most of all — would otherwise leave the name over files that were lost, and the next boot would take it as the agent's home. A store an older boot made a link is swapped with the staged tree in one rename and removed after: a boot cut short before the swap finds the link and seeds again, where one that found no store would refuse the disk as a lost home.
fn stage(store: &Path, fill: impl FnOnce(&Path) -> io::Result<()>) -> io::Result<()> {
    let parent = store
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or(Path::new("."));
    mkdir_all(parent)?;
    let staged = with_suffix(store, ".seeding");
    remove_all(&staged)?;
    if subvolume_root(parent) {
        if let Some(name) = staged.file_name() {
            vm::ensure_subvolume(parent, &name.to_string_lossy())?;
        }
    }
    if let Err(e) = fill(&staged).and_then(|()| flush_filesystem(&staged)) {
        let _ = remove_all(&staged);
        return Err(e);
    }
    if fs::symlink_metadata(store).is_ok_and(|info| info.is_symlink()) {
        exchange(&staged, store)?;
        fs::remove_file(&staged)?;
    } else {
        fs::rename(&staged, store)?;
    }
    File::open(parent)?.sync_all()
}

// UNIT_BOUNDARY_DESCRIPTION: whether `dir` is the root of a btrfs subvolume, as the disk's top is in the subvolume layout. A store staged there is staged as a subvolume of its own, so the home it becomes is one too; a store that existed before its seed would be taken for a seeded home (needs_seed). The root of every btrfs subvolume is inode 256.
fn subvolume_root(dir: &Path) -> bool {
    const BTRFS_SUPER_MAGIC: i64 = 0x9123_683E;
    let Ok(path) = cstring(dir.as_os_str()) else {
        return false;
    };
    // SAFETY: a zeroed statfs is a valid value for the kernel to fill, and `path` is NUL-terminated; both outlive the call.
    let mut fs_info: libc::statfs = unsafe { std::mem::zeroed() };
    let btrfs = unsafe { libc::statfs(path.as_ptr(), &mut fs_info) } == 0
        && fs_info.f_type as i64 == BTRFS_SUPER_MAGIC;
    btrfs && fs::metadata(dir).is_ok_and(|info| info.ino() == 256)
}

fn exchange(a: &Path, b: &Path) -> io::Result<()> {
    let a = cstring(a.as_os_str())?;
    let b = cstring(b.as_os_str())?;
    // SAFETY: both paths are NUL-terminated strings that outlive the call, and AT_FDCWD resolves them as relative to the working directory, as rename(2) would.
    let rc = unsafe {
        libc::renameat2(
            libc::AT_FDCWD,
            a.as_ptr(),
            libc::AT_FDCWD,
            b.as_ptr(),
            libc::RENAME_EXCHANGE,
        )
    };
    succeeded(rc == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: flushes everything written to the filesystem that holds `path`. One syncfs covers a whole seeded tree, where an fsync per file would cost a call for each of them.
fn flush_filesystem(path: &Path) -> io::Result<()> {
    let dir = File::open(path)?;
    // SAFETY: syncfs(2) reads no memory, and `dir` keeps its descriptor open for the call.
    succeeded(unsafe { libc::syncfs(dir.as_raw_fd()) } == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: restores a seed into `to` as copy_tree reproduces an image's home: owner and mode from each entry, the mode set after the entry exists so the umask cannot drop a bit, and symlinks recreated as symlinks and never followed. Times are restored too, since they are part of what an agent's tools read, such as a build that compares them. Directories get their mode and time last, deepest first: a directory's time moves as entries are written into it, and a read-only one would refuse them. A sparse entry gets its holes back (see write_sparse). The seed comes from a volume the agent could write to, so every name is checked before it is used — an absolute name or a `..`, in an entry's name or in a hard link's target, or a path through a symlink the seed itself put there could each write outside the store, and any of them fails the whole seed. A symlink's own target is restored as it was, absolute or not: a home holds absolute links to places inside itself, and nothing here writes through a link, so a target cannot take a write outside the store. Devices and fifos are skipped, as copy_tree skips them. A seed with no entry for the home itself gives the store the owner and mode of the image's home, as seeding from the image would.
fn extract(archive: &Path, home: &Path, to: &Path) -> io::Result<SeedDigest> {
    mkdir_all(to)?;
    let mut dirs: Vec<(PathBuf, u32, u64)> = Vec::new();
    let mut rooted = false;
    let mut reader = tar::Archive::new(Hashing {
        inner: File::open(archive)?,
        hasher: Sha256::new(),
        bytes: 0,
    });
    for entry in reader.entries()? {
        let mut entry = entry?;
        let name = entry.path()?.into_owned();
        let relative = inside(&name)?;
        let target = to.join(&relative);
        let kind = entry.header().entry_type();
        let header = entry.header();
        let mode = header.mode()? & 0o7777;
        let uid = id_of(header.uid()?)?;
        let gid = id_of(header.gid()?)?;
        let mtime = header.mtime()?;
        if relative.as_os_str().is_empty() && !kind.is_dir() {
            return Err(refused(
                &name,
                "names the home itself as something other than a directory",
            ));
        }
        no_symlink_between(to, &relative, &name)?;
        if let Some(parent) = target.parent() {
            mkdir_all(parent)?;
        }
        match kind {
            tar::EntryType::Directory => {
                if relative.as_os_str().is_empty() {
                    rooted = true;
                } else {
                    make_dir(&target)?;
                }
                std::os::unix::fs::lchown(&target, Some(uid), Some(gid))?;
                dirs.push((target, mode, mtime));
                continue;
            }
            tar::EntryType::Regular | tar::EntryType::Continuous | tar::EntryType::GNUSparse => {
                clear(&target)?;
                let mut file = OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .mode(0o600)
                    .open(&target)?;
                let written = if kind == tar::EntryType::GNUSparse {
                    write_sparse(&mut entry, &mut file)
                } else {
                    io::copy(&mut entry, &mut file).map(drop)
                };
                if let Err(e) = written {
                    let _ = close(file);
                    return Err(e);
                }
                close(file)?;
            }
            tar::EntryType::Symlink => {
                let link = entry
                    .link_name()?
                    .ok_or_else(|| refused(&name, "is a symlink with no target"))?;
                clear(&target)?;
                std::os::unix::fs::symlink(link, &target)?;
            }
            tar::EntryType::Link => {
                let link = entry
                    .link_name()?
                    .ok_or_else(|| refused(&name, "is a hard link with no target"))?
                    .into_owned();
                let linked = inside(&link)?;
                no_symlink_between(to, &linked, &link)?;
                clear(&target)?;
                fs::hard_link(to.join(linked), &target)?;
                continue;
            }
            _ => {
                logf!(
                    "WARNING: not seeding {}, which is neither a file, a directory nor a symlink",
                    name.display()
                );
                continue;
            }
        }
        std::os::unix::fs::lchown(&target, Some(uid), Some(gid))?;
        if kind != tar::EntryType::Symlink {
            fs::set_permissions(&target, fs::Permissions::from_mode(mode))?;
        }
        set_mtime(&target, mtime)?;
    }
    if !rooted {
        if let Ok(info) = fs::metadata(home) {
            std::os::unix::fs::lchown(to, Some(info.uid()), Some(info.gid()))?;
            dirs.push((to.to_path_buf(), info.mode() & 0o7777, info.mtime() as u64));
        }
    }
    for (dir, mode, mtime) in dirs.iter().rev() {
        fs::set_permissions(dir, fs::Permissions::from_mode(*mode))?;
        set_mtime(dir, *mtime)?;
    }
    let mut read = reader.into_inner();
    io::copy(&mut read, &mut io::sink())?;
    Ok(SeedDigest {
        sha256: hex::encode(read.hasher.finalize()),
        bytes: read.bytes,
    })
}

// UNIT_BOUNDARY_DESCRIPTION: the block a sparse entry is restored in. The tar reader hands over a hole as the zeros it reads as, so each block of zeros is skipped by a seek instead of written, and the length is set at the end so a hole at the end of the file is kept too. A file of 64 MiB with a few bytes of data takes a few blocks of the disk, as it did on its old volume, instead of 64 MiB.
const SPARSE_BLOCK: usize = 64 << 10;

fn write_sparse(entry: &mut impl io::Read, file: &mut File) -> io::Result<()> {
    let mut block = vec![0u8; SPARSE_BLOCK];
    let mut at: u64 = 0;
    loop {
        let mut filled = 0;
        while filled < block.len() {
            match entry.read(&mut block[filled..]) {
                Ok(0) => break,
                Ok(n) => filled += n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => {}
                Err(e) => return Err(e),
            }
        }
        if filled == 0 {
            break;
        }
        let chunk = &block[..filled];
        if chunk.iter().any(|b| *b != 0) {
            file.seek(SeekFrom::Start(at))?;
            file.write_all(chunk)?;
        }
        at += filled as u64;
    }
    file.set_len(at)
}

// UNIT_BOUNDARY_DESCRIPTION: a seed's name as a path below the store, or a refusal when it could leave it. `.` components are dropped, so `./.bashrc` and `.bashrc` are one name and `.` is the home itself.
fn inside(name: &Path) -> io::Result<PathBuf> {
    let mut relative = PathBuf::new();
    for part in name.components() {
        match part {
            Component::Normal(part) => relative.push(part),
            Component::CurDir => {}
            Component::RootDir | Component::ParentDir | Component::Prefix(_) => {
                return Err(refused(name, "leaves the home"));
            }
        }
    }
    Ok(relative)
}

// UNIT_BOUNDARY_DESCRIPTION: a symlink the seed itself created is a way out of the store for every later entry named through it, so no directory an entry is written through may be one. Components that do not exist yet are created as directories.
fn no_symlink_between(to: &Path, relative: &Path, name: &Path) -> io::Result<()> {
    let mut at = to.to_path_buf();
    for part in relative.parent().into_iter().flat_map(Path::components) {
        at.push(part);
        match fs::symlink_metadata(&at) {
            Ok(info) if info.file_type().is_symlink() => {
                return Err(refused(name, "is written through a symlink"));
            }
            Ok(_) => {}
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e),
        }
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: a later entry of one name replaces an earlier one, as tar itself unpacks, but never a directory: replacing one would drop everything the seed already put in it.
fn clear(target: &Path) -> io::Result<()> {
    match fs::symlink_metadata(target) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(e),
        Ok(info) if info.is_dir() => Err(refused(target, "is already a directory")),
        Ok(_) => fs::remove_file(target),
    }
}

fn make_dir(target: &Path) -> io::Result<()> {
    match fs::symlink_metadata(target) {
        Ok(info) if info.is_dir() => Ok(()),
        Ok(_) => {
            fs::remove_file(target)?;
            mkdir_all(target)
        }
        Err(e) if e.kind() == io::ErrorKind::NotFound => mkdir_all(target),
        Err(e) => Err(e),
    }
}

fn id_of(id: u64) -> io::Result<u32> {
    u32::try_from(id).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("owner {id} does not fit a uid"),
        )
    })
}

fn refused(name: &Path, why: &str) -> io::Error {
    io::Error::new(
        io::ErrorKind::InvalidData,
        format!("the seed's entry {} {why}", name.display()),
    )
}

// UNIT_BOUNDARY_DESCRIPTION: sets an entry's modification time without following it, so a symlink gets its own time and its target keeps its own. The access time is left as it is.
fn set_mtime(path: &Path, mtime: u64) -> io::Result<()> {
    let path = cstring(path.as_os_str())?;
    let times = [
        libc::timespec {
            tv_sec: 0,
            tv_nsec: libc::UTIME_OMIT,
        },
        libc::timespec {
            tv_sec: libc::time_t::try_from(mtime).unwrap_or(libc::time_t::MAX),
            tv_nsec: 0,
        },
    ];
    // SAFETY: the path is a NUL-terminated string that outlives the call, and `times` is the two-element array utimensat(2) reads.
    let rc = unsafe {
        libc::utimensat(
            libc::AT_FDCWD,
            path.as_ptr(),
            times.as_ptr(),
            libc::AT_SYMLINK_NOFOLLOW,
        )
    };
    succeeded(rc == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: ownership and mode are copied, not just content. An image's home belongs to the user its harness runs as, and a tree reproduced as root's would leave that user unable to write its own home. Mode is set after the entry exists rather than at creation, because creation masks it through the umask this process inherited — which would quietly drop the group-write, setgid and sticky bits an image relies on, once, on the only boot that seeds. Sockets, devices and fifos are skipped: they are not state an agent carries across a boot, and reproducing them needs privileges this copy should not assume.
fn copy_tree(from: &Path, to: &Path, info: &fs::Metadata) -> io::Result<()> {
    let kind = info.file_type();
    if kind.is_symlink() {
        std::os::unix::fs::symlink(fs::read_link(from)?, to)?;
    } else if kind.is_dir() {
        if let Err(e) = DirBuilder::new().mode(info.mode() & 0o777).create(to) {
            if e.kind() != io::ErrorKind::AlreadyExists {
                return Err(e);
            }
        }
        let mut entries = fs::read_dir(from)?.collect::<io::Result<Vec<_>>>()?;
        entries.sort_by_key(|entry| entry.file_name());
        for entry in entries {
            let child = entry.metadata()?;
            copy_tree(&entry.path(), &to.join(entry.file_name()), &child)?;
        }
    } else if kind.is_file() {
        copy_file(from, to, info.mode() & 0o777)?;
    } else {
        logf!(
            "WARNING: not seeding {}, which is neither a file, a directory nor a symlink",
            from.display()
        );
        return Ok(());
    }
    std::os::unix::fs::lchown(to, Some(info.uid()), Some(info.gid()))?;
    if kind.is_symlink() {
        return Ok(());
    }
    fs::set_permissions(to, fs::Permissions::from_mode(info.mode() & 0o7777))
}

fn copy_file(from: &Path, to: &Path, mode: u32) -> io::Result<()> {
    let mut source = File::open(from)?;
    let mut destination = OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .mode(mode)
        .open(to)?;
    if let Err(e) = io::copy(&mut source, &mut destination) {
        let _ = close(destination);
        return Err(e);
    }
    close(destination)
}

// UNIT_BOUNDARY_DESCRIPTION: read-only is a property of the mount and not of the bind, so it takes a second call. A bind that cannot be made read-only is still a working bind, and what it exposes is a share the guest cannot write to anyway.
fn bind_read_only(from: &Path, to: &Path) -> io::Result<()> {
    mount(from, to, libc::MS_BIND)?;
    if let Err(e) = mount(
        Path::new(""),
        to,
        libc::MS_BIND | libc::MS_REMOUNT | libc::MS_RDONLY,
    ) {
        logf!(
            "WARNING: {} stays writable in this guest ({e})",
            to.display()
        );
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: an image's launch record may name a bare command, which a container runtime would resolve against PATH — so this resolves it the same way rather than failing on an entrypoint that works everywhere else. The search path is passed in rather than read here, so the caller decides which environment it is.
fn look_path(command: &OsStr, search: Option<OsString>) -> io::Result<PathBuf> {
    let given = Path::new(command);
    if command.as_bytes().contains(&b'/') {
        executable(given)?;
        return Ok(given.to_path_buf());
    }
    let search = match search {
        Some(search) if !search.is_empty() => search,
        _ => OsString::from(DEFAULT_PATH),
    };
    std::env::split_paths(&search)
        .map(|dir| dir.join(command))
        .find(|candidate| executable(candidate).is_ok())
        .ok_or_else(|| io::Error::from(io::ErrorKind::NotFound))
}

fn executable(path: &Path) -> io::Result<()> {
    let info = fs::metadata(path)?;
    if info.is_dir() || info.permissions().mode() & 0o111 == 0 {
        return Err(io::Error::from(io::ErrorKind::PermissionDenied));
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the signals platform-init passes on to the image's entrypoint. It is the first process of the workload's PID namespace, and the kernel drops a signal sent to that process unless it takes the signal itself, so each of these is taken and sent on. SIGTERM, SIGINT and SIGQUIT also mean the workload is being stopped, so an entrypoint that exits after one is not started again.
const FORWARDED: [libc::c_int; 7] = [
    libc::SIGTERM,
    libc::SIGINT,
    libc::SIGQUIT,
    libc::SIGHUP,
    libc::SIGUSR1,
    libc::SIGUSR2,
    libc::SIGWINCH,
];
const STOPPING: [libc::c_int; 3] = [libc::SIGTERM, libc::SIGINT, libc::SIGQUIT];

// UNIT_BOUNDARY_DESCRIPTION: every signal platform-init handles is blocked in every thread and read with sigtimedwait instead, so none arrives while the boot is half done and none is lost to the thread that writes the boot log. It runs before that thread exists, because a thread takes its signal mask from the one that starts it. A handler that does nothing is installed as well, because a signal the first process of a PID namespace leaves at its default is dropped by the kernel. A child inherits the mask, so every child that outlives a moment is started unblocked.
fn block_signals() {
    // SAFETY: the sigset is initialised by sigemptyset before any other use, sigaction is given a zeroed struct naming a handler with the signature the kernel calls, and both calls read only the memory passed to them.
    unsafe {
        let set = handled_signals();
        libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
        let mut action: libc::sigaction = std::mem::zeroed();
        action.sa_sigaction = ignore_signal as extern "C" fn(libc::c_int) as usize;
        for signal in FORWARDED.iter().chain(&[libc::SIGCHLD]) {
            libc::sigaction(*signal, &action, std::ptr::null_mut());
        }
    }
}

extern "C" fn ignore_signal(_: libc::c_int) {}

// UNIT_BOUNDARY_DESCRIPTION: starts `command`'s child with no signal blocked. std clears the mask it inherited only when it forks, not when it uses posix_spawn, and a child that waits for SIGCHLD, as openrc-run does, then waits forever.
fn unblocked(command: &mut std::process::Command) -> &mut std::process::Command {
    use std::os::unix::process::CommandExt;
    // SAFETY: sigemptyset and sigprocmask are async-signal-safe and touch only the set on the child's stack.
    unsafe {
        command.pre_exec(|| {
            let mut set: libc::sigset_t = std::mem::zeroed();
            libc::sigemptyset(&mut set);
            succeeded(libc::sigprocmask(libc::SIG_SETMASK, &set, std::ptr::null_mut()) == 0)
        })
    }
}

fn handled_signals() -> libc::sigset_t {
    // SAFETY: sigemptyset initialises the set before sigaddset reads it, and a zeroed sigset_t is valid memory for both.
    unsafe {
        let mut set: libc::sigset_t = std::mem::zeroed();
        libc::sigemptyset(&mut set);
        for signal in FORWARDED.iter().chain(&[libc::SIGCHLD]) {
            libc::sigaddset(&mut set, *signal);
        }
        set
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the next signal, or nothing once `limit` passes.
fn next_signal(limit: std::time::Duration) -> Option<libc::c_int> {
    let set = handled_signals();
    let timeout = libc::timespec {
        tv_sec: libc::time_t::try_from(limit.as_secs()).unwrap_or(libc::time_t::MAX),
        tv_nsec: libc::c_long::from(limit.subsec_nanos()),
    };
    // SAFETY: sigtimedwait reads the set and the timeout it is given and writes no siginfo when passed null.
    let signal = unsafe { libc::sigtimedwait(&set, std::ptr::null_mut(), &timeout) };
    (signal > 0).then_some(signal)
}

// UNIT_BOUNDARY_DESCRIPTION: the image's entrypoint, with argv exactly as the image names it — argv[0] included, although the binary was resolved from PATH — in the working directory and environment this boot has built.
// UNIT_BOUNDARY_DESCRIPTION: the entrypoint's process, with the env of the launch record and nothing of platform-init's own: init.krun hands the init the VMM's settings, which are not the image's. A record without PATH gets the one a container runtime would search.
fn entrypoint(
    binary: &Path,
    command: &[OsString],
    env: &[(String, String)],
    trust: Option<&Path>,
) -> std::process::Command {
    use std::os::unix::process::CommandExt;
    let mut entrypoint = std::process::Command::new(binary);
    entrypoint.arg0(&command[0]).args(&command[1..]).env_clear();
    if !env.iter().any(|(key, _)| key == "PATH") {
        entrypoint.env("PATH", DEFAULT_PATH);
    }
    entrypoint.envs(env.iter().map(|(key, value)| (key, value)));
    if let Some(trust) = trust {
        entrypoint.env(TRUST_CACHE_ENV, trust);
    }
    unblocked(&mut entrypoint);
    entrypoint
}

// UNIT_BOUNDARY_DESCRIPTION: platform-init stays the parent of the image's entrypoint instead of becoming it. Nothing else in the guest starts the entrypoint again, so an entrypoint that exited would leave a machine that runs and answers nothing until the runner's unhealthy restart, ten minutes later; powering the guest off instead would lose the stop handshake with the host. So when the entrypoint exits, every process it left is ended, as a container restart would, and it is started again on the same root and the same home, after a delay that doubles while it keeps failing. Each exit is announced, so the machine's console says why the agent went away. Being PID 1, platform-init also reaps every orphan. A stop ends in vm::stopped, never in an exit: the guest's PID 1 may not exit.
fn supervise(
    binary: &Path,
    command: &[OsString],
    env: &[(String, String)],
    trust: Option<&Path>,
    openrc: bool,
) -> ! {
    let words: Vec<_> = command.iter().map(|word| word.to_string_lossy()).collect();
    let cgroup = if openrc { entrypoint_cgroup() } else { None };
    let mut delay = None;
    let mut stopping = false;
    loop {
        announce(&format!(
            "handing off to the image entrypoint [{}]",
            words.join(" ")
        ));
        let started = std::time::Instant::now();
        let mut start = entrypoint(binary, command, env, trust);
        if let Some(procs) = &cgroup {
            use std::os::unix::process::CommandExt;
            let procs = procs.as_raw_fd();
            // SAFETY: the child only calls write(2), which is async-signal-safe, on a descriptor the parent keeps open across the fork; "0" moves the writer itself.
            unsafe {
                start.pre_exec(move || succeeded(libc::write(procs, b"0".as_ptr().cast(), 1) == 1))
            };
        }
        let status = match start.spawn() {
            Ok(child) => wait_for(child.id(), &mut stopping),
            Err(e) if delay.is_none() => fatal!("starting {}: {e}", binary.display()),
            Err(e) => {
                announce(&format!("starting {}: {e}", binary.display()));
                NOT_STARTED
            }
        };
        let full = status != 0 && home_full(Path::new(guest::AGENT_HOME));
        announce(&format!(
            "the image entrypoint {} after {}s{}",
            exit_description(status),
            started.elapsed().as_secs(),
            if full {
                format!("; {}", guest::HOME_FULL)
            } else {
                String::new()
            }
        ));
        // UNIT_BOUNDARY_DESCRIPTION: with openrc the other processes are its services, which a restart of the entrypoint keeps, so only the entrypoint's cgroup is ended. A guest whose cgroup could not be made keeps what the old entrypoint left too, holding its ports.
        if !openrc {
            end_the_rest(&mut stopping);
        } else if cgroup.is_some() {
            end_cgroup(&mut stopping);
        }
        if stopping {
            stop(openrc);
        }
        let wait = restart_delay(delay, started.elapsed());
        delay = Some(wait);
        announce(&format!(
            "starting the image entrypoint again in {}s",
            wait.as_secs()
        ));
        if pause(wait, &mut stopping) {
            stop(openrc);
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the cgroup an openrc guest's entrypoint runs in, apart from openrc's services, so that whatever the entrypoint started can be ended without them, however it detached itself. Returns its cgroup.procs, open for the child to move itself into.
const ENTRYPOINT_CGROUP: &str = "/sys/fs/cgroup/entrypoint";

fn entrypoint_cgroup() -> Option<File> {
    let cgroup = Path::new(ENTRYPOINT_CGROUP);
    match mkdir_all(cgroup).and_then(|()| {
        OpenOptions::new()
            .write(true)
            .open(cgroup.join("cgroup.procs"))
    }) {
        Ok(procs) => Some(procs),
        Err(e) => {
            announce(&format!("WARNING: making the entrypoint's cgroup {ENTRYPOINT_CGROUP} ({e}); a restart of the entrypoint ends none of what it started"));
            None
        }
    }
}

fn end_cgroup(stopping: &mut bool) {
    let cgroup = Path::new(ENTRYPOINT_CGROUP);
    if let Err(e) = fs::write(cgroup.join("cgroup.kill"), "1") {
        announce(&format!("WARNING: ending the entrypoint's cgroup: {e}"));
        return;
    }
    let deadline = std::time::Instant::now() + END_GRACE;
    while fs::read_to_string(cgroup.join("cgroup.procs"))
        .is_ok_and(|procs| !procs.trim().is_empty())
        && std::time::Instant::now() < deadline
    {
        reap();
        if let Some(signal) = next_signal(REAP_INTERVAL / 10) {
            on_signal(signal, stopping);
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the end of the workload once its entrypoint has exited on a stop: openrc's services are stopped by openrc first, so each gets its own stop, and whatever is left is ended after.
fn stop(openrc: bool) -> ! {
    if openrc {
        // UNIT_BOUNDARY_DESCRIPTION: the shutdown's start and the stop's kill are one decision, and a child that lost that race stops nothing, so it is ended rather than waited on.
        match vm::begin_shutdown(|| spawn_openrc("shutdown", &[])) {
            vm::Begun::Started(shutdown) => finish_openrc("shutdown", shutdown, &mut true),
            vm::Begun::Refused => {
                logf!("the workload was already killed; openrc shutdown would stop no service")
            }
            vm::Begun::TooLate(shutdown) => abandon_shutdown(shutdown),
        }
        end_the_rest(&mut true);
    }
    flush_home_on_stop();
    vm::stopped()
}

// UNIT_BOUNDARY_DESCRIPTION: an openrc shutdown that started only after the kill stops nothing, so it is dropped rather than waited on. Waiting on the direct child would hold the supervisor exactly where it is already behind, and a child a stop already gave up on can sit in uninterruptible I/O for as long as its storage wants. Nothing is signalled here either: the shutdown may have forked its own children by then, and one pid is not its tree. `end_the_rest` ends the whole namespace under END_GRACE and reaps it, this child included, since the init is the reaper of every child it has.
fn abandon_shutdown(shutdown: Option<std::process::Child>) {
    if shutdown.is_some() {
        logf!("the stop was killed while openrc shutdown started; its tree is ended with the rest");
    }
    drop(shutdown);
}

// UNIT_BOUNDARY_DESCRIPTION: writes the agent's home out to the disk once the workload has stopped, before the guest is quiesced and powered off. A stop asks smolvm to quiesce the disk, and a runner may be stopping a machine an older smolvm started, whose guest agent may not confirm it; the runner then powers the guest off. Flushing here means that power-off never costs what the agent last wrote, whatever version the host runs.
fn flush_home_on_stop() {
    if let Err(e) = flush_filesystem(Path::new(guest::AGENT_HOME)) {
        announce(&format!(
            "flushing {} before the stop: {e}",
            guest::AGENT_HOME
        ));
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the wait status of an entrypoint that could not be started at all: exit status 127, which is what a shell reports for a command it cannot run.
const NOT_STARTED: libc::c_int = 127 << 8;

// UNIT_BOUNDARY_DESCRIPTION: how often the wait loops look for exited processes without being woken. A SIGCHLD for every exit is not guaranteed, because the kernel merges signals that arrive while one is pending.
const REAP_INTERVAL: std::time::Duration = std::time::Duration::from_secs(1);

// UNIT_BOUNDARY_DESCRIPTION: how long the processes the entrypoint left get to exit after SIGTERM, and then after SIGKILL, before the entrypoint is started again anyway.
const END_GRACE: std::time::Duration = std::time::Duration::from_secs(5);

// UNIT_BOUNDARY_DESCRIPTION: the delay before the entrypoint is started again. It starts at a second and doubles up to a minute while the entrypoint keeps exiting soon after it starts, so an image that cannot start does not spin the guest. One that ran for a minute or more had a working start, so its next start waits the least again.
const FIRST_RESTART_DELAY: std::time::Duration = std::time::Duration::from_secs(1);
const MAX_RESTART_DELAY: std::time::Duration = std::time::Duration::from_secs(60);
const STABLE_RUN: std::time::Duration = std::time::Duration::from_secs(60);

fn restart_delay(
    previous: Option<std::time::Duration>,
    ran: std::time::Duration,
) -> std::time::Duration {
    match previous {
        Some(previous) if ran < STABLE_RUN => (previous * 2).min(MAX_RESTART_DELAY),
        _ => FIRST_RESTART_DELAY,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: waits for the entrypoint to exit, reaping every orphan meanwhile, and passes each forwarded signal on to it. The result is the entrypoint's wait status.
fn wait_for(pid: u32, stopping: &mut bool) -> libc::c_int {
    let pid = libc::pid_t::try_from(pid).unwrap_or(libc::pid_t::MAX);
    loop {
        let (exited, _) = reap();
        if let Some(&(_, status)) = exited.iter().find(|(exited, _)| *exited == pid) {
            return status;
        }
        if let Some(signal) = next_signal(REAP_INTERVAL) {
            if on_signal(signal, stopping) {
                // SAFETY: kill(2) reads no memory. The entrypoint is not reaped until the loop above sees it exit, so its pid still names it.
                unsafe { libc::kill(pid, signal) };
            }
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: notes a signal that stops the workload, and says whether the signal is one to pass on to the entrypoint.
fn on_signal(signal: libc::c_int, stopping: &mut bool) -> bool {
    if STOPPING.contains(&signal) {
        *stopping = true;
    }
    FORWARDED.contains(&signal)
}

// UNIT_BOUNDARY_DESCRIPTION: every child that has exited, reaped, and whether any child is left.
fn reap() -> (Vec<(libc::pid_t, libc::c_int)>, bool) {
    let mut exited = Vec::new();
    loop {
        let mut status = 0;
        // SAFETY: waitpid writes the wait status into the one integer it is given.
        let pid = unsafe { libc::waitpid(-1, &mut status, libc::WNOHANG) };
        match pid {
            0 => return (exited, true),
            pid if pid > 0 => {
                if !vm::claim_exit(pid, status) {
                    exited.push((pid, status));
                }
            }
            _ => return (exited, false),
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: ends every process the entrypoint left in the workload's PID namespace, as a container runtime ends a container's processes before it restarts it. A daemon the old entrypoint started would otherwise still hold its ports and files when the new one starts. kill(2) with -1 reaches every process of the namespace but its first, and is refused by the guard to anything that is not that first process, so a test cannot signal every process of its user.
fn end_the_rest(stopping: &mut bool) {
    if std::process::id() != 1 {
        return;
    }
    for signal in [libc::SIGTERM, libc::SIGKILL] {
        // SAFETY: kill(2) reads no memory.
        unsafe { libc::kill(-1, signal) };
        if reaped_all_within(END_GRACE, stopping) {
            return;
        }
    }
}

fn reaped_all_within(limit: std::time::Duration, stopping: &mut bool) -> bool {
    let deadline = std::time::Instant::now() + limit;
    loop {
        if !reap().1 {
            return true;
        }
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if left.is_zero() {
            return false;
        }
        if let Some(signal) = next_signal(left.min(REAP_INTERVAL)) {
            on_signal(signal, stopping);
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: waits out the delay before a restart, reaping orphans meanwhile. The result says whether the workload was stopped during it.
fn pause(delay: std::time::Duration, stopping: &mut bool) -> bool {
    let deadline = std::time::Instant::now() + delay;
    loop {
        reap();
        let left = deadline.saturating_duration_since(std::time::Instant::now());
        if *stopping || left.is_zero() {
            return *stopping;
        }
        if let Some(signal) = next_signal(left) {
            on_signal(signal, stopping);
        }
    }
}

fn exit_description(status: libc::c_int) -> String {
    if libc::WIFEXITED(status) {
        format!("exited with status {}", libc::WEXITSTATUS(status))
    } else if libc::WIFSIGNALED(status) {
        format!("was killed by signal {}", libc::WTERMSIG(status))
    } else {
        format!("ended with wait status {status}")
    }
}

fn mount(source: &Path, target: &Path, flags: libc::c_ulong) -> io::Result<()> {
    let source = cstring(source.as_os_str())?;
    let target = cstring(target.as_os_str())?;
    // SAFETY: source, target and the empty filesystem type are NUL-terminated strings that outlive the call, and a null data pointer is how mount(2) is told there are no options.
    let rc = unsafe {
        libc::mount(
            source.as_ptr(),
            target.as_ptr(),
            c"".as_ptr(),
            flags,
            std::ptr::null(),
        )
    };
    succeeded(rc == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: a close that fails is a write that did not land, so a copy reports it rather than letting the drop discard it.
fn close(file: File) -> io::Result<()> {
    // SAFETY: into_raw_fd hands over the only owner of the descriptor, so nothing closes it twice.
    succeeded(unsafe { libc::close(file.into_raw_fd()) } == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: the result of a libc call that reports failure in errno, read right after the call and before anything else can overwrite it.
fn succeeded(ok: bool) -> io::Result<()> {
    if ok {
        Ok(())
    } else {
        Err(io::Error::last_os_error())
    }
}

fn mkdir_all(path: &Path) -> io::Result<()> {
    DirBuilder::new().recursive(true).mode(0o755).create(path)
}

// UNIT_BOUNDARY_DESCRIPTION: deletes `path` and everything under it, never through a symlink and never into a mount. A work directory bound into a cache is the work itself, on the same disk, so the delete stops with an error at the first mount it meets, and what is mounted there stays. Every name is reached through its parent's descriptor, so a directory swapped for a link or a mount meanwhile is not followed either.
fn remove_all(path: &Path) -> io::Result<()> {
    let (Some(parent), Some(name)) = (path.parent(), path.file_name()) else {
        return Err(io::Error::new(
            io::ErrorKind::InvalidInput,
            format!("{} names no entry", path.display()),
        ));
    };
    let parent = OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_DIRECTORY)
        .open(parent)?;
    let mount = statx(parent.as_raw_fd(), Path::new(""))?.stx_mnt_id;
    match remove_at(&parent, name, mount) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        removed => removed,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a name that is not a directory is unlinked at once, which a file or link bound in place refuses with EBUSY. Only a directory costs a look at its mount, so a purge of millions of files makes one call for each.
fn remove_at(dir: &File, name: &OsStr, mount: u64) -> io::Result<()> {
    let c_name = cstring(name)?;
    // SAFETY: c_name is NUL-terminated and outlives the call.
    if unsafe { libc::unlinkat(dir.as_raw_fd(), c_name.as_ptr(), 0) } == 0 {
        return Ok(());
    }
    let e = io::Error::last_os_error();
    if e.raw_os_error() != Some(libc::EISDIR) {
        return Err(e);
    }
    // SAFETY: c_name is NUL-terminated and outlives the call.
    let fd = unsafe {
        libc::openat(
            dir.as_raw_fd(),
            c_name.as_ptr(),
            libc::O_RDONLY | libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC,
        )
    };
    succeeded(fd >= 0)?;
    // SAFETY: openat returned a descriptor nothing else owns.
    let child = unsafe { File::from_raw_fd(fd) };
    if statx(fd, Path::new(""))?.stx_mnt_id != mount {
        return Err(io::Error::other(format!(
            "{} is a mount, kept with what it holds",
            Path::new(name).display()
        )));
    }
    for entry in fs::read_dir(format!("/proc/self/fd/{fd}"))? {
        remove_at(&child, &entry?.file_name(), mount)?;
    }
    // SAFETY: c_name is NUL-terminated and outlives the call.
    succeeded(unsafe { libc::unlinkat(dir.as_raw_fd(), c_name.as_ptr(), libc::AT_REMOVEDIR) } == 0)
}

// UNIT_BOUNDARY_DESCRIPTION: statx(2) of `path` relative to the descriptor `dir`, or of `dir` itself for an empty path, without following a final symlink, with the id of the mount the entry is on. A kernel that reports no mount id is an error, since eviction cannot then tell a bind mount from scratch.
// UNIT_BOUNDARY_DESCRIPTION: what a process's descriptor names, following the link the kernel put there: /proc/<pid>/fd/<n>, cwd and root are links to the file itself, so the identity behind them is what denotes it and no name does.
fn statx_following(path: &Path) -> io::Result<libc::statx> {
    let path = cstring(path.as_os_str())?;
    let mut info = std::mem::MaybeUninit::<libc::statx>::zeroed();
    // SAFETY: path is NUL-terminated and outlives the call, and info is a statx buffer the call may write.
    let rc = unsafe {
        libc::statx(
            libc::AT_FDCWD,
            path.as_ptr(),
            0,
            libc::STATX_BASIC_STATS,
            info.as_mut_ptr(),
        )
    };
    succeeded(rc == 0)?;
    // SAFETY: the buffer was zeroed, and statx is plain data, so every bit pattern is a valid value.
    Ok(unsafe { info.assume_init() })
}

fn statx(dir: libc::c_int, path: &Path) -> io::Result<libc::statx> {
    let path = cstring(path.as_os_str())?;
    let mut info = std::mem::MaybeUninit::<libc::statx>::zeroed();
    // SAFETY: path is NUL-terminated and outlives the call, and info is a statx buffer the call may write.
    let rc = unsafe {
        libc::statx(
            dir,
            path.as_ptr(),
            libc::AT_SYMLINK_NOFOLLOW | libc::AT_EMPTY_PATH,
            libc::STATX_BASIC_STATS | libc::STATX_MNT_ID,
            info.as_mut_ptr(),
        )
    };
    succeeded(rc == 0)?;
    // SAFETY: the buffer was zeroed, and statx is plain data, so every bit pattern is a valid value.
    let info = unsafe { info.assume_init() };
    if info.stx_mask & libc::STATX_MNT_ID == 0 {
        return Err(io::Error::new(
            io::ErrorKind::Unsupported,
            "the kernel reports no mount id",
        ));
    }
    Ok(info)
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = path.as_os_str().to_owned();
    name.push(suffix);
    PathBuf::from(name)
}

fn cstring(value: &OsStr) -> io::Result<CString> {
    CString::new(value.as_bytes()).map_err(io::Error::from)
}

#[cfg(test)]
mod tests {
    // TEST_OVERVIEW: platform-init is what makes a machine's persistence the platform's promise rather than the image's behaviour. The mounting itself needs a guest, but everything that decides what ends up on the disk — seeding the home from the image exactly once, never leaving a half-copy behind, keeping the boot log readable, which mounts follow the image onto its root and when that root is kept, which cache folders are cleared from the home, resolving the entrypoint it hands off to — is ordinary file or table work and is covered here.
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    // UNIT_BOUNDARY_DESCRIPTION: the request the btrfs test makes of a disk its guest has filled and of one the guard gave room on: large enough to need the room a shrink returns, and small against the test's own disk, so the difference it reads is the guard's.
    const PROBE_BYTES: u64 = 64 << 20;

    // UNIT_BOUNDARY_DESCRIPTION: the guard tests share one process-wide slot, and the mutex protects each look at it, not a test's setup and assertions, so the standard runner's concurrent tests would have one test's stop release another test's guard.
    static GUARD_TESTS: std::sync::Mutex<()> = std::sync::Mutex::new(());

    // TEST_SCENARIO: an openrc shutdown that starts only after the kill is abandoned, not waited on. Waiting on its direct child would hold the supervisor on the one path where it is already behind, and the shutdown's own children would go on running until the namespace cleanup behind it. So the drop returns at once even while the child and a child of its own are alive, and no single pid is signalled: the group here is ended by the test itself, after the call, as `end_the_rest` ends the namespace in a guest.
    #[test]
    fn an_abandoned_shutdown_is_not_waited_on() {
        use std::os::unix::process::CommandExt;
        let child = std::process::Command::new("/bin/sh")
            .arg("-c")
            .arg("sleep 30 & sleep 30")
            .process_group(0)
            .spawn()
            .unwrap();
        let pid = child.id() as libc::pid_t;
        std::thread::sleep(std::time::Duration::from_millis(100));
        let started = std::time::Instant::now();
        abandon_shutdown(Some(child));
        let waited = started.elapsed();
        assert!(
            waited < std::time::Duration::from_millis(500),
            "abandoning a live shutdown waited {waited:?} on it"
        );
        // SAFETY: kill(2) with signal 0 only checks for the process, and reads no memory.
        let alive = unsafe { libc::kill(pid, 0) } == 0;
        assert!(
            alive,
            "the shutdown was gone; nothing showed that the call did not wait on it"
        );
        // SAFETY: kill(2) reads no memory; the pid leads the group this test made, which holds nothing else.
        unsafe { libc::kill(-pid, libc::SIGKILL) };
    }

    // TEST_SCENARIO: a guard that held room when the guest stopped is detached from its slot before it is released, so the running guard cannot regrow it and the filesystem frees its blocks once the last descriptor closes; the stop's sync then has nothing left to wait for. That the room is room the guest can write again is measured in `a_smaller_guard_gives_up_its_files` and, on a bounded disk, in `a_btrfs_guard_move_returns_the_room`: this test's own filesystem is shared with the rest of the suite's tests, so their writes move its free space. The guard thread then finds nothing and ends.
    #[test]
    fn a_clean_stop_empties_the_storage_guard() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        // TEST_SCENARIO: the stop publishes an empty state, so this test keeps out of the way of the ones that read the published state.
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        holds_publication_lock();
        let disk = TempDir::new("guard-stop");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let file = pool_guard(&dir).expect("an unnamed file on the disk");
        preallocate(&file, 64 << 20).unwrap();
        let probe = file.try_clone().unwrap();
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) = Some(Guard::new(file).unwrap());
        let mut released = take_pool_guard(|| {}).expect("the guard the stop takes");
        assert!(
            POOL_GUARD
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_none(),
            "the stop left the guard in the slot, where the next look would regrow it"
        );
        assert_eq!(
            probe.metadata().unwrap().nlink(),
            0,
            "the guard's file kept a name"
        );
        released.release();
        drop(probe);
    }

    // TEST_SCENARIO: a look that read the guard's blocks before a clean stop takes the set publishes nothing after it, so the stopped state a stop wrote is still the state a reader sees. Without the slot's own lock over the check and the store, the look stores its live grant over the stop's clear, and an eviction thread reads a stopped guest as granted until the disk is frozen. This drives the stop and then one publication through the helper, which is what proves the helper refuses once the slot is empty; it does not run the loop, so it does not show that the loop calls the helper at each of its three publication sites.
    #[test]
    fn a_look_a_clean_stop_overtook_publishes_nothing() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-stopped");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap());
        let taken = take_pool_guard(|| {}).expect("the guard the stop takes");
        let stopped = guest_state();
        assert_eq!(
            stopped,
            GuestState {
                granted: false,
                room: 0,
                held: 0
            }
        );
        assert!(
            !publish_while_running(true, 512 << 20, 64 << 20),
            "a look published after the stop took the guard"
        );
        assert_eq!(
            guest_state(),
            stopped,
            "a look a stop overtook left a live grant over the stopped state"
        );
        drop(taken);
    }

    // TEST_SCENARIO: a stop test that deleted its own PUBLISHED acquisition is caught when no other test holds PUBLISHED, for example in an isolated run, because the lock is then free and this try takes it; while another test holds PUBLISHED the try fails whether or not the caller took it, so then it proves the lock is held by someone and nothing about the caller. Every stop test takes PUBLISHED, and this is the check that catches a later edit which drops the acquisition.
    fn holds_publication_lock() {
        assert!(
            PUBLISHED.try_lock().is_err(),
            "a test that runs a stop must hold PUBLISHED, or its stop clears another test's state"
        );
    }

    #[test]
    fn a_test_that_runs_a_stop_holds_the_publication_lock() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        holds_publication_lock();
    }

    // TEST_SCENARIO: a stop that recovers a poisoned guard slot detaches the set and clears the published state just as one that took a clean lock does. The branch exists because a panic elsewhere leaves the mutex poisoned and the stop still has to release the guard, so a clear written only on the clean path would leave a live grant published after the set was detached, and an eviction thread would read a stopped guest as granted until the disk was frozen. The poison is made by a worker that panics while it owns the slot, which is the only fault injected: the guard, the take and the publication are production code. The slot is left clean and empty for the tests after this one, because recovering a poisoned lock does not clear its poison.
    #[test]
    fn a_stop_that_recovers_a_poisoned_slot_clears_the_state() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-poisoned");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap());
        publish(true, 512 << 20, 64 << 20);
        let poison = std::thread::spawn(|| {
            let _held = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
            panic!("poison the guard slot");
        });
        assert!(poison.join().is_err(), "the worker did not panic");
        let taken = take_pool_guard(|| {}).expect("the guard the stop takes");
        assert_eq!(
            guest_state(),
            GuestState {
                granted: false,
                room: 0,
                held: 0
            },
            "a stop that recovered a poisoned slot left a live state published"
        );
        assert!(
            POOL_GUARD
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .is_none(),
            "the recovered slot still holds a guard"
        );
        drop(taken);
        POOL_GUARD.clear_poison();
        publish(false, 0, 0);
    }

    // TEST_SCENARIO: the guard's files have no names, so no older platform-init, image or agent can find them, and the filesystem frees them once the guest stops; a disk where they cannot be made boots without a guard.
    #[test]
    fn the_storage_guard_is_unnamed_files_on_the_disk() {
        let disk = TempDir::new("guard");
        assert!(guard_dir(disk.path()).is_none());
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let guard = pool_guard(&dir).expect("an unnamed file on the disk");
        assert_eq!(guard.metadata().unwrap().nlink(), 0);
        assert_eq!(
            fs::read_dir(
                disk.path()
                    .join(guest::SYSTEM_DIR)
                    .join(guest::STORAGE_GUARD_DIR)
            )
            .unwrap()
            .count(),
            0
        );
    }

    // TEST_SCENARIO: the guard is sized again whenever the guest frees room or its runner grants it more, and a move lands on what it was asked for: preallocating 128 MiB then sizing to 32 MiB leaves only the files a 32 MiB guard needs, and a run of four shrink-and-grow rounds loses nothing to the moves. That the room such a move gives up is room the guest can write again is a filesystem property, measured on a disk bounded for it in `a_btrfs_guard_move_returns_the_room`, not here: this test's filesystem is the suite's shared temporary one, which has room to spare whatever the guard holds.
    #[test]
    fn a_smaller_guard_gives_up_its_files() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-resize");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let mut guard = Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap();
        guard.size(&dir, 128 << 20).unwrap();
        let held = guard.held();
        assert!(
            held >= 120 << 20,
            "a 128 MiB guard holds {} MiB",
            held >> 20
        );
        guard.size(&dir, 32 << 20).unwrap();
        assert!(
            guard.held() <= (32 << 20) + (1 << 20),
            "a guard shrunk to 32 MiB holds {} MiB",
            guard.held() >> 20
        );
        for round in 1..=4 {
            guard.size(&dir, 128 << 20).unwrap();
            guard.size(&dir, 32 << 20).unwrap();
            let blocks = guard.held();
            assert!(
                blocks <= (32 << 20) + (1 << 20),
                "round {round} left the guard holding {} MiB for a 32 MiB guard",
                blocks >> 20
            );
        }
    }

    // TEST_SCENARIO: a guard is only ever released whole files: a move that shrinks it drops files and never asks the filesystem to release part of one, which is the request btrfs answers by keeping the whole extent allocated; every file left is either a full step or the step that the asked size ends on.
    #[test]
    fn a_guard_moves_in_whole_files() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-whole");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let mut guard = Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap();
        for size in [
            128 << 20,
            40 << 20,
            96 << 20,
            16 << 20,
            256 << 20,
            0,
            64 << 20,
        ] {
            guard.size(&dir, size).unwrap();
            let lengths: Vec<u64> = guard
                .files
                .iter()
                .map(|file| file.metadata().unwrap().len())
                .collect();
            assert!(
                lengths
                    .iter()
                    .all(|len| *len == POOL_GUARD_STEP || *len == size % POOL_GUARD_STEP),
                "guard for {size} bytes holds files of {lengths:?}"
            );
            assert!(
                guard.files.len() <= (size / POOL_GUARD_STEP) as usize + 1,
                "guard for {size} bytes holds {} files",
                guard.files.len()
            );
        }
    }

    // TEST_SCENARIO: the guard's release, the disk's sync and its freeze are unbounded work on a loaded disk, and they outlast the 5 s of silence the host allows a stopping machine, so the stop keeps sending frames while they block rather than falling silent; a release that finishes still reports at least one frame.
    #[test]
    fn a_stop_reports_progress_while_the_release_blocks() {
        let mut frames = 0;
        let started = std::time::Instant::now();
        keeping_progress(&mut || frames += 1, || {
            std::thread::sleep(std::time::Duration::from_millis(700))
        });
        assert!(
            started.elapsed() < std::time::Duration::from_secs(5),
            "the work outlived the host's silence"
        );
        assert!(
            frames >= 2,
            "the stop sent {frames} frames while the release blocked"
        );
    }

    // TEST_SCENARIO: a stop that arrives while a guard move holds the mutex reports progress instead of waiting silently, and takes the guard away when the move is done; a stop that arrives with nothing to wait for finds the guard gone.
    #[test]
    fn a_stop_reports_progress_while_a_move_holds_the_guard() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        // TEST_SCENARIO: the stop publishes the stopped state, so this test keeps out of the way of the ones that read it.
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        holds_publication_lock();
        let disk = TempDir::new("guard-progress");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap());
        let holding = POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner());
        let frames = std::sync::Arc::new(AtomicUsize::new(0));
        let counted = frames.clone();
        let stop = std::thread::spawn(move || {
            take_pool_guard(|| {
                counted.fetch_add(1, Ordering::Relaxed);
            })
        });
        std::thread::sleep(std::time::Duration::from_millis(500));
        assert!(
            frames.load(Ordering::Relaxed) >= 1,
            "the stop reported no progress while a guard move held the mutex"
        );
        drop(holding);
        let taken = stop.join().unwrap();
        assert!(taken.is_some(), "the stop found no guard to release");
        assert_eq!(
            guest_state(),
            GuestState {
                granted: false,
                room: 0,
                held: 0
            },
            "the stop left a live state published"
        );
        assert!(POOL_GUARD
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .is_none());
    }

    // TEST_SCENARIO: a guard of a large claim is thousands of files, and a move that read every one of them after each step it took would cost a metadata read per file per step: 500 GiB is 32,000 files, and rescanning them per step is over five hundred million reads for one grow. Each file is read once as it is made or dropped, so a move's reads are proportional to the files it touches.
    #[test]
    fn a_guard_move_reads_each_file_once() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-reads");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let mut guard = Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap();
        guard.size(&dir, 16 * POOL_GUARD_STEP).unwrap();
        assert_eq!(
            guard.files.len(),
            16,
            "a guard of sixteen steps holds {} files",
            guard.files.len()
        );
        // UNIT_BOUNDARY_DESCRIPTION: the count a move keeps is the files' own blocks, so a move that stops reading them still reports what the guard holds.
        let read: u64 = guard
            .files
            .iter()
            .map(|file| file.metadata().unwrap().blocks() * 512)
            .sum();
        assert_eq!(guard.held(), read, "the guard's count left its files");
        let before = guard.held();
        guard.size(&dir, 8 * POOL_GUARD_STEP).unwrap();
        assert!(
            guard.held() < before && guard.held() + POOL_GUARD_STEP > 8 * POOL_GUARD_STEP,
            "a guard shrunk to eight steps holds {} MiB",
            guard.held() >> 20
        );
        assert_eq!(
            guard.files.len(),
            8,
            "a guard shrunk to eight steps holds {} files",
            guard.files.len()
        );
    }

    // TEST_SCENARIO: a guard that grows while the guest is writing keeps the guest held the whole time: the files it adds hold the room before the guest can take it, and a shrink drops files only while the rest still holds the size asked for, so the guard never falls below a step under the room it was asked to hold.
    #[test]
    fn a_growing_guard_never_lifts_its_hold() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = TempDir::new("guard-hold");
        fs::create_dir_all(disk.path().join(guest::SYSTEM_DIR)).unwrap();
        let dir = guard_dir(disk.path()).expect("the disk's own directory");
        let mut guard = Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap();
        guard.size(&dir, 128 << 20).unwrap();
        for size in [32u64 << 20, 48 << 20, 8 << 20, 112 << 20, 96 << 20] {
            guard.size(&dir, size).unwrap();
            assert!(
                guard.held() + POOL_GUARD_STEP > size,
                "the guard fell to {} MiB while sized for {} MiB",
                guard.held() >> 20,
                size >> 20
            );
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: a btrfs made as the runner makes its disks (mixed block groups), loop-mounted with discards in a directory `mktemp` made under /var/tmp, and unmounted and removed whatever ends the test, so a failed assertion leaves no mount behind. Not under /tmp: a tmpfs there, or a CI runner's small /tmp, runs out under the sparse image before the btrfs on it does, and the guest's writes then fail as a broken disk's.
    struct LoopBtrfs {
        root: PathBuf,
        top: PathBuf,
    }

    impl LoopBtrfs {
        fn new(bytes: u64) -> Self {
            let out = std::process::Command::new("mktemp")
                .args(["-d", "-p", "/var/tmp", "platform-init-btrfs.XXXXXX"])
                .output()
                .unwrap();
            assert!(out.status.success(), "mktemp -d failed");
            let root = PathBuf::from(String::from_utf8(out.stdout).unwrap().trim());
            let (image, top) = (root.join("disk.raw"), root.join("top"));
            File::create(&image).unwrap().set_len(bytes).unwrap();
            fs::create_dir_all(&top).unwrap();
            let disk = LoopBtrfs { root, top };
            disk.run(
                "mkfs.btrfs",
                &["-q".as_ref(), "-M".as_ref(), image.as_os_str()],
            );
            disk.run(
                "mount",
                &[
                    "-o".as_ref(),
                    "loop,discard".as_ref(),
                    image.as_os_str(),
                    disk.top.as_os_str(),
                ],
            );
            disk
        }

        fn run(&self, program: &str, args: &[&std::ffi::OsStr]) {
            let out = std::process::Command::new(program)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{program}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }

        // UNIT_BOUNDARY_DESCRIPTION: the filesystem's size, its used bytes and what statvfs says is free, after a sync, so a write is counted.
        fn stat(&self) -> (u64, u64, u64) {
            flush_filesystem(&self.top).unwrap();
            let stat = statvfs(&self.top).expect("the disk's statvfs");
            #[allow(clippy::unnecessary_cast)]
            let (frsize, blocks, free, avail) = (
                stat.f_frsize as u64,
                stat.f_blocks as u64,
                stat.f_bfree as u64,
                stat.f_bavail as u64,
            );
            (blocks * frsize, (blocks - free) * frsize, avail * frsize)
        }

        // UNIT_BOUNDARY_DESCRIPTION: writes random bytes, which compression cannot shrink, to `name` a MiB at a time until the disk refuses them or `limit` is written, and reports the bytes that landed. A file the full disk will not even create counts as nothing written.
        fn fill(&self, name: &str, limit: u64) -> u64 {
            let mut file = match File::create(self.top.join(name)) {
                Ok(file) => file,
                Err(e) => {
                    assert_eq!(e.raw_os_error(), Some(libc::ENOSPC), "creating {name}: {e}");
                    return 0;
                }
            };
            let mut block = vec![0u8; 1 << 20];
            io::Read::read_exact(&mut File::open("/dev/urandom").unwrap(), &mut block).unwrap();
            let mut written = 0;
            while written < limit {
                match file.write_all(&block).and_then(|()| file.sync_data()) {
                    Ok(()) => written += block.len() as u64,
                    Err(e) => {
                        assert_eq!(e.raw_os_error(), Some(libc::ENOSPC), "writing {name}: {e}");
                        break;
                    }
                }
            }
            written
        }
    }

    impl Drop for LoopBtrfs {
        fn drop(&mut self) {
            let _ = std::process::Command::new("umount")
                .arg("-l")
                .arg(&self.top)
                .status();
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    // TEST_SCENARIO: on a real btrfs disk the size a guard move sets is where the guest's writes stop, at once and without moving data. The end of the chunks btrfs placed is read from its device tree and is never below what the guest wrote; a resize to the room above the guest's data, and a chunk past that end, returns at once, statvfs reads the new size, and a writer is refused once it has written what statvfs said was free, give or take the reserve btrfs keeps. A resize back to the whole disk gives the room back. Then the read is made stale on purpose: the guest places new chunks after the end was read and before the resize, which no read can rule out, and the resize still moves nothing, because the chunk the size keeps past the end holds them; without it btrfs would relocate them, or refuse. Needs root and mkfs.btrfs: `sudo -E cargo test -p platform-init -- --ignored a_sized_filesystem_stops_writes_at_its_room`.
    #[test]
    #[ignore = "needs root and mkfs.btrfs"]
    fn a_sized_filesystem_stops_writes_at_its_room() {
        let disk = LoopBtrfs::new(4 << 30);
        let (whole, _, _) = disk.stat();
        assert_eq!(disk.fill("data", 512 << 20), 512 << 20);
        let (_, used, _) = disk.stat();
        let dir = File::open(&disk.top).unwrap();
        let (end, chunk) = vm::allocated_end(&dir).expect("the end of the disk's chunks");
        assert!(
            end >= used && end <= whole && chunk > 0,
            "the chunks end at {end}, the largest {chunk}, with {used} written on a disk of {whole}"
        );
        let size = disk_size(Some(256 << 20), used, end, chunk, whole, whole);
        let began = std::time::Instant::now();
        vm::resize_btrfs(&dir, size).expect("sizing the filesystem");
        assert!(
            began.elapsed() < std::time::Duration::from_secs(2),
            "sizing the filesystem took {:?}, as a relocation would",
            began.elapsed()
        );
        let (sized, _, free) = disk.stat();
        assert_eq!(
            sized, size,
            "statvfs does not read the size the filesystem was set to"
        );
        let written = disk.fill("past", u64::MAX);
        assert!(
            written + (160 << 20) >= free && written <= free,
            "a writer on {free} bytes free wrote {written}"
        );
        fs::remove_file(disk.top.join("past")).unwrap();
        vm::resize_btrfs(&dir, whole).expect("growing the filesystem back");
        assert_eq!(
            disk.stat().0,
            whole,
            "the filesystem did not grow back to the disk"
        );
        assert_eq!(
            disk.fill("again", 1 << 30),
            1 << 30,
            "growing back gave no room"
        );

        let (_, used, _) = disk.stat();
        let (stale_end, stale_chunk) = vm::allocated_end(&dir).unwrap();
        assert_eq!(disk.fill("between", 700 << 20), 700 << 20);
        let (placed, _) = vm::allocated_end(&dir).unwrap();
        assert!(
            placed > stale_end,
            "the write between the read and the resize placed no chunk past {stale_end}, so the read was never stale"
        );
        let size = disk_size(Some(0), used, stale_end, stale_chunk, whole, whole);
        vm::resize_btrfs(&dir, size).expect("a resize from a stale read of the chunks' end");
        assert_eq!(
            vm::allocated_end(&dir).unwrap().0,
            placed,
            "the resize moved the chunks the guest placed after the read"
        );
    }

    // TEST_SCENARIO: a shrink btrfs refuses leaves the room the filesystem reports writable, and gives the guest no more than one recovery past its size however often it is refused. The first refusal of a failing run grows the filesystem by SHRINK_RECOVERY, which clears the allocator state a refused relocation leaves behind, and reports the size changed so what the guard learned at the old size is forgotten; the guest can then write what statvfs reports. A second refusal in the same run grows nothing, and a resize that succeeds ends the run. Needs root and mkfs.btrfs: `sudo -E cargo test -p platform-init -- --ignored a_refused_shrink_grows_once_and_leaves_its_room_writable`.
    #[test]
    #[ignore = "needs root and mkfs.btrfs"]
    fn a_refused_shrink_grows_once_and_leaves_its_room_writable() {
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = LoopBtrfs::new(4 << 30);
        let (whole, _, _) = disk.stat();
        vm::DISK_BYTES.store(whole, Ordering::Relaxed);
        let dir = File::open(&disk.top).unwrap();
        assert_eq!(disk.fill("data", 2 << 30), 2 << 30);
        let mut failing = false;
        let now = 3 << 30;
        assert!(resize_to(&dir, now, whole, &mut failing) && !failing);
        assert!(
            resize_to(&dir, 1 << 30, now, &mut failing),
            "a refused shrink did not grow the filesystem to clear what the refusal left"
        );
        assert!(failing, "a refused shrink did not start a failing run");
        let (grown, _, free) = disk.stat();
        assert_eq!(grown, now + SHRINK_RECOVERY);
        let written = disk.fill("after", u64::MAX);
        assert!(
            written + (160 << 20) >= free,
            "after a refused shrink the guest wrote {written} of the {free} bytes statvfs reported"
        );
        fs::remove_file(disk.top.join("after")).unwrap();
        assert!(
            !resize_to(&dir, 1 << 30, grown, &mut failing),
            "a second refusal in the same failing run grew the filesystem again"
        );
        assert_eq!(disk.stat().0, grown);
        assert!(resize_to(&dir, whole, grown, &mut failing) && !failing);
        vm::DISK_BYTES.store(0, Ordering::Relaxed);
    }

    // TEST_SCENARIO: the guard's own loop, on a real btrfs, sizes the filesystem as grants come and go: a grant sizes the filesystem to the guest's data and its room, and the guest writes its room plus, once, the floor and no more; a smaller grant after the guest has filled and freed chunks leaves the size at the chunks' bound and the guard files hold the rest, so the guest writes that grant and no less and no more; a grant of nothing leaves the floor, and a renewed grant of nothing after the guest spent it leaves nothing, since the floor is one allowance per shortage; a grant with room after that, as a sibling's delete brings, lets the refused guest write again with its fill still in place; and a grant that goes away gives the guest the whole disk back within a look, before the loop publishes it as no longer held. Takes about two minutes, since the guard files move once per POOL_GUARD_BACKOFF. Needs root and mkfs.btrfs: `sudo -E cargo test -p platform-init -- --ignored the_guard_loop_sizes_the_filesystem_to_each_grant`.
    #[test]
    #[ignore = "needs root and mkfs.btrfs"]
    fn the_guard_loop_sizes_the_filesystem_to_each_grant() {
        const MIB: u64 = 1 << 20;
        const SLACK: u64 = 160 * MIB;
        let _serial = GUARD_TESTS.lock().unwrap_or_else(|e| e.into_inner());
        let disk = LoopBtrfs::new(20 << 30);
        let (whole, _, _) = disk.stat();
        vm::DISK_BYTES.store(whole, Ordering::Relaxed);
        vm::ensure_subvolume(&disk.top, guest::SYSTEM_DIR).unwrap();
        let (room_at, note_at) = (disk.root.join("storage-room"), disk.root.join("note"));
        // UNIT_BOUNDARY_DESCRIPTION: writes a grant once the disk is synced. The guard counts a grant from what the guest holds when it comes, and a delete that btrfs has not committed yet still reads as data the guest holds.
        let grant = |id: u32, bytes: u64| {
            disk.stat();
            fs::write(&room_at, format!("{id} {bytes}\n")).unwrap();
        };
        // UNIT_BOUNDARY_DESCRIPTION: how long a grant may take to move the guard files: the files move once per POOL_GUARD_BACKOFF, so a move can wait out the backoff of the move before it, and then syncs the disk before and after, which a loaded runner can make take seconds. Two backoffs are a budget for both, not a bound.
        let moved_within = 2 * POOL_GUARD_BACKOFF.as_secs();
        // UNIT_BOUNDARY_DESCRIPTION: waits up to `limit` seconds for the published state, the filesystem's size and its free space to meet `ok`, and returns them. A wait still unmet after its limit fails here, with what it waited for and the numbers it saw, so a slow guard does not read as a guard that let the guest write too much. A sync that blocks can take the wait past its limit before it fails.
        let settle = |what: &str, limit: u64, ok: &dyn Fn(GuestState, u64, u64) -> bool| {
            let began = std::time::Instant::now();
            loop {
                let ((size, _, free), state) = (disk.stat(), guest_state());
                if ok(state, size, free) {
                    return (state, size, free);
                }
                assert!(
                    began.elapsed() < std::time::Duration::from_secs(limit),
                    "{what} was not applied within {limit} s: the filesystem is {size} bytes with {free} free, the guard holds {}, granted: {}",
                    state.held,
                    state.granted
                );
                std::thread::sleep(std::time::Duration::from_millis(500));
            }
        };
        assert_eq!(disk.fill("data", 1 << 30), 1 << 30);
        grant(1, 2 << 30);
        let dir = guard_dir(&disk.top).expect("the disk's own directory");
        *POOL_GUARD.lock().unwrap_or_else(|e| e.into_inner()) =
            Some(Guard::new(pool_guard(&dir).unwrap()).unwrap());
        let (home, room_path, note_path) = (disk.top.clone(), room_at.clone(), note_at.clone());
        // UNIT_BOUNDARY_DESCRIPTION: stops the loop and clears the globals the test set however the test ends, before the disk under them is unmounted, so a failed assertion leaves no guard thread holding a slot another test takes.
        struct Looping(Option<std::thread::JoinHandle<()>>);
        impl Drop for Looping {
            fn drop(&mut self) {
                drop(take_pool_guard(|| {}));
                if let Some(thread) = self.0.take() {
                    let _ = thread.join();
                }
                vm::DISK_BYTES.store(0, Ordering::Relaxed);
            }
        }
        let looping = Looping(Some(std::thread::spawn(move || {
            guard_pool_at(dir, &home, &room_path, &note_path)
        })));

        let (state, size, _) = settle("a 2 GiB grant", 20, &|state, size, _| {
            state.granted && size < whole / 2
        });
        assert!(
            state.granted && size < 5 << 30 && state.held <= POOL_GUARD_STEP,
            "a 2 GiB grant left the filesystem at {size} with the guard holding {}",
            state.held
        );
        let written = disk.fill("over", u64::MAX);
        assert!(
            written + SLACK >= 2 << 30
                && written <= (2 << 30) + crate::pool_guard::POOL_GUARD_FLOOR + SLACK,
            "a 2 GiB grant let the guest write {written}"
        );
        fs::remove_file(disk.top.join("over")).unwrap();

        grant(2, 512 * MIB);
        settle("a 512 MiB grant", moved_within, &|_, _, free| {
            free <= 512 * MIB + SLACK
        });
        let written = disk.fill("over", u64::MAX);
        assert!(
            written + SLACK >= 512 * MIB
                && written <= 512 * MIB + crate::pool_guard::POOL_GUARD_FLOOR + SLACK,
            "a 512 MiB grant let the guest write {written}"
        );
        fs::remove_file(disk.top.join("over")).unwrap();

        grant(3, 0);
        settle("a grant of nothing", moved_within, &|_, _, free| {
            free <= crate::pool_guard::POOL_GUARD_FLOOR + SLACK
        });
        let written = disk.fill("over", u64::MAX);
        assert!(
            written + SLACK >= crate::pool_guard::POOL_GUARD_FLOOR
                && written <= crate::pool_guard::POOL_GUARD_FLOOR + SLACK,
            "a grant of nothing let the guest write {written}"
        );
        grant(4, 0);
        settle("a renewed grant of nothing", moved_within, &|_, _, free| {
            free <= SLACK
        });
        let written = disk.fill("again", u64::MAX);
        assert!(
            written <= SLACK,
            "a renewed grant of nothing gave the floor back, and the guest wrote {written} more"
        );
        grant(5, 1 << 30);
        settle(
            "a grant with room after the guest was refused",
            moved_within,
            &|_, _, free| free + SLACK >= 1 << 30,
        );
        assert_eq!(
            disk.fill("back", 512 * MIB),
            512 * MIB,
            "a guest refused at its share did not write again once a grant gave it room"
        );
        fs::remove_file(disk.top.join("over")).unwrap();
        let _ = fs::remove_file(disk.top.join("again"));
        fs::remove_file(disk.top.join("back")).unwrap();

        fs::remove_file(&room_at).unwrap();
        settle("the end of the grant", 10, &|state, size, _| {
            !state.granted && size == whole
        });
        assert!(
            fs::read_to_string(&note_at).is_ok_and(|note| note.contains("holds back")),
            "the loop wrote no note where it was told to"
        );
        drop(looping);
    }

    // TEST_SCENARIO: on a real btrfs disk the guard's moves have to return room the guest can write into, not just a smaller number in the guard's own stat: btrfs keeps the whole physical allocation of a preallocated extent whose tail alone was released, so a guard shortened in place left a steadily writing guest refused while the room it was promised stayed taken. The guest here fills a loop-mounted btrfs until the disk refuses it, so a fixed request is refused; the guard then shrinks and the same request lands, which is room the release returned and not room the disk had spare. A growth the full disk refuses keeps the hold it had, and a writer takes the room that growth leaves. Every file the test makes is unlinked before it exits, so the disk ends where it started. Needs root and mkfs.btrfs: `sudo -E cargo test -p platform-init -- --ignored a_btrfs_guard_move_returns_the_room`.
    #[test]
    #[ignore = "needs root and mkfs.btrfs"]
    fn a_btrfs_guard_move_returns_the_room() {
        let root =
            std::env::temp_dir().join(format!("platform-init-guard-btrfs-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let run = |program: &str, args: &[&std::ffi::OsStr]| {
            let out = std::process::Command::new(program)
                .args(args)
                .output()
                .unwrap();
            assert!(
                out.status.success(),
                "{program}: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        };
        let image = root.join("disk.raw");
        File::create(&image).unwrap().set_len(1 << 30).unwrap();
        run(
            "mkfs.btrfs",
            &["-q".as_ref(), "-M".as_ref(), image.as_os_str()],
        );
        let top = root.join("top");
        fs::create_dir_all(&top).unwrap();
        run(
            "mount",
            &[
                "-o".as_ref(),
                "loop,discard".as_ref(),
                image.as_os_str(),
                top.as_os_str(),
            ],
        );
        let free = || {
            flush_filesystem(&top).unwrap();
            let stat = statvfs(&top).expect("the disk's free space");
            #[allow(clippy::unnecessary_cast)]
            let (size, avail) = (stat.f_frsize as u64, stat.f_bavail as u64);
            size * avail
        };
        // UNIT_BOUNDARY_DESCRIPTION: asks the disk for `size` bytes under `name` and reports the file, or nothing when the disk refuses: a refused preallocation can keep blocks, so the file is unlinked unless it was taken, and a disk that filled keeps no room the test itself took.
        let take = |name: &str, size: u64| -> Option<File> {
            let path = top.join(name);
            let file = File::create(&path).unwrap();
            match preallocate(&file, size) {
                Ok(()) => Some(file),
                Err(e) => {
                    assert_eq!(
                        e.raw_os_error(),
                        Some(libc::ENOSPC),
                        "a disk expected to be full refused {name} with {e}"
                    );
                    let _ = fs::remove_file(&path);
                    None
                }
            }
        };
        let dir = File::open(&top).unwrap();
        let mut guard = Guard::new(pool_guard(&dir).expect("an unnamed file on the disk")).unwrap();
        let base = free();
        guard.size(&dir, 320 << 20).unwrap();
        assert!(
            base.saturating_sub(free()) >= 300 << 20,
            "a 320 MiB guard took {} MiB of the disk",
            base.saturating_sub(free()) >> 20
        );
        // UNIT_BOUNDARY_DESCRIPTION: the guest fills every block the guard left it, so the next request of the probe's size has nowhere to come from: without the shrink below, this is the state a wedge leaves a guest in.
        let mut filled = Vec::new();
        while let Some(file) = take(&format!("guest-{}", filled.len()), 32 << 20) {
            filled.push(file);
        }
        assert!(!filled.is_empty(), "the guest filled nothing at all");
        assert!(
            take("probe-before", PROBE_BYTES).is_none(),
            "a disk the guest filled took {} MiB more",
            PROBE_BYTES >> 20
        );
        // UNIT_BOUNDARY_DESCRIPTION: a growth the full disk refuses keeps the hold the guard had: a guard that gave its room up to a refused allocation would leave the guest writing past its share, and the probe below would land twice.
        let held_before = guard.held();
        assert!(
            guard.size(&dir, 512 << 20).is_err(),
            "a disk the guest filled took a guard grown to 512 MiB"
        );
        assert!(
            guard.held() + POOL_GUARD_STEP > held_before,
            "a refused growth took the guard from {} MiB to {} MiB",
            held_before >> 20,
            guard.held() >> 20
        );
        // UNIT_BOUNDARY_DESCRIPTION: a writer allocates while the guard moves, not only after it: an implementation that released the whole guard and took its new size back would pass every check made after the move, since no writer could reach the room in between. The writer asks the disk for one step at a time from its own thread for as long as the move is open, and what it took plus what the guard still holds may not pass what the two of them held and could reach before the move started.
        let before_move = free();
        let held_before_move = guard.held();
        let reachable = before_move.saturating_add(held_before_move);
        let writing = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(true));
        let epoch = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let began = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let landed = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (stop, generation, started, took) = (
            writing.clone(),
            epoch.clone(),
            began.clone(),
            landed.clone(),
        );
        let began_in_step = began.clone();
        let epoch_in_step = epoch.clone();
        let top_for_writer = top.clone();
        let writer = std::thread::spawn(move || {
            let mut kept: Vec<File> = Vec::new();
            let mut tries = 0usize;
            while stop.load(std::sync::atomic::Ordering::Acquire) {
                // UNIT_BOUNDARY_DESCRIPTION: the generation is read before the allocation is asked for and published with it, so the move below can tell an attempt that began under the room it released from one that was already in the filesystem when it released it: a count alone accepts a failed attempt whose syscall returned before the release and whose counter was published after, which is a schedule real threads reach on a loaded host.
                let mine = generation.load(std::sync::atomic::Ordering::Acquire);
                let path = top_for_writer.join(format!("racing-{tries}"));
                tries += 1;
                match File::create(&path)
                    .and_then(|file| preallocate(&file, POOL_GUARD_STEP).map(|()| file))
                {
                    Ok(file) => {
                        // UNIT_BOUNDARY_DESCRIPTION: the name goes as soon as the room is taken, as the guard's own files are unnamed: the guest gives back everything it took by dropping its descriptors, so the check below measures the guard's release and not the room the writer still holds.
                        let _ = fs::remove_file(&path);
                        kept.push(file);
                        took.fetch_add(1, std::sync::atomic::Ordering::Release);
                    }
                    Err(_) => {
                        let _ = fs::remove_file(&path);
                        std::thread::yield_now();
                    }
                }
                // UNIT_BOUNDARY_DESCRIPTION: the attempt is published with the generation it read before it began, so a move waiting on a generation is answered only by an attempt that started under that generation: spawning a writer and hoping the scheduler gives it a turn between two resizes fails a correct guard on a loaded host, and one that never ran at all would leave the bound below with nothing to check.
                started.store(mine, std::sync::atomic::Ordering::Release);
            }
            kept
        });
        // UNIT_BOUNDARY_DESCRIPTION: the shrink is held open across a whole allocation of the writer's rather than raced against it: it drops a step, publishes that step's generation once the room is committed, waits, bounded, for the writer to begin an attempt under that generation, and only then drops another. A writer blocked in the filesystem when the wait starts still finishes inside the window, and every step still holds within one file of what it was asked for once that allocation landed, which is the guard's own promise: a move that released the whole guard and let it regrow would have left the guard short of what it was asked for, with the room gone to the writer.
        for left in (4..=19u64).rev() {
            let size = left * POOL_GUARD_STEP;
            guard.size(&dir, size).unwrap();
            // UNIT_BOUNDARY_DESCRIPTION: the step's room is committed before the writer is asked to use it, because btrfs frees a dropped file's extents in its next transaction and the writer's own preallocation cannot be given space the filesystem has not released yet.
            flush_filesystem(&top).unwrap();
            // UNIT_BOUNDARY_DESCRIPTION: the step's generation goes out after the resize and the flush, and the wait below takes it only from an attempt that read it before its own allocation: an attempt already inside the filesystem when the step was released carries the previous generation, however late its counter is published, so it cannot stand in for one the release made room for.
            let step = epoch_in_step.fetch_add(1, std::sync::atomic::Ordering::AcqRel) + 1;
            let until = std::time::Instant::now() + std::time::Duration::from_secs(10);
            while began_in_step.load(std::sync::atomic::Ordering::Acquire) != step {
                assert!(
                    std::time::Instant::now() < until,
                    "the writer began no allocation after the guard released the room for {} MiB",
                    size >> 20
                );
                std::thread::yield_now();
            }
            assert!(
                guard.held() + POOL_GUARD_STEP >= size,
                "after the move to {} MiB the guard held {} MiB once the writer's allocation landed",
                size >> 20,
                guard.held() >> 20
            );
        }
        writing.store(false, std::sync::atomic::Ordering::Release);
        let racing = writer.join().unwrap();
        assert!(
            landed.load(std::sync::atomic::Ordering::Acquire) > 0,
            "no writer took any room while the guard moved"
        );
        let taken = racing.len() as u64 * POOL_GUARD_STEP;
        assert!(
            taken + guard.held() <= reachable.saturating_add(POOL_GUARD_STEP),
            "during a move to 64 MiB the writer took {} MiB and the guard kept {} MiB, more than the {} MiB the two could reach",
            taken >> 20,
            guard.held() >> 20,
            reachable >> 20
        );
        // UNIT_BOUNDARY_DESCRIPTION: every block of the shrink's room is room the guest can take again: the guest gives back what it took during the move, the disk is flushed, and the same request the full disk refused lands, which a guard that released only part of its files cannot show.
        drop(racing);
        flush_filesystem(&top).unwrap();
        let probe = take("probe-after", PROBE_BYTES);
        assert!(
            probe.is_some(),
            "a guard shrunk from 320 MiB to 64 MiB returned no room a {} MiB request could take on a disk the guest had filled",
            PROBE_BYTES >> 20
        );
        let mut more = Vec::new();
        while let Some(file) = take(&format!("later-{}", more.len()), 8 << 20) {
            more.push(file);
        }
        // UNIT_BOUNDARY_DESCRIPTION: releasing everything returns every block the test itself took, so the disk ends where it started. A file the disk refused kept part of what it asked for, so a refused take is unlinked rather than held.
        for file in filled.iter().chain(more.iter()).chain(probe.iter()) {
            let _ = file.set_len(0);
        }
        drop(more);
        drop(probe);
        drop(filled);
        guard.size(&dir, 0).unwrap();
        assert!(guard.files.is_empty(), "an empty guard holds no files");
        assert!(
            free() + (32 << 20) >= base,
            "the disk ended {} MiB under where it started",
            (base.saturating_sub(free())) >> 20
        );
        // UNIT_BOUNDARY_DESCRIPTION: every descriptor into the disk keeps the mount busy, and a mount in use cannot be unmounted, so the guard's files and the directory they were made through go before the unmount.
        drop(guard);
        drop(dir);
        run("umount", &[top.as_os_str()]);
        fs::remove_dir_all(&root).unwrap();
    }

    // TEST_SCENARIO: the trim asks for every free range, not just the large ones: a filter applies to each contiguous range, and a home of many small files frees its room in ranges below any minimum, so a minimum would leave the room that users are told to clean up on the owner's claim.
    #[test]
    fn the_trim_asks_for_every_free_range() {
        let range = trim_request();
        assert_eq!(range.minlen, 0);
        assert_eq!((range.start, range.len), (0, u64::MAX));
    }

    // TEST_SCENARIO: a disk of many small files runs out of inodes with most of its space free, and a write then fails as on a full disk, so the free share is the smaller of blocks and inodes; a filesystem that counts no inodes is judged by its blocks.
    #[test]
    fn a_disk_out_of_inodes_reads_as_full() {
        // SAFETY: statvfs is plain old data, and all-zero bytes are a valid value of it.
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        (stat.f_blocks, stat.f_bavail) = (100, 97);
        assert_eq!(free_share(&stat, 0, true), Some(97));
        (stat.f_files, stat.f_favail) = (100, 0);
        assert_eq!(free_share(&stat, 0, true), Some(0));
        stat.f_blocks = 0;
        assert_eq!(free_share(&stat, 0, true), None);
    }

    // TEST_SCENARIO: the guard holds the disk down to a grant, and the runner stops sending one when it cannot measure the claim, while the guard lets go only a backoff later: read on the share alone, the disk then says it is short though nothing was written and the pass would take scratch the grant's own pass spares. The blocks the guard still holds are counted back while no grant holds the guest, so the disk reads as the room it has, and a disk that is short without the guard still reads short.
    #[test]
    fn a_disk_the_guard_still_holds_is_not_read_as_short() {
        let gib = 1u64 << 30;
        // SAFETY: statvfs is plain old data, and all-zero bytes are a valid value of it.
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        (stat.f_frsize, stat.f_blocks) = (gib as _, 100);
        (stat.f_bavail, stat.f_files, stat.f_favail) = (4, 100, 100);
        let (held, short) = (86 * gib, Some(4));
        assert_eq!(
            free_share(&stat, held, true),
            short,
            "a grant holds the disk down to itself, which says nothing about its room"
        );
        assert_eq!(
            free_share(&stat, held, false),
            Some(90),
            "the guard's blocks are the disk's while no grant holds the guest"
        );
        assert_eq!(
            eviction_pass(
                false,
                0,
                free_share(&stat, held, false),
                None,
                None,
                None,
                0
            ),
            None,
            "a grant that vanished within the guard's backoff is no disk shortage"
        );
        assert_eq!(
            free_share(&stat, 0, false),
            short,
            "a disk that is short without the guard reads short"
        );
        let pass =
            eviction_pass(false, 0, free_share(&stat, 0, false), None, None, None, 0).unwrap();
        assert_eq!(
            (pass.kind, pass.youngest),
            (EvictionKind::Disk, EVICT_AGES[3]),
            "a disk holding 4 % of itself still evicts"
        );
    }

    // TEST_SCENARIO: a boot's first look is not news when the guest has room, and is when it starts full; a mark that gets worse is written at once, so a guest running out of room says so; and a mark that still stands is written again every GUEST_ROOM_REPEAT, which is what keeps the runner's reading right where a cut of the console loses the line that changed it.
    #[test]
    fn a_mark_that_stands_is_written_again_so_a_cut_cannot_lose_it() {
        let (full, held_since) = (Room::Full, std::time::Duration::ZERO);
        assert!(
            !mark_due(None, Room::Room, held_since),
            "a boot with room is not news"
        );
        assert!(!mark_due(None, Room::Held, held_since));
        assert!(
            mark_due(None, Room::Full, held_since),
            "a boot that starts full says so"
        );
        assert!(
            mark_due(Some(Room::Room), Room::Held, held_since),
            "a mark that gets worse is made at once"
        );
        assert!(mark_due(Some(Room::Held), full, held_since));
        let stands = GUEST_ROOM_REPEAT - std::time::Duration::from_secs(1);
        assert!(
            !mark_due(Some(Room::Room), Room::Room, stands),
            "a mark that stands is not repeated every look"
        );
        assert!(mark_due(Some(Room::Room), Room::Room, GUEST_ROOM_REPEAT));
        assert!(mark_due(Some(Room::Full), Room::Full, GUEST_ROOM_REPEAT));
    }

    // TEST_SCENARIO: a boot step that failed for want of space or inodes says the home is full, which the runner reads to report a full home and its fix; any other failure does not.
    #[test]
    fn a_boot_refused_for_a_full_disk_says_the_home_is_full() {
        let full = fatal_line(&format!(
            "creating /x: {}",
            io::Error::from_raw_os_error(libc::ENOSPC)
        ));
        assert!(
            full.starts_with("FATAL: creating /x") && full.ends_with(guest::HOME_FULL),
            "{full}"
        );
        let other = fatal_line(&format!(
            "creating /x: {}",
            io::Error::from_raw_os_error(libc::EACCES)
        ));
        assert!(!other.contains(guest::HOME_FULL), "{other}");
    }

    // TEST_SCENARIO: a full disk cannot create even the empty work layer a boot needs, so the boot first deletes what earlier boots set aside and the last boot's temporary folders, then tries again; the kept root and the home stay.
    #[test]
    fn a_full_disk_gives_back_only_what_a_boot_discards() {
        let disk = TempDir::new("free-room");
        let layers = FreshRoot::on(disk.path());
        let home = disk.path().join("home");
        for dir in [
            layers.upper.clone(),
            layers.store.join(format!("work{DISCARDED_INFIX}1")),
            layers.store.join(format!("var-tmp{DISCARDED_INFIX}1")),
            layers.upper.join("tmp/repo"),
            home.clone(),
        ] {
            fs::create_dir_all(&dir).unwrap();
            fs::write(dir.join("f"), b"x").unwrap();
        }
        free_room_for_boot(disk.path());
        assert!(layers.upper.join("f").exists());
        assert!(home.join("f").exists());
        assert!(!layers
            .store
            .join(format!("work{DISCARDED_INFIX}1"))
            .exists());
        assert!(!layers.upper.join("tmp").exists());
        assert!(!layers
            .store
            .join(format!("var-tmp{DISCARDED_INFIX}1"))
            .exists());
    }

    // TEST_SCENARIO: the stager's record is the only thing that selects the mapping, so reading it must be exact. An absent file asks for no mapping, one line of two numbers names the owner to map, and anything else asks for nothing rather than a guess. This runs on the ordinary non-root lane, where the selector's behaviour would otherwise go unseen.
    #[test]
    fn only_an_unprivileged_unpack_is_recorded() {
        let dir = TempDir::new("unpacked-as");
        let marker = dir.path().join("unpacked-as");
        assert_eq!(
            unpacked_without_privilege(&marker).unwrap(),
            None,
            "a tree without a record asked for a mapping"
        );
        fs::write(&marker, b"501 20\n").unwrap();
        assert_eq!(
            unpacked_without_privilege(&marker).unwrap(),
            Some((501, 20))
        );
        for bad in [&b""[..], b"501", b"501 20 30", b"a b", b"501 20 extra\n"] {
            fs::write(&marker, bad).unwrap();
            assert!(
                unpacked_without_privilege(&marker).is_err(),
                "{:?} read as an owner",
                String::from_utf8_lossy(bad)
            );
        }
    }

    // TEST_SCENARIO: only a tree the stager recorded as unpacked without privilege is read as root's. A privileged unpack can leave a foreign-owned top directory over files it kept root's, and mapping that tree would turn those files into nobody, which is the failure this repair exists to remove; so a top directory's owner selects nothing, and the record alone does. With the record, the one owner it names reads as root, the view stays read-only, and an overlay copies a file up with the owner the guest reads. Root only: it clones and idmaps a mount, which needs CAP_SYS_ADMIN.
    #[test]
    #[ignore]
    fn a_tree_is_mapped_only_where_the_stager_recorded_an_unprivileged_unpack() {
        use std::os::unix::fs::chown;
        let dir = TempDir::new("image-owners");
        let image = dir.path().join("image");
        fs::create_dir_all(&image).unwrap();
        fs::write(image.join("f"), b"x").unwrap();
        let marker = dir.path().join("unpacked-as");

        chown(&image, Some(1000), Some(1000)).unwrap();
        assert_eq!(fs::metadata(image.join("f")).unwrap().uid(), 0);
        assert!(
            image_read_as_root(&image, &marker).is_none(),
            "a foreign-owned top directory selected a mapping without a record: the root-owned file below it would read as nobody"
        );

        chown(&image, Some(0), Some(20)).unwrap();
        assert!(
            image_read_as_root(&image, &marker).is_none(),
            "a foreign group selected a mapping without a record"
        );

        chown(&image, Some(501), Some(20)).unwrap();
        chown(image.join("f"), Some(501), Some(20)).unwrap();
        fs::write(&marker, b"501 20\n").unwrap();
        let read_only = dir.path().join("image-read-only");
        fs::create_dir_all(&read_only).unwrap();
        // SAFETY: both paths are this test's own, and mount(2) reads only the strings it is given.
        unsafe {
            let from = cstring(image.as_os_str()).unwrap();
            let to = cstring(read_only.as_os_str()).unwrap();
            assert_eq!(
                libc::mount(
                    from.as_ptr(),
                    to.as_ptr(),
                    std::ptr::null(),
                    libc::MS_BIND,
                    std::ptr::null()
                ),
                0,
                "binding the tree read-only: {}",
                io::Error::last_os_error()
            );
            assert_eq!(
                libc::mount(
                    std::ptr::null(),
                    to.as_ptr(),
                    std::ptr::null(),
                    libc::MS_BIND | libc::MS_REMOUNT | libc::MS_RDONLY,
                    std::ptr::null()
                ),
                0,
                "making the binding read-only: {}",
                io::Error::last_os_error()
            );
        }
        let view = image_read_as_root(&read_only, &marker)
            .expect("a recorded unprivileged unpack is read as root");
        let read = fs::metadata(view.join("f")).unwrap();
        assert_eq!(
            (read.uid(), read.gid()),
            (0, 0),
            "a file of the host runner's tree did not read as root"
        );
        assert_eq!(
            fs::write(view.join("f"), b"y").unwrap_err().raw_os_error(),
            Some(libc::EROFS),
            "the view of a read-only image mount was writable"
        );

        let upper = dir.path().join("upper");
        let work = dir.path().join("work");
        let merged = dir.path().join("merged");
        for at in [&upper, &work, &merged] {
            fs::create_dir_all(at).unwrap();
        }
        let options = format!(
            "lowerdir={},upperdir={},workdir={},metacopy=off",
            view.display(),
            upper.display(),
            work.display()
        );
        vm::mount_typed("overlay", &merged, "overlay", 0, &options)
            .expect("mounting an overlay on the mapped view");
        fs::write(merged.join("f"), b"z").unwrap();
        let copied = fs::metadata(upper.join("f")).unwrap();
        assert_eq!(
            (copied.uid(), copied.gid()),
            (0, 0),
            "an overlay copied a file up without the owner the guest reads"
        );
        // SAFETY: every path here is this test's own mount point, and umount2 reads only the path it is given.
        unsafe {
            libc::umount2(
                cstring(merged.as_os_str()).unwrap().as_ptr(),
                libc::MNT_DETACH,
            );
            libc::umount2(
                cstring(view.as_os_str()).unwrap().as_ptr(),
                libc::MNT_DETACH,
            );
            libc::umount2(
                cstring(read_only.as_os_str()).unwrap().as_ptr(),
                libc::MNT_DETACH,
            );
        }
    }

    struct TempDir(PathBuf);

    impl TempDir {
        fn new(name: &str) -> Self {
            static NEXT: AtomicUsize = AtomicUsize::new(0);
            let path = std::env::temp_dir().join(format!(
                "platform-init-{name}-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let _ = fs::remove_dir_all(&path);
            fs::create_dir_all(&path).unwrap();
            TempDir(path)
        }

        fn path(&self) -> &Path {
            &self.0
        }
    }

    impl Drop for TempDir {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn mode(path: &Path) -> u32 {
        fs::symlink_metadata(path).unwrap().mode()
    }

    #[test]
    fn seeding_reproduces_the_image_tree() {
        let image = TempDir::new("image");
        let nested = image.path().join("work").join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join("file"), b"baked").unwrap();
        fs::set_permissions(nested.join("file"), fs::Permissions::from_mode(0o640)).unwrap();
        std::os::unix::fs::symlink("nested/file", image.path().join("work").join("link")).unwrap();
        fs::create_dir(image.path().join("shared")).unwrap();
        fs::set_permissions(
            image.path().join("shared"),
            fs::Permissions::from_mode(0o3775),
        )
        .unwrap();

        let disk = TempDir::new("disk");
        let store = disk.path().join("agent").join("home").join("agent");
        seed(image.path(), &store).unwrap();

        let file = store.join("work").join("nested").join("file");
        assert_eq!(fs::read(&file).unwrap(), b"baked");
        assert_eq!(
            mode(&file) & 0o7777,
            0o640,
            "a mode the image set is a mode the agent keeps"
        );
        assert_eq!(
            mode(&store.join("shared")) & 0o7777,
            0o3775,
            "setgid, sticky and group-write survive the umask this process inherited; seeding happens once, so a bit dropped here never comes back"
        );
        assert_eq!(
            fs::read_link(store.join("work").join("link")).unwrap(),
            Path::new("nested/file"),
            "a symlink is reproduced, not followed and copied"
        );
    }

    // TEST_SCENARIO: an image may ship its home as a link, to the root user's home for example. The store must still be a directory on the disk holding what the link points at, because a store that is a link puts the agent's work on the root an image update discards. The mountpoint is then made a directory in place of the link, and what the link pointed at is left alone.
    #[test]
    fn a_home_the_image_links_elsewhere_is_seeded_and_mounted_as_a_directory() {
        let image = TempDir::new("image");
        let target = image.path().join("root");
        fs::create_dir(&target).unwrap();
        fs::write(target.join("file"), b"baked").unwrap();
        std::os::unix::fs::symlink("inner", target.join("link")).unwrap();
        let home = image.path().join("home");
        std::os::unix::fs::symlink(&target, &home).unwrap();

        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        seed(&home, &store).unwrap();

        assert!(fs::symlink_metadata(&store).unwrap().is_dir());
        assert_eq!(fs::read(store.join("file")).unwrap(), b"baked");
        assert_eq!(
            fs::read_link(store.join("link")).unwrap(),
            Path::new("inner"),
            "only the home itself is followed"
        );

        mountpoint(&home).unwrap();
        assert!(fs::symlink_metadata(&home).unwrap().is_dir());
        assert_eq!(fs::read(target.join("file")).unwrap(), b"baked");
    }

    // TEST_SCENARIO: an older platform-init made the store a link on a disk whose image linked its home elsewhere, and the runner then recorded the disk as holding a home it never held. That disk is seeded again from what the image's home holds now, which while the root is kept is the agent's work since the last image update, instead of being refused as a lost home or mounted as the link.
    #[test]
    fn a_store_an_older_boot_made_a_link_is_seeded_again() {
        let image = TempDir::new("image");
        fs::write(image.path().join("file"), b"the agent's work").unwrap();
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        std::os::unix::fs::symlink(image.path(), &store).unwrap();

        prepare_home(
            image.path(),
            &disk.path().join("no-seed.tar"),
            &store,
            true,
            None,
        )
        .unwrap();

        assert!(fs::symlink_metadata(&store).unwrap().is_dir());
        assert_eq!(fs::read(store.join("file")).unwrap(), b"the agent's work");
        assert!(!with_suffix(&store, ".seeding").exists());
    }

    // TEST_SCENARIO: the reseed of a linked store can fail or be cut short. The link must then still be there, so the next boot seeds again instead of finding no store and refusing the disk as a lost home.
    #[test]
    fn a_failed_reseed_of_a_linked_store_keeps_the_link() {
        let image = TempDir::new("image");
        let home = image.path().join("home");
        fs::write(&home, b"not a directory").unwrap();
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        std::os::unix::fs::symlink(&home, &store).unwrap();

        prepare_home(&home, &disk.path().join("no-seed.tar"), &store, true, None).unwrap_err();

        assert!(fs::symlink_metadata(&store).unwrap().is_symlink());
    }

    // TEST_SCENARIO: an image may ship nothing at the agent's home. That is an empty directory on the disk, not a failed boot.
    #[test]
    fn seeding_a_path_the_image_does_not_ship_starts_empty() {
        let image = TempDir::new("absent");
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent").join("data");
        seed(&image.path().join("absent"), &store).unwrap();

        assert_eq!(fs::read_dir(&store).unwrap().count(), 0);
    }

    // TEST_SCENARIO: seeding happens once, on the boot that finds no store. A store that already holds the agent's work must never be overwritten by the image again — that would discard everything the agent has done since it was created.
    #[test]
    fn seeding_leaves_an_existing_store_alone() {
        let image = TempDir::new("image");
        fs::write(image.path().join("file"), b"from the image").unwrap();

        let disk = TempDir::new("disk");
        let store = disk.path().join("agent").join("home").join("agent");
        assert!(needs_seed(&store).unwrap(), "the first boot finds no store");
        seed(image.path(), &store).unwrap();
        fs::write(store.join("file"), b"the agent's work").unwrap();

        assert!(
            !needs_seed(&store).unwrap(),
            "the store exists, so a second boot never seeds at all"
        );
        assert_eq!(fs::read(store.join("file")).unwrap(), b"the agent's work");
    }

    // TEST_SCENARIO: a boot cut short halfway through the copy must leave nothing a later boot could mistake for a complete store. The copy is staged beside its destination and renamed into place, so an interrupted seed leaves only the staging directory and the next boot seeds again from the image.
    #[test]
    fn an_interrupted_seed_is_not_mistaken_for_a_store() {
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent").join("home").join("agent");
        let staged = with_suffix(&store, ".seeding");
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join("half"), b"partial").unwrap();

        let image = TempDir::new("image");
        fs::write(image.path().join("whole"), b"complete").unwrap();
        assert!(
            needs_seed(&store).unwrap(),
            "a staging directory is not a store"
        );
        seed(image.path(), &store).unwrap();

        assert!(store.join("whole").is_file());
        assert!(
            !store.join("half").exists(),
            "the abandoned staging directory is discarded, not adopted"
        );
    }

    // UNIT_BOUNDARY_DESCRIPTION: one entry of a hand-built seed. The name is written into the header raw, as a hostile seed would write it, because the tar writer itself refuses the names these tests need.
    struct Entry<'a> {
        name: &'a str,
        kind: tar::EntryType,
        mode: u32,
        link: Option<&'a str>,
        body: &'a [u8],
    }

    fn entry<'a>(name: &'a str, kind: tar::EntryType, mode: u32) -> Entry<'a> {
        Entry {
            name,
            kind,
            mode,
            link: None,
            body: b"",
        }
    }

    fn owner() -> (u32, u32) {
        // SAFETY: geteuid(2) and getegid(2) read no memory of this process and cannot fail.
        let (uid, gid) = unsafe { (libc::geteuid(), libc::getegid()) };
        if uid == 0 {
            (1000, 1000)
        } else {
            (uid, gid)
        }
    }

    fn seed_tar(dir: &Path, entries: &[Entry<'_>]) -> PathBuf {
        let (uid, gid) = owner();
        let path = dir.join("seed.tar");
        let mut builder = tar::Builder::new(File::create(&path).unwrap());
        for e in entries {
            let mut header = tar::Header::new_gnu();
            let name = &mut header.as_old_mut().name;
            name[..e.name.len()].copy_from_slice(e.name.as_bytes());
            header.set_entry_type(e.kind);
            header.set_mode(e.mode);
            header.set_uid(u64::from(uid));
            header.set_gid(u64::from(gid));
            header.set_mtime(1_000_000_000);
            header.set_size(e.body.len() as u64);
            if let Some(link) = e.link {
                header.set_link_name(link).unwrap();
            }
            header.set_cksum();
            builder.append(&header, e.body).unwrap();
        }
        builder.finish().unwrap();
        path
    }

    // TEST_SCENARIO: an agent moved from the container backend brings its old home as a seed in the share. The first boot restores exactly that home and not the image's: the home's own mode, a private file with its mode, owner and time, an empty directory, a symlink out of the home as the link it is, and a file's second name as the same file. A fifo is not state an agent carries and is skipped, as seeding from the image skips it. Ownership other than this process's own is asserted only when the test runs as root, since only root may give a file away.
    #[test]
    fn a_seed_in_the_share_restores_the_old_home_instead_of_the_image() {
        let share = TempDir::new("share");
        let archive = seed_tar(
            share.path(),
            &[
                entry("./", tar::EntryType::Directory, 0o750),
                Entry {
                    body: b"export A=1\n",
                    ..entry("./.bashrc", tar::EntryType::Regular, 0o600)
                },
                entry("./empty/", tar::EntryType::Directory, 0o700),
                Entry {
                    link: Some("/etc/passwd"),
                    ..entry("./out", tar::EntryType::Symlink, 0o777)
                },
                Entry {
                    link: Some("./.bashrc"),
                    ..entry("./again", tar::EntryType::Link, 0o600)
                },
                entry("./pipe", tar::EntryType::Fifo, 0o644),
            ],
        );
        let image = TempDir::new("image");
        fs::write(image.path().join("from-the-image"), b"baked").unwrap();
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");

        prepare_home(image.path(), &archive, &store, false, None).unwrap();

        let bashrc = store.join(".bashrc");
        assert_eq!(fs::read(&bashrc).unwrap(), b"export A=1\n");
        assert_eq!(mode(&bashrc) & 0o7777, 0o600);
        assert_eq!(fs::metadata(&bashrc).unwrap().mtime(), 1_000_000_000);
        assert_eq!(
            mode(&store) & 0o7777,
            0o750,
            "the home's own mode was not restored"
        );
        assert_eq!(mode(&store.join("empty")) & 0o7777, 0o700);
        assert_eq!(
            fs::read_link(store.join("out")).unwrap(),
            Path::new("/etc/passwd")
        );
        assert_eq!(
            fs::metadata(store.join("again")).unwrap().ino(),
            fs::metadata(&bashrc).unwrap().ino(),
            "a hard link became a copy"
        );
        assert!(!store.join("pipe").exists());
        assert!(
            !store.join("from-the-image").exists(),
            "the image's home was seeded too"
        );
        let (uid, gid) = owner();
        let info = fs::metadata(&bashrc).unwrap();
        assert_eq!((info.uid(), info.gid()), (uid, gid));
    }

    // TEST_SCENARIO: the seed is made from a volume the agent could write to, so it is not trusted to stay inside the home. A name that is absolute, one that climbs out with `..`, a hard link to a file outside, and a file written through a symlink the seed planted a moment earlier could each write anywhere in the guest's root. Each fails the whole seed: nothing lands outside, and no store is left for a later boot to mount as though it were complete.
    #[test]
    fn a_seed_that_would_write_outside_the_home_is_refused() {
        let outside = TempDir::new("outside");
        let escape = outside.path().to_string_lossy().into_owned();
        let absolute = format!("{escape}/absolute");
        let cases: Vec<Vec<Entry<'_>>> = vec![
            vec![Entry {
                body: b"x",
                ..entry(&absolute, tar::EntryType::Regular, 0o644)
            }],
            vec![Entry {
                body: b"x",
                ..entry("./a/../../climbed", tar::EntryType::Regular, 0o644)
            }],
            vec![Entry {
                link: Some("../../etc/passwd"),
                ..entry("./linked", tar::EntryType::Link, 0o644)
            }],
            vec![
                Entry {
                    link: Some(&escape),
                    ..entry("./planted", tar::EntryType::Symlink, 0o777)
                },
                Entry {
                    body: b"x",
                    ..entry("./planted/through", tar::EntryType::Regular, 0o644)
                },
            ],
        ];
        for (i, case) in cases.iter().enumerate() {
            let share = TempDir::new("hostile");
            let archive = seed_tar(share.path(), case);
            let disk = TempDir::new("disk");
            let store = disk.path().join("agent");

            let refused = prepare_home(Path::new("/nonexistent"), &archive, &store, false, None);

            assert!(refused.is_err(), "case {i} was seeded");
            assert!(!store.exists(), "case {i} left a store behind");
            assert!(
                !with_suffix(&store, ".seeding").exists(),
                "case {i} left its staging"
            );
        }
        assert_eq!(
            fs::read_dir(outside.path()).unwrap().count(),
            0,
            "a seed wrote outside the home"
        );
    }

    // TEST_SCENARIO: a sparse file comes in the seed as its data and a map of its holes, and the tar reader hands the holes over as zeros. The restore seeks past them rather than writing them, so a 4 MiB file with one block of data is 4 MiB long, reads back exactly, and takes a few blocks of the disk rather than 4 MiB, and a hole at its end is kept by its length. The digest the runner expects is of the whole tar as uploaded, so it matches only if the unpack hashes the sparse entry's map and data as they are read.
    #[test]
    fn a_sparse_file_in_the_seed_is_restored_with_its_holes() {
        let size: u64 = 4 << 20;
        let at: u64 = 2 << 20;
        let data = vec![7u8; 4096];
        let share = TempDir::new("sparse-share");
        let archive = share.path().join("seed.tar");
        let mut builder = tar::Builder::new(File::create(&archive).unwrap());
        let mut header = tar::Header::new_gnu();
        header.set_path("sparse").unwrap();
        header.set_entry_type(tar::EntryType::GNUSparse);
        header.set_mode(0o644);
        header.set_mtime(1_000_000_000);
        let owner = fs::metadata(share.path()).unwrap();
        header.set_uid(owner.uid().into());
        header.set_gid(owner.gid().into());
        header.set_size(data.len() as u64);
        let gnu = header.as_gnu_mut().unwrap();
        gnu.set_real_size(size);
        gnu.sparse[0].set_offset(at);
        gnu.sparse[0].set_length(data.len() as u64);
        gnu.sparse[1].set_offset(size);
        gnu.sparse[1].set_length(0);
        header.set_cksum();
        builder.append(&header, data.as_slice()).unwrap();
        builder.finish().unwrap();
        drop(builder);
        let disk = TempDir::new("sparse-disk");
        let store = disk.path().join("agent");

        let expected = digest_of(&archive);
        prepare_home(
            Path::new("/nonexistent"),
            &archive,
            &store,
            false,
            Some(&expected),
        )
        .unwrap();

        let restored = store.join("sparse");
        let info = fs::metadata(&restored).unwrap();
        assert_eq!(info.len(), size);
        assert!(
            info.blocks() * 512 < 1 << 20,
            "the holes were written out: {} blocks",
            info.blocks()
        );
        let body = fs::read(&restored).unwrap();
        assert_eq!(
            &body[at as usize..at as usize + data.len()],
            data.as_slice()
        );
        assert_eq!(body.iter().filter(|b| **b != 0).count(), data.len());
    }

    // TEST_SCENARIO: a boot cut short while it restored a seed leaves only the staging directory. The next boot does not take it for a store, and restores the seed again from the start.
    #[test]
    fn an_interrupted_seed_from_the_share_is_restored_again() {
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        let staged = with_suffix(&store, ".seeding");
        fs::create_dir_all(&staged).unwrap();
        fs::write(staged.join("half"), b"partial").unwrap();
        let share = TempDir::new("share");
        let archive = seed_tar(
            share.path(),
            &[Entry {
                body: b"complete",
                ..entry("whole", tar::EntryType::Regular, 0o644)
            }],
        );

        prepare_home(Path::new("/nonexistent"), &archive, &store, false, None).unwrap();

        assert_eq!(fs::read(store.join("whole")).unwrap(), b"complete");
        assert!(!store.join("half").exists());
    }

    // TEST_SCENARIO: the seed is still in the share after the boot that restored it, until the controller removes it. A later boot must mount the store the agent has been writing to, not restore the old home over it.
    #[test]
    fn an_existing_store_is_left_alone_even_with_a_seed_in_the_share() {
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        fs::create_dir_all(&store).unwrap();
        fs::write(store.join("file"), b"the agent's work").unwrap();
        let share = TempDir::new("share");
        let archive = seed_tar(
            share.path(),
            &[Entry {
                body: b"the old home",
                ..entry("file", tar::EntryType::Regular, 0o644)
            }],
        );

        prepare_home(Path::new("/nonexistent"), &archive, &store, false, None).unwrap();

        assert_eq!(fs::read(store.join("file")).unwrap(), b"the agent's work");
    }

    // TEST_SCENARIO: with no seed in the share the first boot seeds from the image's home, as every machine not moved from a container does.
    #[test]
    fn without_a_seed_the_image_home_is_seeded() {
        let image = TempDir::new("image");
        fs::write(image.path().join("file"), b"baked").unwrap();
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");

        prepare_home(
            image.path(),
            &disk.path().join("no-seed.tar"),
            &store,
            false,
            None,
        )
        .unwrap();

        assert_eq!(fs::read(store.join("file")).unwrap(), b"baked");
    }

    fn digest_of(path: &Path) -> SeedDigest {
        let body = fs::read(path).unwrap();
        SeedDigest {
            sha256: hex::encode(Sha256::digest(&body)),
            bytes: body.len() as u64,
        }
    }

    fn one_file_seed(dir: &Path, body: &'static [u8]) -> PathBuf {
        seed_tar(
            dir,
            &[Entry {
                body,
                ..entry("file", tar::EntryType::Regular, 0o644)
            }],
        )
    }

    // TEST_SCENARIO: a migration's seed can go missing before the first boot — a runner claim lost or recreated, a node that crashed before the upload was durable, an operator. When the runner says a seed is expected, a first boot that finds none must not seed the image's home instead: that boot would answer, and the migration would be taken for done with the agent's work left behind. It fails, and leaves no store for a later boot to mount.
    #[test]
    fn an_expected_seed_that_is_missing_fails_the_boot_instead_of_seeding_the_image() {
        let image = TempDir::new("image");
        fs::write(image.path().join("file"), b"baked").unwrap();
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        let expected = SeedDigest {
            sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08".into(),
            bytes: 4,
        };

        let refused = prepare_home(
            image.path(),
            &disk.path().join("no-seed.tar"),
            &store,
            false,
            Some(&expected),
        )
        .unwrap_err()
        .to_string();

        assert!(refused.contains(&expected.sha256), "{refused}");
        assert!(!store.exists(), "the image's home was seeded");
    }

    // TEST_SCENARIO: the seed the runner expects is restored, hashed as it is read, and the disk records which seed it was. A later boot that still expects that seed — the controller has not yet seen the guest answer — mounts the store as it is. One that expects another seed refuses the home, because it is not the one this migration brought.
    #[test]
    fn the_expected_seed_is_restored_and_recorded_on_the_disk() {
        let share = TempDir::new("share");
        let archive = one_file_seed(share.path(), b"the old home");
        let expected = digest_of(&archive);
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");

        prepare_home(
            Path::new("/nonexistent"),
            &archive,
            &store,
            false,
            Some(&expected),
        )
        .unwrap();

        assert_eq!(fs::read(store.join("file")).unwrap(), b"the old home");
        let record = disk.path().join("system").join(guest::SEEDED_FROM_FILE);
        assert_eq!(fs::read_to_string(&record).unwrap(), expected.sha256);

        fs::write(store.join("file"), b"work since").unwrap();
        prepare_home(
            Path::new("/nonexistent"),
            &archive,
            &store,
            false,
            Some(&expected),
        )
        .unwrap();
        assert_eq!(fs::read(store.join("file")).unwrap(), b"work since");

        let other = SeedDigest {
            sha256: "0".repeat(64),
            ..expected
        };
        assert!(prepare_home(
            Path::new("/nonexistent"),
            &archive,
            &store,
            false,
            Some(&other)
        )
        .is_err());
    }

    // TEST_SCENARIO: a seed that is there but not the one expected — changed after the upload, or cut short — is refused whole. The digest is only known once the whole tar is read, so the refusal comes after the unpack, and must still leave neither a store nor a record behind.
    #[test]
    fn a_seed_that_is_not_the_one_expected_is_refused() {
        let share = TempDir::new("share");
        let archive = one_file_seed(share.path(), b"the old home");
        let honest = digest_of(&archive);
        for expected in [
            SeedDigest {
                sha256: "0".repeat(64),
                ..honest.clone()
            },
            SeedDigest {
                bytes: honest.bytes + 1,
                ..honest.clone()
            },
        ] {
            let disk = TempDir::new("disk");
            let store = disk.path().join("agent");
            assert!(prepare_home(
                Path::new("/nonexistent"),
                &archive,
                &store,
                false,
                Some(&expected)
            )
            .is_err());
            assert!(!store.exists());
            assert!(!disk.path().join("system").exists());
        }
    }

    // TEST_SCENARIO: a disk whose home came from the image — booted before its seed arrived — must not pass for a migrated one when a seed is expected: it has no record of a seed, so the boot is refused.
    #[test]
    fn a_home_from_the_image_is_refused_when_a_seed_is_expected() {
        let disk = TempDir::new("disk");
        let store = disk.path().join("agent");
        fs::create_dir_all(&store).unwrap();
        let expected = SeedDigest {
            sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08".into(),
            bytes: 4,
        };
        let refused = prepare_home(
            Path::new("/nonexistent"),
            &disk.path().join("seed.tar"),
            &store,
            true,
            Some(&expected),
        )
        .unwrap_err()
        .to_string();
        assert!(refused.contains("no seed"), "{refused}");
    }

    // TEST_SCENARIO: the share names no expected seed for a machine that was never migrated, and that reads as none; a record the runner wrote that does not parse is an error, so the boot does not guess.
    #[test]
    fn the_expected_seed_record_is_read_strictly() {
        let share = TempDir::new("share");
        let path = share.path().join("seed-expected");
        assert_eq!(expected_seed(&path).unwrap(), None);
        let seed = SeedDigest {
            sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08".into(),
            bytes: 4,
        };
        fs::write(&path, seed.line()).unwrap();
        assert_eq!(expected_seed(&path).unwrap(), Some(seed));
        fs::write(&path, "garbage").unwrap();
        assert!(expected_seed(&path).is_err());
    }

    // TEST_SCENARIO: a failure shows at the end of a log, so the cap on the previous boot trims its start. Trimming the whole file, or keeping the head, would throw away the only record of why a machine died.
    #[test]
    fn the_boot_log_cap_keeps_the_end() {
        let dir = TempDir::new("log");
        let path = dir.path().join(BOOT_LOG_NAME);
        fs::write(
            &path,
            format!("older than the cap{}the failure", "x".repeat(100)),
        )
        .unwrap();

        keep_tail(&path, 11);

        assert_eq!(fs::read_to_string(&path).unwrap(), "the failure");
        assert!(
            !with_suffix(&path, ".trim").exists(),
            "the trimmed copy replaces the log"
        );
    }

    #[test]
    fn a_short_boot_log_is_left_alone() {
        let dir = TempDir::new("log");
        let path = dir.path().join(BOOT_LOG_NAME);
        fs::write(&path, b"short").unwrap();

        keep_tail(&path, 1 << 20);

        assert_eq!(fs::read_to_string(&path).unwrap(), "short");
    }

    // TEST_SCENARIO: an image's launch record may name a bare command, which a container runtime resolves against PATH. Refusing one would fail a machine on an entrypoint that works everywhere else.
    #[test]
    fn the_image_entrypoint_is_resolved_like_a_shell_would() {
        let dir = TempDir::new("path");
        fs::write(dir.path().join("harness"), b"#!/bin/sh\n").unwrap();
        fs::set_permissions(
            dir.path().join("harness"),
            fs::Permissions::from_mode(0o755),
        )
        .unwrap();
        fs::write(dir.path().join("notes"), b"data").unwrap();
        fs::set_permissions(dir.path().join("notes"), fs::Permissions::from_mode(0o644)).unwrap();
        let search = Some(dir.path().as_os_str().to_owned());

        assert_eq!(
            look_path(OsStr::new("harness"), search.clone()).unwrap(),
            dir.path().join("harness")
        );
        assert!(
            look_path(OsStr::new("notes"), search.clone()).is_err(),
            "a file on PATH that nobody can run is not the entrypoint"
        );
        let absolute = dir.path().join("harness");
        assert_eq!(
            look_path(absolute.as_os_str(), search).unwrap(),
            absolute,
            "an absolute entrypoint is taken as given"
        );
    }

    // TEST_SCENARIO: smolvm starts platform-init in the image's WORKDIR, and pivoting into the platform's root leaves the process at "/", where `node dist/main.js` under WORKDIR /app finds nothing. The directory saved before the pivot is entered again once the platform's root is in place; one the platform's root lacks leaves the process where the pivot left it rather than failing the boot.
    #[test]
    fn the_image_working_directory_survives_the_pivot() {
        let before = std::env::current_dir().unwrap();
        let dir = TempDir::new("workdir");
        let app = dir.path().join("app");
        fs::create_dir(&app).unwrap();

        enter_workdir(&app);
        assert_eq!(
            std::env::current_dir().unwrap(),
            app.canonicalize().unwrap()
        );

        enter_workdir(&dir.path().join("missing"));
        assert_eq!(
            std::env::current_dir().unwrap(),
            app.canonicalize().unwrap(),
            "a directory the platform's root lacks is a warning, not a move"
        );
        std::env::set_current_dir(before).unwrap();
    }

    // TEST_SCENARIO: a root is kept only when the runner names this boot's image and the disk records the same one for the root. A runner from before the record, a disk from the layout that emptied its root every boot, and an image that changed each start from an empty upper layer, so an old image's writes never lie over a new one.
    #[test]
    fn a_root_is_kept_only_for_the_image_that_wrote_it() {
        let image = "local-dir:/images/sha256-a/rootfs 1234 1700000000.5";
        assert_eq!(fresh_reason(Some(image), Some(image)), None);
        assert!(fresh_reason(Some(image), Some("quay.io/x/vm:1"))
            .unwrap()
            .contains("image changed"));
        assert!(fresh_reason(Some(image), None)
            .unwrap()
            .contains("records no image"));
        assert!(fresh_reason(None, Some(image))
            .unwrap()
            .contains("names no image"));
        assert!(fresh_reason(None, None).is_some());
    }

    // TEST_SCENARIO: an image names its root generation as a key, and the root is kept only when the key line is exactly the one the root was written under. An image that extends the default one appends its own segment, so its key starts with the default's and still boots on an empty root; so do a bumped key and the integer generation of the images before keys.
    #[test]
    fn a_root_is_kept_only_under_an_equal_generation_key() {
        let default = "root-generation default-1";
        assert_eq!(fresh_reason(Some(default), Some(default)), None);
        for other in [
            "root-generation default-1/gepa-1",
            "root-generation default-2",
            "root-compat 1",
        ] {
            assert!(
                fresh_reason(Some(other), Some(default)).is_some(),
                "{other}"
            );
            assert!(
                fresh_reason(Some(default), Some(other)).is_some(),
                "{other}"
            );
        }
    }

    // TEST_SCENARIO: the records are read as one trimmed line. A missing or empty record names no image, so a share from an older runner reads as unknown rather than as an image called "". A record that is present but holds no text, or that cannot be read at all, is an error rather than a name.
    #[test]
    fn an_image_record_is_one_line_or_none() {
        let dir = TempDir::new("record");
        let path = dir.path().join("image");
        assert_eq!(image_record(&path).unwrap(), None);
        fs::write(&path, "\n").unwrap();
        assert_eq!(image_record(&path).unwrap(), None);
        fs::write(&path, "quay.io/x/vm:1\n").unwrap();
        assert_eq!(
            image_record(&path).unwrap().as_deref(),
            Some("quay.io/x/vm:1")
        );
        fs::write(&path, [0xff, 0xfe]).unwrap();
        assert!(
            image_record(&path).is_err(),
            "a record of no text read as none"
        );
        assert!(
            image_record(&path.join("image")).is_err(),
            "an unreadable record read as none"
        );
    }

    // TEST_SCENARIO: a generation record the boot cannot read says nothing about the generation, so the kept root of the last boot is not touched: the boot fails naming the record it could not read, leaving the upper layer and its record where the next boot finds them. The first read is a path under a file, which no reader can open; the second is a record that holds bytes of no text.
    #[test]
    fn an_unreadable_generation_record_leaves_the_kept_root_alone() {
        let disk = TempDir::new("unreadable-record");
        let layers = FreshRoot::on(disk.path());
        let share = TempDir::new("record-share");
        let booting = share.path().join("image");
        fs::write(&booting, b"image-a\n").unwrap();
        fs::create_dir_all(layers.upper.join("usr/local")).unwrap();
        fs::write(layers.upper.join("usr/local/tool"), b"x").unwrap();
        fs::write(&layers.image, b"image-a\n").unwrap();

        let blocker = share.path().join("blocker");
        fs::write(&blocker, b"x").unwrap();
        let refused = layers
            .check_generation(&blocker.join("image"))
            .unwrap_err()
            .to_string();
        assert!(refused.contains("image record"), "{refused}");

        fs::write(&layers.image, [0xff, 0xfe]).unwrap();
        let refused = layers.check_generation(&booting).unwrap_err().to_string();
        assert!(refused.contains("image record"), "{refused}");

        assert!(
            layers.upper.join("usr/local/tool").is_file(),
            "an unreadable record cleared the kept root"
        );
        assert!(layers.image.is_file(), "the record went with the root");
        assert!(!with_suffix(&layers.kept, ".discarded.1").exists());
        assert!(!with_suffix(&layers.kept, ".discarded.2").exists());

        fs::write(&layers.image, b"image-a\n").unwrap();
        let generation = layers.check_generation(&booting).unwrap();
        assert_eq!(
            generation,
            RootGeneration {
                booting: Some("image-a".to_string()),
                fresh: None,
            },
            "a readable record of the same image no longer keeps the root"
        );
        layers.clear(generation.fresh.is_some(), 3).unwrap();
        assert!(layers.upper.join("usr/local/tool").is_file());
    }

    // TEST_SCENARIO: a boot validates both root-generation records before rotating old boot logs or claiming the disk layout, so an unreadable or non-UTF-8 record leaves previous logs and an empty layout mark untouched. Once the records are readable — including absent or whitespace-only records — the boot rotates logs, marks the layout, and returns the generation verdict.
    #[test]
    fn an_unreadable_generation_record_leaves_old_logs_and_layout_alone() {
        let disk = TempDir::new("unreadable-boot");
        let layers = FreshRoot::on(disk.path());
        let share = TempDir::new("boot-share");
        let booting = share.path().join("image");
        fs::write(&booting, b"image-a\n").unwrap();
        fs::create_dir_all(layers.upper.join("usr/local")).unwrap();
        fs::write(layers.upper.join("usr/local/tool"), b"x").unwrap();
        fs::write(&layers.image, b"image-a\n").unwrap();

        let log_dir = guest::system_store(disk.path(), "log");
        fs::create_dir_all(&log_dir).unwrap();
        let current_log = log_dir.join(BOOT_LOG_NAME);
        let rotated_log = with_suffix(&current_log, ROTATED_SUFFIX);
        let prev_log = with_suffix(&current_log, ".prev");
        fs::write(&current_log, b"last boot log\n").unwrap();
        fs::write(&rotated_log, b"rotated log\n").unwrap();
        fs::write(&prev_log, b"previous boot log\n").unwrap();

        let layout = guest::system_store(disk.path(), guest::LAYOUT_FILE);
        fs::write(&layout, b"").unwrap();

        let blocker = share.path().join("blocker");
        fs::write(&blocker, b"x").unwrap();
        let refused =
            prepare_disk_for_boot(disk.path(), &blocker.join("image"), |_| {}, |_| {}, |_| {})
                .unwrap_err()
                .to_string();
        assert!(refused.contains("image record"), "{refused}");

        fs::write(&layers.image, [0xff, 0xfe]).unwrap();
        let refused = prepare_disk_for_boot(disk.path(), &booting, |_| {}, |_| {}, |_| {})
            .unwrap_err()
            .to_string();
        assert!(refused.contains("image record"), "{refused}");

        assert_eq!(
            fs::read_to_string(&current_log).unwrap(),
            "last boot log\n",
            "an unreadable generation record rotated the current boot log"
        );
        assert_eq!(
            fs::read_to_string(&rotated_log).unwrap(),
            "rotated log\n",
            "an unreadable generation record removed the rotated boot log"
        );
        assert_eq!(
            fs::read_to_string(&prev_log).unwrap(),
            "previous boot log\n",
            "an unreadable generation record overwrote the previous boot log"
        );
        assert_eq!(
            fs::read_to_string(&layout).unwrap(),
            "",
            "an unreadable generation record rewrote the empty layout marker"
        );
        assert!(layers.upper.join("usr/local/tool").is_file());

        fs::write(&layers.image, b"   \n").unwrap();
        let missing_share_record = share.path().join("absent-image");
        let generation =
            prepare_disk_for_boot(disk.path(), &missing_share_record, |_| {}, |_| {}, |_| {})
                .unwrap();
        assert_eq!(generation.booting, None);
        assert!(generation.fresh.is_some());
        assert_eq!(fs::read_to_string(&prev_log).unwrap(), "last boot log\n");
        assert!(!rotated_log.exists());
        assert_eq!(
            fs::read_to_string(&layout).unwrap(),
            format!("{}\n", guest::LAYOUT_VERSION)
        );
    }

    // TEST_SCENARIO: on a rollback to an older platform-init, a disk written by a newer layout may lay out system/rootfs differently (for example with `kept` as a file rather than a directory). Checking layout compatibility read-only before reading either generation record reports the newer-layout refusal instead of a generation-record read error, and writes nothing to the logs or layout marker.
    #[test]
    fn a_newer_layout_fails_before_reading_generation_records() {
        let disk = TempDir::new("newer-layout-boot");
        let layers = FreshRoot::on(disk.path());
        let share = TempDir::new("newer-layout-share");
        let booting = share.path().join("image");
        fs::write(&booting, b"image-a\n").unwrap();

        let layout = guest::system_store(disk.path(), guest::LAYOUT_FILE);
        fs::create_dir_all(layout.parent().unwrap()).unwrap();
        let newer_version = format!("{}\n", guest::LAYOUT_VERSION + 1);
        fs::write(&layout, &newer_version).unwrap();

        fs::create_dir_all(&layers.store).unwrap();
        fs::write(&layers.kept, b"newer-layout-entry").unwrap();

        let log_dir = guest::system_store(disk.path(), "log");
        fs::create_dir_all(&log_dir).unwrap();
        let current_log = log_dir.join(BOOT_LOG_NAME);
        let rotated_log = with_suffix(&current_log, ROTATED_SUFFIX);
        fs::write(&current_log, b"newer boot log\n").unwrap();
        fs::write(&rotated_log, b"newer rotated log\n").unwrap();

        let mut attached = false;
        let refused =
            prepare_disk_for_boot(disk.path(), &booting, |_| {}, |_| attached = true, |_| {})
                .unwrap_err()
                .to_string();
        assert!(
            refused.contains("a newer platform-init wrote"),
            "expected newer-layout refusal, got: {refused}"
        );
        assert!(
            !attached,
            "boot log was attached for an incompatible layout"
        );
        assert_eq!(fs::read_to_string(&layout).unwrap(), newer_version);
        assert_eq!(
            fs::read_to_string(&current_log).unwrap(),
            "newer boot log\n"
        );
        assert_eq!(
            fs::read_to_string(&rotated_log).unwrap(),
            "newer rotated log\n"
        );
        assert_eq!(fs::read(&layers.kept).unwrap(), b"newer-layout-entry");
    }

    // TEST_SCENARIO: the boot matrix watches the console for the "storage disk mounted" milestone, so it must reach the console before layout or generation-record reads run. Its disk-log copy is written only after validation succeeds and the new boot log is attached.
    #[test]
    fn the_mount_milestone_reaches_the_console_before_validation_and_the_disk_log_after_attach() {
        let disk = TempDir::new("mount-milestone");
        let layers = FreshRoot::on(disk.path());
        let share = TempDir::new("mount-milestone-share");
        let booting = share.path().join("image");
        fs::write(&booting, b"image-a\n").unwrap();
        fs::create_dir_all(&layers.kept).unwrap();
        fs::write(&layers.image, [0xff, 0xfe]).unwrap();

        let expected = format!("storage disk mounted at {}", disk.path().display());
        let events = std::cell::RefCell::new(Vec::new());
        let err = prepare_disk_for_boot(
            disk.path(),
            &booting,
            |line| events.borrow_mut().push(format!("console:{line}")),
            |_| events.borrow_mut().push("attach_log".to_string()),
            |line| events.borrow_mut().push(format!("disk_log:{line}")),
        )
        .unwrap_err()
        .to_string();
        assert!(err.contains("image record"), "{err}");
        assert_eq!(*events.borrow(), vec![format!("console:{expected}")]);

        fs::write(&layers.image, b"image-a\n").unwrap();
        events.borrow_mut().clear();
        prepare_disk_for_boot(
            disk.path(),
            &booting,
            |line| events.borrow_mut().push(format!("console:{line}")),
            |_| events.borrow_mut().push("attach_log".to_string()),
            |line| events.borrow_mut().push(format!("disk_log:{line}")),
        )
        .unwrap();
        assert_eq!(
            *events.borrow(),
            vec![
                format!("console:{expected}"),
                "attach_log".to_string(),
                format!("disk_log:{expected}"),
            ]
        );
    }

    // TEST_SCENARIO: the last boot's /tmp is moved aside so the boot starts on an empty one, and the background delete reclaims it and a home cache an earlier boot moved aside by name, without following a link and without touching anything else. An empty folder, or none, is left as it is.
    #[test]
    fn a_discarded_folder_is_moved_aside_and_deleted() {
        let store = TempDir::new("scratch");
        let target = TempDir::new("target");
        fs::write(target.path().join("kept"), b"x").unwrap();
        fs::create_dir(store.path().join("tmp")).unwrap();
        std::os::unix::fs::symlink(target.path(), store.path().join("tmp/link")).unwrap();
        fs::write(store.path().join("tmp.notes"), b"x").unwrap();
        fs::write(store.path().join(".cache.discarded.3"), b"x").unwrap();

        let tmp = discard(&store.path().join("tmp"), 7).unwrap().unwrap();
        assert_eq!(tmp, store.path().join("tmp.discarded.7"));
        assert!(fs::symlink_metadata(store.path().join("tmp")).is_err());
        fs::create_dir(store.path().join("tmp")).unwrap();
        assert_eq!(discard(&store.path().join("tmp"), 8).unwrap(), None);
        assert_eq!(discard(&store.path().join("absent"), 8).unwrap(), None);

        purge_discarded(store.path(), &["tmp".to_string()]);
        assert!(!tmp.exists());
        assert!(
            store.path().join(".cache.discarded.3").exists(),
            "another name is not purged"
        );
        purge_discarded(store.path(), &HOME_CACHES);
        assert!(!store.path().join(".cache.discarded.3").exists());
        assert!(
            target.path().join("kept").is_file(),
            "the link was not followed"
        );
        assert!(store.path().join("tmp.notes").is_file());
        assert!(store.path().join("tmp").is_dir());
    }

    // TEST_SCENARIO: an image ships its font, package and linker caches in /var/cache, and emptying it every boot had each boot rebuild them. /var/cache is no scratch folder, so it stays the image's and the kept root's.
    #[test]
    fn the_images_var_cache_is_not_emptied() {
        assert!(SCRATCH_DIRS.iter().all(|(dir, _)| *dir != "/var/cache"));
    }

    // TEST_SCENARIO: a new image boots on an empty upper, and the old one can hold millions of files, which deleted in place hold up the boot for minutes. Clearing renames the kept upper aside with its image record, so nothing under the old names is left to mount, and a later delete takes it away. A root kept for the same image is left as it is, while the work layer is emptied on every boot.
    #[test]
    fn a_new_image_moves_the_old_root_aside_without_deleting_it() {
        let disk = TempDir::new("fresh-root");
        let layers = FreshRoot::on(disk.path());
        fs::create_dir_all(layers.upper.join("usr/local")).unwrap();
        fs::write(layers.upper.join("usr/local/tool"), b"x").unwrap();
        fs::write(&layers.image, b"image-a\n").unwrap();
        fs::create_dir_all(layers.work.join("work")).unwrap();

        layers.clear(false, 1).unwrap();
        assert!(
            layers.upper.join("usr/local/tool").is_file(),
            "a kept root was cleared"
        );
        assert!(!layers.work.exists());

        layers.clear(true, 2).unwrap();
        assert!(!layers.kept.exists());
        let aside = with_suffix(&layers.kept, ".discarded.2");
        assert!(
            aside.join("upper/usr/local/tool").is_file(),
            "the old root was deleted on the boot path"
        );
        assert!(image_record(&aside.join("image")).unwrap().is_some());

        purge_discarded(&layers.store, &DISCARDED_LAYERS);
        assert!(!aside.exists());
    }

    // TEST_SCENARIO: a tagged cache in a temporary folder is a cache only for as long as its tool says so, and the tool says so with things it can take back while a pass runs: the mark file can be removed, work can be written into the same directory and the directory can be renamed, between the pass reading the mark and the pass deleting. Nothing the platform can read makes that safe, so no pass serves a temporary folder at all: a boot hands the pass the home's caches and nothing else, whatever mark a directory in /tmp carries. The regression is the review's own scenario run through the boot's own folder list: an old tagged /tmp directory repurposed into a workspace is never listed, never authorized and never deleted, while the caches the pass does serve go.
    #[test]
    fn a_temporary_folder_is_served_by_no_pass_however_a_tool_marks_it() {
        let home = TempDir::new("evict-tmp-home");
        let h = fs::canonicalize(home.path()).unwrap();
        let tmp = TempDir::new("evict-tmp");
        let s = fs::canonicalize(tmp.path()).unwrap();
        for dir in [".cache/go-build", ".npm/_cacache"] {
            fs::create_dir_all(h.join(dir)).unwrap();
            fs::write(h.join(dir).join("blob"), b"c").unwrap();
        }
        fs::create_dir_all(s.join("cache/draft")).unwrap();
        fs::write(s.join("cache/draft/only-copy.md"), b"the only copy").unwrap();
        fs::write(
            s.join("cache/CACHEDIR.TAG"),
            "Signature: 8a477f597d28d172789f06886806bc55",
        )
        .unwrap();
        let later = long_after();

        let served = scratch_folders(&h);
        assert_eq!(
            served.iter().map(|(dir, _)| dir.clone()).collect::<Vec<_>>(),
            [h.join(".cache"), h.join(".npm")],
            "the folders a boot serves are the home's caches, and no temporary folder is among them"
        );
        let roots = open_scratch_roots(&served);
        let listed = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let mut shown: Vec<_> = listed.iter().map(|entry| entry.shown.clone()).collect();
        shown.sort();
        assert_eq!(
            shown,
            [h.join(".cache/go-build"), h.join(".npm/_cacache")],
            "the pass lists the home's caches and nothing of a temporary folder"
        );
        for entry in &listed {
            assert!(evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap());
        }

        fs::remove_file(s.join("cache/CACHEDIR.TAG")).unwrap();
        fs::create_dir_all(s.join("cache/draft")).unwrap();
        fs::write(s.join("cache/draft/only-copy.md"), b"the only copy").unwrap();
        fs::rename(s.join("cache"), s.join("workspace")).unwrap();
        assert_eq!(
            fs::read(s.join("workspace/draft/only-copy.md")).unwrap(),
            b"the only copy",
            "work in a temporary folder survives every pass, whatever mark the directory carried"
        );
        for emptied in [".cache/go-build", ".npm/_cacache"] {
            assert_eq!(
                fs::read_dir(h.join(emptied)).unwrap().count(),
                0,
                "the cache is emptied where it stands"
            );
        }
    }

    // TEST_SCENARIO: the home's XDG cache directory holds user-specific non-essential data and npm's folder holds its documented cache, so a pass deletes their entries, while the agent's own work beside them stays: an untagged entry of the home itself is no candidate, and neither is anything in a temporary folder, which the boot does not hand a pass at all.
    #[test]
    fn a_folder_a_specification_calls_a_cache_is_served_and_no_other() {
        let home = TempDir::new("evict-declared");
        let h = fs::canonicalize(home.path()).unwrap();
        fs::create_dir_all(h.join(".cache/huggingface/model")).unwrap();
        fs::write(h.join(".cache/huggingface/model/weights"), b"w").unwrap();
        fs::create_dir_all(h.join(".npm/_cacache/content")).unwrap();
        fs::write(h.join(".npm/_cacache/content/blob"), b"c").unwrap();
        fs::create_dir_all(h.join("work/checkout/src")).unwrap();
        fs::write(h.join("work/checkout/src/main.rs"), b"fn main() {}").unwrap();
        let later = long_after();
        let roots = open_scratch_roots(&scratch_folders(&h));
        let offered = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let mut shown: Vec<_> = offered.iter().map(|entry| entry.shown.clone()).collect();
        shown.sort();
        assert_eq!(
            shown,
            [h.join(".cache/huggingface"), h.join(".npm/_cacache")],
            "a pass lists the home's caches and nothing else of the home"
        );
        for entry in &offered {
            assert!(evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap());
        }
        assert!(
            h.join("work/checkout/src/main.rs").is_file(),
            "the agent's own work in its home is no entry of a cache folder, and stays"
        );
    }

    // TEST_SCENARIO: a scratch folder that is itself a symlink to the agent's work, such as a ~/.cache pointed at a work directory, is not scratch: a pass offers nothing from it, and the work's long-unused file stays. A folder swapped for such a link after the pass opened it is still evicted from where it was opened, and the link's target keeps its file of the same name.
    #[test]
    fn a_scratch_folder_that_is_a_symlink_is_not_followed() {
        let home = TempDir::new("evict-linked-home");
        let h = home.path();
        fs::create_dir_all(h.join("work")).unwrap();
        fs::write(h.join("work/main.rs"), b"fn main() {}").unwrap();
        std::os::unix::fs::symlink("work", h.join(".cache")).unwrap();
        fs::create_dir_all(h.join(".npm/_cacache")).unwrap();
        fs::write(h.join(".npm/main.rs"), b"cache").unwrap();
        let later = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0];

        let roots = open_scratch_roots(&[
            (h.join(".cache"), mount_of(h)),
            (h.join(".npm"), mount_of(h)),
        ]);
        let offered = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let mut shown: Vec<_> = offered.iter().map(|entry| entry.shown.clone()).collect();
        shown.sort();
        assert_eq!(shown, [h.join(".npm/_cacache"), h.join(".npm/main.rs")]);

        fs::rename(h.join(".npm"), h.join("npm-moved")).unwrap();
        std::os::unix::fs::symlink("work", h.join(".npm")).unwrap();
        for entry in &offered {
            // TEST_SCENARIO: the descriptor the pass opened still names the folder that moved, so the entries are emptied there; a folder that is a cache by specification is emptied whatever its name now denotes.
            evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap();
        }
        assert_eq!(fs::read(h.join("work/main.rs")).unwrap(), b"fn main() {}");
        assert!(!h.join("npm-moved/main.rs").exists(), "the cache file goes");
        assert_eq!(
            fs::read_dir(h.join("npm-moved/_cacache")).unwrap().count(),
            0,
            "the cache directory is emptied where it stands, and keeps its emptied name"
        );
    }

    fn mount_of(path: &Path) -> u64 {
        statx(libc::AT_FDCWD, path).unwrap().stx_mnt_id
    }

    // TEST_SCENARIO: an entry as a pass over a folder a specification calls a cache lists one, with nothing held and no age floor in its way.
    fn cache_entry(path: &Path) -> ScratchEntry {
        ScratchEntry {
            root: OpenOptions::new()
                .read(true)
                .custom_flags(libc::O_DIRECTORY | libc::O_NOFOLLOW | libc::O_CLOEXEC)
                .open(path.parent().unwrap())
                .unwrap(),
            name: path.file_name().unwrap().to_owned(),
            shown: path.to_path_buf(),
            used: 0,
            bytes: 0,
            age: EVICT_AGES[3],
            disk: None,
            mount: mount_of(path),
        }
    }

    // TEST_SCENARIO: the guest's state is one value the whole guest shares, so the two tests that publish it keep out of each other's way.
    static PUBLISHED: std::sync::Mutex<()> = std::sync::Mutex::new(());

    // TEST_SCENARIO: a pass that has just begun: nothing served, no sweep behind it, and nothing freed yet.
    fn idle() -> PassRun<'static> {
        PassRun {
            started: None,
            served: None,
            swept_at: None,
            now: 0,
            freed: 0,
        }
    }

    fn long_after() -> u64 {
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0]
    }

    fn identity(path: &Path) -> (u32, u32, u64) {
        let info = statx(libc::AT_FDCWD, path).unwrap();
        (info.stx_dev_major, info.stx_dev_minor, info.stx_ino)
    }

    // UNIT_BOUNDARY_DESCRIPTION: a `/proc` of the test's own, in which one process of one thread holds what `held` names open, read by the same scan the pass runs: the tests hold what a guest's root sees and a runner's user does not, so a scan of the real `/proc` would stop on the first process of another user rather than say anything about eviction.
    fn proc_holding(dir: &Path, held: &[&Path]) -> Option<HashSet<(u32, u32, u64)>> {
        let task = dir.join("1").join("task").join("1");
        fs::create_dir_all(task.join("fd")).unwrap();
        for (n, path) in held.iter().enumerate() {
            std::os::unix::fs::symlink(path, task.join("fd").join(n.to_string())).unwrap();
        }
        in_use(dir)
    }

    // UNIT_BOUNDARY_DESCRIPTION: runs the test `name` again in a child of the test binary, as the one test there, and returns false when this process is that child. A BSD lock belongs to the open file, and a process that another test starts gets a copy of every descriptor open at that moment, so it keeps a lock this test took until it execs or exits, even after this test dropped its own descriptor. A test that locks an entry, drops the lock and expects to take it again needs a process in which no other test starts processes.
    fn in_a_process_of_its_own(name: &str) -> bool {
        const INSIDE: &str = "PLATFORM_INIT_TEST_IN_A_PROCESS_OF_ITS_OWN";
        if std::env::var_os(INSIDE).is_some() {
            return false;
        }
        let status = std::process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", name, "--test-threads=1", "--nocapture"])
            .env(INSIDE, "1")
            .status()
            .unwrap();
        assert!(status.success(), "{name} failed in a process of its own");
        true
    }

    // UNIT_BOUNDARY_DESCRIPTION: runs the test `name` again in a child of the test binary with a mount namespace of its own, and a user namespace unless it runs as root, so it may bind mount without root and without touching the host's mounts, and returns false when this process is that child. A host that allows no such namespace skips the test, with a line saying so.
    fn in_mount_namespace(name: &str) -> bool {
        const INSIDE: &str = "PLATFORM_INIT_TEST_IN_MOUNT_NAMESPACE";
        if std::env::var_os(INSIDE).is_some() {
            return false;
        }
        let unshare = || {
            let mut command = std::process::Command::new("unshare");
            // SAFETY: geteuid(2) reads no memory of this process and cannot fail.
            if unsafe { libc::geteuid() } != 0 {
                command.args(["--user", "--map-root-user"]);
            }
            command.arg("--mount");
            command
        };
        let probe = unshare().args(["mount", "--bind", "/tmp", "/tmp"]).output();
        if !probe.is_ok_and(|probe| probe.status.success()) {
            eprintln!(
                "skipping {name}: this host allows no user and mount namespace to bind mount in"
            );
            return true;
        }
        let status = unshare()
            .arg(std::env::current_exe().unwrap())
            .args(["--exact", name, "--test-threads=1", "--nocapture"])
            .env(INSIDE, "1")
            .status()
            .unwrap();
        assert!(status.success(), "{name} failed in its mount namespace");
        true
    }

    // TEST_SCENARIO: a work directory bound into a home cache on the same disk has the cache's device, so only its mount tells it apart from scratch. The entry holding it is kept whole and its own old files stay with it, a single file bound in place is kept, a cache folder the work is bound onto is skipped, and only the plain cache entry beside them goes. A delete that meets a mount anyway, such as one made after a pass looked, stops there with an error and the work it shows stays. Binding needs a mount namespace, so the test runs in one of its own (in_mount_namespace).
    #[test]
    fn eviction_never_deletes_through_a_mount() {
        if in_mount_namespace("boot::tests::eviction_never_deletes_through_a_mount") {
            return;
        }
        let home = TempDir::new("evict-mounts");
        let h = home.path();
        for dir in ["work", "notes", ".cache/tool/inner", ".cache/plain", ".npm"] {
            fs::create_dir_all(h.join(dir)).unwrap();
        }
        fs::write(h.join("work/main.rs"), b"fn main() {}").unwrap();
        fs::write(h.join("notes/todo.md"), b"ship it").unwrap();
        fs::write(h.join(".cache/tool/old"), b"x").unwrap();
        fs::write(h.join(".cache/plain/old"), b"x").unwrap();
        fs::write(h.join(".cache/single"), b"").unwrap();
        let boot = [
            (h.join(".cache"), mount_of(h)),
            (h.join(".npm"), mount_of(h)),
        ];
        mount(&h.join("work"), &h.join(".cache/tool/inner"), libc::MS_BIND).unwrap();
        mount(
            &h.join("notes/todo.md"),
            &h.join(".cache/single"),
            libc::MS_BIND,
        )
        .unwrap();
        mount(&h.join("notes"), &h.join(".npm"), libc::MS_BIND).unwrap();
        let later = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0];

        let roots = open_scratch_roots(&boot);
        let offered = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let shown: Vec<_> = offered.iter().map(|entry| entry.shown.clone()).collect();
        assert_eq!(shown, [h.join(".cache/plain")]);
        for entry in &offered {
            assert!(evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap());
        }
        assert!(remove_all(&h.join(".cache/tool")).is_err());
        assert!(remove_all(&h.join(".npm")).is_err());

        assert_eq!(fs::read(h.join("work/main.rs")).unwrap(), b"fn main() {}");
        assert_eq!(fs::read(h.join("notes/todo.md")).unwrap(), b"ship it");
        // TEST_SCENARIO: the entry is emptied and its name left standing, since removing the name would be a check and a removal a tool can act between; what the pass took is the tree, and an empty name costs nothing.
        assert!(
            fs::read_dir(h.join(".cache/plain"))
                .unwrap()
                .next()
                .is_none(),
            "the entry is emptied, and the name it was listed under is left standing and empty"
        );
        for point in [".cache/tool/inner", ".cache/single", ".npm"] {
            // SAFETY: the path is NUL-terminated and outlives the call.
            assert_eq!(
                unsafe { libc::umount2(cstring(h.join(point).as_os_str()).unwrap().as_ptr(), 0) },
                0
            );
        }
    }

    // TEST_SCENARIO: a tool that locks a file deep in its cache still needs it, so the whole entry holding it stays while the lock is held — a BSD lock or a POSIX one — however long the entry has gone unused, and an unlocked entry beside it goes. Once the lock is released, the entry is offered again. The lock table is the kernel's own, which this test process's locks are in.
    #[test]
    fn an_entry_holding_a_locked_file_is_kept_whole() {
        let home = TempDir::new("evict-locked");
        let h = home.path();
        for dir in [".cache/tool/sub", ".cache/posix", ".cache/plain"] {
            fs::create_dir_all(h.join(dir)).unwrap();
        }
        for file in [
            ".cache/tool/sub/db",
            ".cache/tool/other",
            ".cache/posix/db",
            ".cache/plain/old",
        ] {
            fs::write(h.join(file), b"x").unwrap();
        }
        let roots = open_scratch_roots(&[(h.join(".cache"), mount_of(h))]);
        let later = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0];
        let offered = || {
            let locked = locked_files(&fs::read_to_string("/proc/locks").unwrap());
            let mut shown: Vec<_> =
                scratch_entries(&roots, &locked, &HashSet::new(), later, EVICT_AGES[3])
                    .into_iter()
                    .map(|entry| entry.shown)
                    .collect();
            shown.sort();
            shown
        };

        let bsd = File::open(h.join(".cache/tool/sub/db")).unwrap();
        // SAFETY: the descriptor is open for the call and flock takes no pointer.
        assert_eq!(unsafe { libc::flock(bsd.as_raw_fd(), libc::LOCK_EX) }, 0);
        let posix = OpenOptions::new()
            .write(true)
            .open(h.join(".cache/posix/db"))
            .unwrap();
        // SAFETY: a zeroed flock is a valid value, and every field the call reads is set below.
        let mut range: libc::flock = unsafe { std::mem::zeroed() };
        range.l_type = libc::F_WRLCK as _;
        range.l_whence = libc::SEEK_SET as _;
        // SAFETY: range is a flock that outlives the call.
        assert_eq!(
            unsafe { libc::fcntl(posix.as_raw_fd(), libc::F_SETLK, &range) },
            0
        );
        assert_eq!(offered(), [h.join(".cache/plain")]);

        drop(bsd);
        drop(posix);
        // UNIT_BOUNDARY_DESCRIPTION: a BSD lock belongs to the open file, and a parallel test's child shares that file between its fork and its exec, so the lock can outlive the drop for a moment.
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(5);
        let mut shown = offered();
        while shown.len() < 3 && std::time::Instant::now() < deadline {
            std::thread::sleep(std::time::Duration::from_millis(10));
            shown = offered();
        }
        assert_eq!(
            shown,
            [
                h.join(".cache/plain"),
                h.join(".cache/posix"),
                h.join(".cache/tool")
            ]
        );
    }

    // TEST_SCENARIO: a tool that rebuilds from a cache writes it, and one that only reads a cache holds its files open and takes no lock, so neither the entry's times nor the kernel's lock table say it is in use; a pass that trusted them would delete what the tool is reading. What a process holds open in an entry, and the entry a process sits in, keep it out of the pass while a tagged entry beside them goes.
    #[test]
    fn an_entry_a_process_has_open_is_not_offered() {
        let scratch = TempDir::new("evict-open");
        let s = fs::canonicalize(scratch.path()).unwrap();
        for entry in ["checkout/src", "idle"] {
            fs::create_dir_all(s.join(entry)).unwrap();
        }
        fs::write(s.join("checkout/src/main.rs"), b"fn main() {}").unwrap();
        fs::write(s.join("idle/blob"), b"x").unwrap();
        let roots = open_scratch_roots(&[(s.clone(), mount_of(&s))]);
        let later = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0];
        let offered = |held: &HashSet<(u32, u32, u64)>| {
            let mut shown: Vec<_> =
                scratch_entries(&roots, &HashSet::new(), held, later, EVICT_AGES[3])
                    .into_iter()
                    .map(|entry| entry.shown)
                    .collect();
            shown.sort();
            shown
        };

        assert_eq!(
            offered(&HashSet::new()),
            [s.join("checkout"), s.join("idle")],
            "an entry nothing has open is offered"
        );

        let reader = File::open(s.join("checkout/src/main.rs")).unwrap();
        let proc = TempDir::new("evict-open-proc");
        let open = proc_holding(proc.path(), &[&s.join("checkout/src/main.rs")]).unwrap();
        assert!(
            open.contains(&identity(&s.join("checkout/src/main.rs"))),
            "the scan does not see the file a process holds open"
        );
        assert_eq!(
            offered(&open),
            [s.join("idle")],
            "a file a process holds open keeps its entry whole"
        );
        drop(reader);

        assert_eq!(
            offered(&HashSet::from([identity(&s.join("checkout"))])),
            [s.join("idle")],
            "a process that sits in an entry keeps it, by the directory's identity and not by its name"
        );
    }

    // TEST_SCENARIO: a pass lists its entries, then walks them, and a walk of a full disk takes time: a tool that opens a file in an entry after it was listed is using it all the same, and a pass that deleted it would take what the tool is reading. Each entry is looked at again where it stands before it goes, with what processes hold read anew, so the tagged entry a tool just opened stays while the one beside it goes. The test takes the entry's lock again after it dropped it, so it runs in a process of its own (in_a_process_of_its_own).
    #[test]
    fn an_entry_a_tool_opens_after_the_pass_listed_it_is_kept() {
        if in_a_process_of_its_own(
            "boot::tests::an_entry_a_tool_opens_after_the_pass_listed_it_is_kept",
        ) {
            return;
        }
        let scratch = TempDir::new("evict-late-open");
        let s = fs::canonicalize(scratch.path()).unwrap();
        for entry in ["checkout/src", "idle"] {
            fs::create_dir_all(s.join(entry)).unwrap();
        }
        fs::write(s.join("checkout/src/main.rs"), b"fn main() {}").unwrap();
        fs::write(s.join("idle/blob"), b"x").unwrap();
        let roots = open_scratch_roots(&[(s.clone(), mount_of(&s))]);
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let later = now + 2 * EVICT_AGES[0];
        let listed = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let entry = |name: &str| {
            listed
                .iter()
                .find(|entry| entry.shown == s.join(name))
                .unwrap()
        };
        assert!(
            open_authorized(entry("checkout"), &HashSet::new(), &HashSet::new(), later)
                .unwrap()
                .is_some()
        );

        let reader = File::open(s.join("checkout/src/main.rs")).unwrap();
        let proc = TempDir::new("evict-late-open-proc");
        let held = proc_holding(proc.path(), &[&s.join("checkout/src/main.rs")]).unwrap();
        assert!(
            open_authorized(entry("checkout"), &HashSet::new(), &held, later)
                .unwrap()
                .is_none(),
            "the file the tool opened after the pass listed the entry keeps it"
        );
        assert!(
            open_authorized(entry("idle"), &HashSet::new(), &held, later)
                .unwrap()
                .is_some(),
            "the entry beside it, which nothing opened, still goes"
        );
        drop(reader);
        let nothing = TempDir::new("evict-late-open-none");
        assert!(
            open_authorized(
                entry("checkout"),
                &HashSet::new(),
                &proc_holding(nothing.path(), &[]).unwrap(),
                later
            )
            .unwrap()
            .is_some(),
            "the entry is authorized once the reader is gone"
        );
        assert!(evict(entry("checkout"), &HashSet::new(), &HashSet::new(), later).unwrap());
        assert_eq!(
            fs::read_dir(s.join("checkout")).unwrap().count(),
            0,
            "the entry is emptied where it stands, and its emptied name stays"
        );
    }

    // TEST_SCENARIO: a pass authorizes an entry and the name is then given to another tree: the tool renames its old cache aside and moves work into the name the pass listed. What the pass deletes is the tree it authorized and not that name, so the work that arrived keeps every file, and the cache it authorized is emptied where it went.
    #[test]
    fn work_moved_into_a_cache_s_name_after_the_pass_locked_it_is_kept() {
        let scratch = TempDir::new("evict-swapped-after-lock");
        let s = fs::canonicalize(scratch.path()).unwrap();
        fs::create_dir_all(s.join("cache")).unwrap();
        fs::write(s.join("cache/old"), b"a cache file").unwrap();
        let later = long_after();
        let entry = cache_entry(&s.join("cache"));
        let authorized = open_authorized(&entry, &HashSet::new(), &HashSet::new(), later)
            .unwrap()
            .expect("a tagged cache is authorized");

        fs::rename(s.join("cache"), s.join("cache.saved")).unwrap();
        fs::create_dir_all(s.join("cache/draft")).unwrap();
        fs::write(s.join("cache/draft/only-copy.md"), b"the only copy").unwrap();
        remove_authorized(authorized).unwrap();

        assert_eq!(
            fs::read(s.join("cache/draft/only-copy.md")).unwrap(),
            b"the only copy",
            "a tree that arrived under an authorized name was never authorized, and keeps every file"
        );
        assert_eq!(
            fs::read_dir(s.join("cache.saved")).unwrap().count(),
            0,
            "the cache the pass authorized is emptied where it went, not by the name it was listed under"
        );
    }

    // TEST_SCENARIO: an entry listed by a pass can be another tree by the time the pass reaches it: the tool renames its cache aside and work takes its name while the pass walks the entries beside it. What the pass deletes is what the name denotes when it is re-opened and re-judged, so work that arrived there is kept only if the pass can tell it is work — and inside a cache folder it cannot: the folder's own specification says whatever an entry there holds is a cache. This pins that cost where it belongs: the replacement is lost, and the cache that moved aside survives under the name it took.
    #[test]
    fn a_cache_s_name_taken_by_other_work_while_the_pass_runs_is_deleted_with_it() {
        let home = TempDir::new("evict-swapped-before");
        let h = fs::canonicalize(home.path()).unwrap();
        fs::create_dir_all(h.join(".cache/cache")).unwrap();
        fs::write(h.join(".cache/cache/old"), b"a cache file").unwrap();
        let later = long_after();
        let roots = open_scratch_roots(&scratch_folders(&h));
        let listed = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        let entry = listed
            .iter()
            .find(|entry| entry.shown == h.join(".cache/cache"))
            .expect("the cache is listed");

        fs::rename(h.join(".cache/cache"), h.join(".cache/cache.saved")).unwrap();
        fs::create_dir_all(h.join(".cache/cache/draft")).unwrap();
        fs::write(h.join(".cache/cache/draft/only-copy.md"), b"the only copy").unwrap();
        assert!(
            evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap(),
            "what the name denotes when the pass reaches it is what the pass deletes"
        );

        assert!(
            !h.join(".cache/cache/draft/only-copy.md").exists(),
            "an entry of a cache folder is a cache by its folder's specification, whatever a tool put there under a running pass"
        );
        assert_eq!(
            fs::read(h.join(".cache/cache.saved/old")).unwrap(),
            b"a cache file",
            "the cache that moved aside is not deleted under its new name either, since the pass was not listed for that name"
        );
    }

    // TEST_SCENARIO: the race the last step of a delete used to have: it checked that a name still named the emptied entry and then removed the name — two calls, and a tool acting between them could give that name to a directory of its own, which the second call then removed. A directory's name is no longer resolved after the walk at all, so that window does not exist: the production delete empties the entry through the descriptor it validated and leaves the name standing. This drives the real production delete on an ordinary cache entry, with no race to win, and pins the very thing that removes the window — the emptied name is still there afterwards. Reinstating a by-name removal makes this fail.
    #[test]
    fn an_emptied_entry_leaves_its_name_standing() {
        let home = TempDir::new("evict-last-removal");
        let h = fs::canonicalize(home.path()).unwrap();
        fs::create_dir_all(h.join(".cache/cache/draft")).unwrap();
        fs::write(h.join(".cache/cache/draft/blob"), b"c").unwrap();
        fs::write(h.join(".cache/cache/old"), b"a cache file").unwrap();
        let later = long_after();
        let entry = cache_entry(&h.join(".cache/cache"));

        assert!(
            evict(&entry, &HashSet::new(), &HashSet::new(), later).unwrap(),
            "the entry holds files, so the pass freed them"
        );
        assert_eq!(
            fs::read_dir(h.join(".cache/cache")).unwrap().count(),
            0,
            "the tree the pass validated is emptied through its own descriptor"
        );
        assert!(
            h.join(".cache/cache").is_dir(),
            "the emptied name is left standing: a pass resolves no directory's name after the walk, which is what removes the window between the identity check and the removal"
        );

        // TEST_SCENARIO: and the name is then the tool's, whatever it puts there.
        fs::remove_dir(h.join(".cache/cache")).unwrap();
        fs::create_dir_all(h.join(".cache/cache")).unwrap();
        fs::write(h.join(".cache/cache/only-copy.md"), b"the only copy").unwrap();
        assert_eq!(
            fs::read(h.join(".cache/cache/only-copy.md")).unwrap(),
            b"the only copy"
        );

        // TEST_SCENARIO: an entry that is already empty is authorized and frees nothing, so a pass reports no delete rather than claim one.
        let empty = cache_entry(&h.join(".cache/cache"));
        fs::remove_file(h.join(".cache/cache/only-copy.md")).unwrap();
        assert!(!evict(&empty, &HashSet::new(), &HashSet::new(), later).unwrap());
    }

    // TEST_SCENARIO: the file a turn is working in is the one a pass cannot see in time: a reader that starts between the last look at a tree and the delete of it leaves no trace in anything a pass reads, and no snapshot, timestamp or lock closes that window. So the destructive path is not reached for the agent's work at all: an entry outside a cache folder is no candidate of any pass, whatever the reader does and however old the entry is, and a reader that starts inside the window can only cost a cache, which the folder's own specification says is rebuildable.
    #[test]
    fn work_outside_a_cache_folder_survives_a_reader_that_starts_during_validation() {
        let home = TempDir::new("evict-unmarked");
        let h = fs::canonicalize(home.path()).unwrap();
        fs::create_dir_all(h.join("work/checkout/src")).unwrap();
        fs::write(h.join("work/checkout/src/main.rs"), b"fn main() {}").unwrap();
        fs::write(h.join("work/notes.md"), b"the turn's notes").unwrap();
        fs::create_dir_all(h.join(".cache/tool")).unwrap();
        fs::write(h.join(".cache/tool/blob"), b"c").unwrap();
        let later = long_after();
        let roots = open_scratch_roots(&scratch_folders(&h));
        let listed = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        assert_eq!(
            listed
                .iter()
                .map(|entry| entry.shown.clone())
                .collect::<Vec<_>>(),
            [h.join(".cache/tool")],
            "the agent's own work is never listed, so no check has to notice a reader in it"
        );

        // UNIT_BOUNDARY_DESCRIPTION: a thread that opens and reads the working file over and over, the way a turn does between two looks of a pass, while the pass lists and then deletes everything it listed.
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let reads = std::sync::Arc::new(std::sync::atomic::AtomicUsize::new(0));
        let (running, counted) = (stop.clone(), reads.clone());
        let file = h.join("work/checkout/src/main.rs");
        let reader = std::thread::spawn(move || {
            while !running.load(std::sync::atomic::Ordering::Relaxed) {
                let mut head = Vec::new();
                io::Read::read_to_end(&mut File::open(&file).unwrap(), &mut head).unwrap();
                counted.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            }
        });
        let started = std::time::Instant::now();
        while reads.load(std::sync::atomic::Ordering::Relaxed) == 0 {
            assert!(
                started.elapsed() < std::time::Duration::from_secs(10),
                "the reader never opened the working file"
            );
            std::thread::yield_now();
        }
        let pass = scratch_entries(
            &roots,
            &HashSet::new(),
            &HashSet::new(),
            later,
            EVICT_AGES[3],
        );
        for entry in &pass {
            assert!(evict(entry, &HashSet::new(), &HashSet::new(), later).unwrap());
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        reader.join().unwrap();
        assert_eq!(
            fs::read(h.join("work/checkout/src/main.rs")).unwrap(),
            b"fn main() {}"
        );
        assert_eq!(
            fs::read(h.join("work/notes.md")).unwrap(),
            b"the turn's notes"
        );
        assert_eq!(
            fs::read_dir(h.join(".cache/tool")).unwrap().count(),
            0,
            "the cache the pass served is the only thing that went"
        );
    }

    // TEST_SCENARIO: the levels a pass is judged by come from one state, and the shortage it was started for is read again before every entry it deletes. A grant that vanishes while its guard still holds the disk reads as a guest with a healthy share; when the grant comes back, the disk share says 4 % of a 100 GiB claim because the guard holds the rest, and a pass that kept a decision taken before the grant returned would delete the agent's scratch down to the ten-minute floor of a disk shortage that does not exist.
    #[test]
    fn a_grant_that_returns_ends_a_pass_its_absence_started() {
        let gib = 1u64 << 30;
        // SAFETY: statvfs is plain old data, and all-zero bytes are a valid value of it.
        let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
        (stat.f_frsize, stat.f_blocks) = (gib as _, 100);
        (stat.f_bavail, stat.f_files, stat.f_favail) = (4, 100, 100);
        let started = GuestState {
            granted: false,
            room: 0,
            held: 0,
        };
        let started_share = free_share(&stat, 0, false);
        let pass = eviction_pass(
            started.granted,
            started.room,
            started_share,
            None,
            None,
            None,
            0,
        )
        .unwrap();
        assert_eq!(
            (pass.kind, pass.youngest),
            (EvictionKind::Disk, EVICT_AGES[3]),
            "a disk read without the guard's blocks reads as short"
        );

        let returned = GuestState {
            granted: true,
            room: 4 * gib + gib / 2,
            held: 86 * gib,
        };
        let returned_share = free_share(&stat, 86 * gib, true);
        assert_eq!(returned_share, Some(4));
        assert!(
            !pass_stands(&pass, returned, returned_share, None, idle()),
            "the grant that came back ends the disk pass its absence started"
        );
        assert!(
            pass_stands(&pass, started, started_share, None, idle()),
            "while the shortage it was started for stands, the pass goes on"
        );
        let spent = EvictionPass {
            kind: EvictionKind::Grant,
            youngest: crate::pool_guard::CLAIM_EVICT_AGE,
            bytes: None,
        };
        assert!(
            !pass_stands(&spent, returned, returned_share, None, idle()),
            "a spent grant that has its room again ends its pass too"
        );
    }

    // TEST_SCENARIO: the guest's state is one value, published in one store and read in one: a grant that returns is never seen beside the room or the blocks of another look, which is how a healthy 4 GiB grant of a 100 GiB claim came to read as a disk with 4 % free and be swept ten-minutes deep.
    #[test]
    fn a_state_is_published_whole_or_not_at_all() {
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        let gone = GuestState {
            granted: false,
            room: 0,
            held: 0,
        };
        let back = GuestState {
            granted: true,
            room: 4 << 30,
            held: 86 << 30,
        };
        publish(gone.granted, gone.room, gone.held);
        let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let running = stop.clone();
        let writer = std::thread::spawn(move || {
            while !running.load(std::sync::atomic::Ordering::Relaxed) {
                publish(back.granted, back.room, back.held);
                publish(gone.granted, gone.room, gone.held);
            }
        });
        for _ in 0..20_000 {
            let seen = guest_state();
            assert!(
                seen == gone || seen == back,
                "a reader saw a state no look published: {seen:?}"
            );
        }
        stop.store(true, std::sync::atomic::Ordering::Relaxed);
        writer.join().unwrap();
        publish(gone.granted, gone.room, gone.held);
    }

    // TEST_SCENARIO: a claim pass serves the request it was started for: the request is read again before every entry, and one the runner has cleared, replaced with another, or given another byte target ends the pass where it stands, so a guest does not go on emptying caches for a shortage that has ended.
    #[test]
    fn a_claim_pass_ends_when_the_runner_clears_or_replaces_its_request() {
        let _state = PUBLISHED.lock().unwrap_or_else(|e| e.into_inner());
        // TEST_SCENARIO: a healthy grant is published first, so the disk this test happens to run on cannot select a pass of its own.
        publish(true, 8 << 30, 0);
        let home = TempDir::new("evict-claim-home");
        let h = fs::canonicalize(home.path()).unwrap();
        let requests = TempDir::new("evict-claim-requests");
        let at = requests.path().join("short");
        fs::write(&at, "r1 1048576").unwrap();
        let request = claim_request(&at).unwrap();
        let pass = eviction_pass(false, 0, Some(50), Some(&request), None, None, 0).unwrap();
        assert_eq!(pass.kind, EvictionKind::Claim);
        let started = PassRun {
            started: Some(request.id.as_str()),
            ..idle()
        };
        assert!(
            entry_stands(&pass, &h, &at, started),
            "the request the pass was started for still stands"
        );

        fs::write(&at, "r2 1048576").unwrap();
        assert!(
            !entry_stands(&pass, &h, &at, started),
            "another request is another pass"
        );
        let retargeted = ClaimRequest {
            id: request.id.clone(),
            bytes: Some(2 << 20),
        };
        assert!(
            !pass_stands(
                &pass,
                GuestState {
                    granted: true,
                    room: 8 << 30,
                    held: 0
                },
                Some(50),
                Some(&retargeted),
                idle()
            ),
            "the same request asking for other bytes ends it too"
        );
        fs::remove_file(&at).unwrap();
        assert!(
            !entry_stands(&pass, &h, &at, started),
            "a cleared request ends the pass it started"
        );
        assert!(
            pass_stands(
                &pass,
                GuestState {
                    granted: false,
                    room: 0,
                    held: 0
                },
                Some(50),
                Some(&request),
                idle()
            ),
            "the request read once for the whole pass would have carried it on"
        );
        publish(false, 0, 0);
    }

    // TEST_SCENARIO: a disk pass that starts below EVICT_BELOW_PERCENT goes on to the reserve EVICT_UNTIL_PERCENT, not back to the level a fresh pass starts at: freeing the disk to 15 % is short of the goal, so the pass stands there and ends at 20 % or when a grant takes the guest.
    #[test]
    fn a_disk_pass_goes_on_to_its_goal_and_not_back_to_its_trigger() {
        let state = GuestState {
            granted: false,
            room: 0,
            held: 0,
        };
        let pass = eviction_pass(false, 0, Some(4), None, None, None, 0).unwrap();
        assert_eq!(pass.kind, EvictionKind::Disk);
        assert!(
            pass_stands(&pass, state, Some(15), None, idle()),
            "freeing the disk to 15 % is short of the pass's goal"
        );
        assert!(
            !pass_stands(&pass, state, Some(20), None, idle()),
            "at its goal the pass ends"
        );
        let granted = GuestState {
            granted: true,
            room: 4 << 30,
            held: 86 << 30,
        };
        assert!(
            !pass_stands(&pass, granted, Some(15), None, idle()),
            "a grant that takes the guest ends a disk pass"
        );
    }

    // TEST_SCENARIO: a cache an agent's work has bound somewhere else is the same files under another name, and a tool reading it there holds the entry's own file: a scan that matched names would not see it, and the pass would delete the cache under the reader. Binding needs a mount namespace, so the test runs in one of its own (in_mount_namespace).
    #[test]
    fn an_entry_a_process_holds_through_another_mount_is_kept_whole() {
        if in_mount_namespace(
            "boot::tests::an_entry_a_process_holds_through_another_mount_is_kept_whole",
        ) {
            return;
        }
        let home = TempDir::new("evict-alias");
        let h = fs::canonicalize(home.path()).unwrap();
        for dir in [".cache/tool", ".cache/plain", "mnt"] {
            fs::create_dir_all(h.join(dir)).unwrap();
        }
        fs::write(h.join(".cache/tool/input"), b"x").unwrap();
        fs::write(h.join(".cache/plain/old"), b"x").unwrap();
        mount(&h.join(".cache/tool"), &h.join("mnt"), libc::MS_BIND).unwrap();
        let roots = open_scratch_roots(&[(h.join(".cache"), mount_of(&h))]);
        let later = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs()
            + 2 * EVICT_AGES[0];

        let reader = File::open(h.join("mnt/input")).unwrap();
        let proc = TempDir::new("evict-alias-proc");
        let open = proc_holding(proc.path(), &[&h.join("mnt/input")]).unwrap();
        let shown: Vec<_> = scratch_entries(&roots, &HashSet::new(), &open, later, EVICT_AGES[3])
            .into_iter()
            .map(|entry| entry.shown)
            .collect();
        assert_eq!(
            shown,
            [h.join(".cache/plain")],
            "the cache the tool reads through another mount is the one it holds, whatever its name there"
        );
        drop(reader);
        // SAFETY: the path is NUL-terminated and outlives the call.
        assert_eq!(
            unsafe { libc::umount2(cstring(h.join("mnt").as_os_str()).unwrap().as_ptr(), 0) },
            0
        );
    }

    // TEST_SCENARIO: a process whose descriptors cannot be read is not evidence that nothing is held: a policy or a permission can hide a live process's files, and a pass that read nothing there would delete what it holds. What a process that exited left is nothing, and is passed over; a table that cannot be listed, and a descriptor whose identity cannot be read, end the scan, so no scratch is evicted on it. The table is the test's own, since the guest's root is refused nothing.
    #[test]
    fn a_scan_that_cannot_read_a_descriptor_fails_closed() {
        let dir = TempDir::new("proc-scan");
        let proc = dir.path();
        let task = |pid: &str, tid: &str| {
            let dir = proc.join(pid).join("task").join(tid);
            fs::create_dir_all(dir.join("fd")).unwrap();
            dir
        };
        let hold = |dir: &Path, name: &str, target: &Path| {
            std::os::unix::fs::symlink(target, dir.join("fd").join(name)).unwrap();
        };
        let held_file = proc.join("held");
        fs::write(&held_file, b"x").unwrap();
        fs::create_dir_all(proc.join("self")).unwrap();
        let one = task("1", "1");
        hold(&one, "3", &held_file);
        assert_eq!(
            in_use(proc),
            Some(HashSet::from([identity(&held_file)])),
            "a descriptor a process holds is read"
        );

        fs::create_dir_all(proc.join("2")).unwrap();
        assert!(
            in_use(proc).is_some(),
            "a process that exited while the table was read holds nothing"
        );

        let three = task("3", "3");
        std::os::unix::fs::symlink("loop", three.join("fd").join("loop")).unwrap();
        assert_eq!(
            in_use(proc),
            None,
            "a descriptor whose identity cannot be read ends the scan"
        );
        fs::remove_dir_all(proc.join("3")).unwrap();

        let four = task("4", "4");
        fs::remove_dir_all(four.join("fd")).unwrap();
        fs::write(four.join("fd"), b"not a table").unwrap();
        assert_eq!(
            in_use(proc),
            None,
            "a table that cannot be listed ends the scan"
        );
    }

    // TEST_SCENARIO: a read is no clock for eviction: this guest mounts its disk noatime under a root whose overlayfs keeps its own access-time gate, so a file read a minute ago keeps the time its last write left and a pass that judged a cache by its access time would either delete what a tool is reading or keep everything it once offered. A tagged cache read through and closed is offered by the age its write left, and one whose descriptor is still open is not offered at all, which is the only read retention there is.
    #[test]
    fn a_read_is_no_clock_and_a_closed_reader_leaves_only_the_mark() {
        let scratch = TempDir::new("evict-read");
        let s = fs::canonicalize(scratch.path()).unwrap();
        for entry in ["read", "held", "idle"] {
            fs::create_dir_all(s.join(entry)).unwrap();
        }
        for file in ["read/input", "held/input", "idle/blob"] {
            fs::write(s.join(file), b"x").unwrap();
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_secs();
        let later = now + 2 * EVICT_AGES[0];
        let old = later - EVICT_AGES[1];
        let times = |path: &Path, modified: u64| {
            let times = [
                libc::timespec {
                    tv_sec: modified as libc::time_t,
                    tv_nsec: 0,
                },
                libc::timespec {
                    tv_sec: modified as libc::time_t,
                    tv_nsec: 0,
                },
            ];
            let path = cstring(path.as_os_str()).unwrap();
            // SAFETY: the path is NUL-terminated and outlives the call, and times holds the two values the call reads.
            assert_eq!(
                unsafe { libc::utimensat(libc::AT_FDCWD, path.as_ptr(), times.as_ptr(), 0) },
                0
            );
        };
        for file in ["read/input", "held/input"] {
            times(&s.join(file), old);
        }
        let mut head = Vec::new();
        io::Read::read_to_end(&mut File::open(s.join("read/input")).unwrap(), &mut head).unwrap();
        let reader = File::open(s.join("held/input")).unwrap();
        let proc = TempDir::new("evict-read-proc");
        let held = proc_holding(proc.path(), &[&s.join("held/input")]).unwrap();

        let roots = open_scratch_roots(&[(s.clone(), mount_of(&s))]);
        let mut shown: Vec<_> = scratch_entries(
            &roots,
            &HashSet::new(),
            &held,
            later,
            crate::pool_guard::CLAIM_EVICT_AGE,
        )
        .into_iter()
        .map(|entry| entry.shown)
        .collect();
        shown.sort();
        assert_eq!(
            shown,
            [s.join("idle"), s.join("read")],
            "a read through and closed moves no time the pass counts, and a reader still holding keeps its cache"
        );
        drop(reader);
    }

    // TEST_SCENARIO: the kernel's lock table names each locked file by device and inode, the device's numbers in hex, also on the lines of a process waiting for a lock.
    #[test]
    fn the_lock_table_is_read_for_device_and_inode() {
        let table = "1: FLOCK  ADVISORY  WRITE 812 fd:01:1234 0 EOF\n1: -> FLOCK  ADVISORY  WRITE 813 fd:01:1234 0 EOF\n2: OFDLCK ADVISORY  READ  -1 00:1a:77 0 0\n";
        let mut locked: Vec<_> = locked_files(table).into_iter().collect();
        locked.sort();
        assert_eq!(locked, [(0, 0x1a, 77), (0xfd, 1, 1234)]);
    }

    // TEST_SCENARIO: an evicted entry goes whole, where it stands, and a link goes without its target. An entry a process holds a BSD lock on stays, the way systemd-tmpfiles leaves it, and goes once the lock is released. Nothing of the entry is renamed or left behind: a name a pass made up would be one an agent's own file could wear.
    #[test]
    fn an_entry_is_evicted_whole_where_it_stands_unless_it_is_locked() {
        let scratch = TempDir::new("evict-one");
        let target = TempDir::new("evict-one-target");
        fs::write(target.path().join("kept"), b"x").unwrap();
        let s = scratch.path();
        fs::create_dir_all(s.join("mise/installs/acp")).unwrap();
        fs::write(s.join("mise/installs/acp/package.json"), b"{}").unwrap();
        std::os::unix::fs::symlink(target.path(), s.join("link")).unwrap();
        fs::create_dir(s.join("held")).unwrap();

        let later = long_after();
        assert!(evict(
            &cache_entry(&s.join("mise")),
            &HashSet::new(),
            &HashSet::new(),
            later
        )
        .unwrap());
        assert!(evict(
            &cache_entry(&s.join("link")),
            &HashSet::new(),
            &HashSet::new(),
            later
        )
        .unwrap());
        let lock = File::open(s.join("held")).unwrap();
        // SAFETY: the descriptor is open for the call and flock takes no pointer.
        assert_eq!(unsafe { libc::flock(lock.as_raw_fd(), libc::LOCK_EX) }, 0);
        assert!(
            !evict(
                &cache_entry(&s.join("held")),
                &HashSet::new(),
                &HashSet::new(),
                later
            )
            .unwrap(),
            "a locked entry is kept"
        );
        assert!(s.join("held").is_dir());
        drop(lock);
        // TEST_SCENARIO: an entry that was already emptied by an earlier pass is authorized and holds nothing to remove, so a pass answers that it freed nothing rather than claim a delete it did not make.
        assert!(!evict(
            &cache_entry(&s.join("held")),
            &HashSet::new(),
            &HashSet::new(),
            later
        )
        .unwrap());

        let mut left: Vec<_> = fs::read_dir(s)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        left.sort();
        assert_eq!(
            left,
            ["held", "mise"],
            "the file and the link are gone, renamed aside or not, and the emptied directories keep their names"
        );
        for emptied in ["held", "mise"] {
            assert_eq!(fs::read_dir(s.join(emptied)).unwrap().count(), 0);
        }
        assert!(target.path().join("kept").is_file());
    }

    // TEST_SCENARIO: the platform root's layers are on the disk, in the platform's own namespace, so the image's home cannot collide with them. Its lower layer is the image tree the VMM shares, and nothing else. The kept upper layer sits beside the record of the image that wrote it.
    #[test]
    fn the_platforms_root_stacks_a_disk_upper_over_the_image() {
        let layers = FreshRoot::on(Path::new(guest::DISK_PATH));
        assert_eq!(
            layers.merged,
            Path::new("/mnt/platform/system/rootfs/merged")
        );
        assert_eq!(layers.image, layers.upper.with_file_name("image"));
        assert_eq!(
            layers.options(&[Path::new("/run/platform-boot/image")]).unwrap().to_str().unwrap(),
            "lowerdir=/run/platform-boot/image,upperdir=/mnt/platform/system/rootfs/kept/upper,workdir=/mnt/platform/system/rootfs/work,index=off,redirect_dir=off,metacopy=off,xino=off,uuid=off"
        );
    }

    // TEST_SCENARIO: overlayfs splits its options on commas and its lower layers on colons, so a disk path holding either would name other layers than the ones meant. That is refused, not mounted.
    #[test]
    fn a_layer_path_overlayfs_would_misread_is_refused() {
        let image = Path::new("/run/platform-boot/image");
        assert!(FreshRoot::on(Path::new("/mnt/a,b"))
            .options(&[image])
            .is_err());
        assert!(FreshRoot::on(Path::new("/mnt/a:b"))
            .options(&[image])
            .is_err());
        assert!(FreshRoot::on(Path::new(guest::DISK_PATH))
            .options(&[Path::new("/i:x"), image])
            .is_err());
    }

    // TEST_SCENARIO: the boot's accounts layer sits over the image, so its /etc/passwd is the one the root shows, and the kept upper over both.
    #[test]
    fn the_accounts_layer_sits_between_the_image_and_the_upper() {
        let layers = FreshRoot::on(Path::new(guest::DISK_PATH));
        let options = layers
            .options(&[
                Path::new("/run/platform-boot/accounts"),
                Path::new("/run/platform-boot/image"),
            ])
            .unwrap();
        assert!(options.to_str().unwrap().starts_with(
            "lowerdir=/run/platform-boot/accounts:/run/platform-boot/image,upperdir="
        ));
    }

    // TEST_SCENARIO: SSH logins come as `agent`, which on a machine is uid 0 with the agent's home and root's shell, appended to the image's own entries; an image that names `agent` itself keeps that entry's shell, with uid and gid 0 and the agent's home.
    #[test]
    fn the_boot_maps_agent_to_root_after_the_images_entries() {
        let image = "root:x:0:0:root:/home/agent:/bin/bash\ndaemon:x:1:1::/:/usr/sbin/nologin";
        assert_eq!(
            accounts_passwd(image).unwrap(),
            format!("{image}\nagent:x:0:0:Agent User:/home/agent:/bin/bash\n")
        );
        assert_eq!(
            accounts_passwd("root:x:0:0:root:/root:\n").unwrap(),
            "root:x:0:0:root:/root:\nagent:x:0:0:Agent User:/home/agent:/bin/sh\n"
        );
        assert_eq!(
            accounts_passwd("root:x:0:0::/root:/bin/sh\nagent:x:65532:65532::/home/nonroot:/bin/bash\nb:x:1:1::/:/bin/sh").unwrap(),
            "root:x:0:0::/root:/bin/sh\nagent:x:0:0::/home/agent:/bin/bash\nb:x:1:1::/:/bin/sh"
        );
    }

    // TEST_SCENARIO: the layer's /etc and passwd show the image's owners and modes, since the topmost layer that holds a directory sets what the root shows; an image without /etc/passwd gets no layer.
    #[test]
    fn the_accounts_layer_keeps_the_images_modes() {
        let image = TempDir::new("accounts-image");
        let layer = image.path().join("layer");
        let etc = image.path().join("etc");
        fs::create_dir(&etc).unwrap();
        assert!(!accounts_layer(image.path(), &layer).unwrap());
        assert!(!layer.exists());
        fs::write(etc.join("passwd"), "root:x:0:0:root:/root:/bin/bash\n").unwrap();
        fs::set_permissions(&etc, fs::Permissions::from_mode(0o751)).unwrap();
        fs::set_permissions(etc.join("passwd"), fs::Permissions::from_mode(0o640)).unwrap();
        assert!(accounts_layer(image.path(), &layer).unwrap());
        let mode = |p: &Path| fs::metadata(p).unwrap().mode() & 0o7777;
        assert_eq!(mode(&layer.join("etc")), 0o751);
        assert_eq!(mode(&layer.join("etc/passwd")), 0o640);
        assert!(fs::read_to_string(layer.join("etc/passwd"))
            .unwrap()
            .ends_with("agent:x:0:0:Agent User:/home/agent:/bin/bash\n"));
    }

    // TEST_SCENARIO: an image whose config sets no PATH still names bare commands, because a container runtime searches its own default for them. An empty or missing PATH is searched the same way here.
    #[test]
    fn an_image_that_sets_no_path_is_searched_like_a_container() {
        for search in [None, Some(OsString::new())] {
            let found = look_path(OsStr::new("sh"), search).expect("sh is on the default path");
            assert!(
                DEFAULT_PATH
                    .split(':')
                    .any(|dir| found.parent() == Some(Path::new(dir))),
                "{} is not on the default path",
                found.display()
            );
        }
    }

    // TEST_SCENARIO: smolvm formats a storage disk it cannot mount, which leaves no store, exactly as on a disk that was never seeded. Once the runner has recorded that this disk held a home, a missing store is refused instead of seeded, so the loss fails the boot rather than bringing the agent up on an empty home that looks healthy. A disk the runner has never seen a home on is still seeded, and a store that exists is mounted either way.
    #[test]
    fn a_home_lost_from_a_seeded_disk_is_refused_rather_than_seeded_again() {
        let disk = TempDir::new("disk");
        let store = guest::agent_store(disk.path());

        assert!(must_seed(&store, false).unwrap(), "a first boot seeds");
        let lost = must_seed(&store, true).unwrap_err().to_string();
        assert!(
            lost.contains("missing from a disk that held it before"),
            "the refusal does not say what happened: {lost}"
        );

        fs::create_dir_all(&store).unwrap();
        assert!(!must_seed(&store, true).unwrap());
        assert!(!must_seed(&store, false).unwrap());
    }

    // TEST_SCENARIO: every disk leaves its first boot marked with its layout, and a disk from before the mark existed is marked on its next boot. A disk already marked with its layout boots without being written; one whose mark names an older layout is refused, since its names are not what the mark says.
    #[test]
    fn a_disk_is_marked_with_its_layout_once() {
        let disk = TempDir::new("disk");
        let mark = guest::system_store(disk.path(), guest::LAYOUT_FILE);

        assert_eq!(
            mark_layout(disk.path(), guest::LAYOUT_VERSION).unwrap(),
            Some(guest::LAYOUT_VERSION)
        );
        assert_eq!(
            fs::read_to_string(&mark).unwrap(),
            format!("{}\n", guest::LAYOUT_VERSION)
        );
        assert_eq!(
            mark_layout(disk.path(), guest::LAYOUT_VERSION).unwrap(),
            None
        );
        fs::write(&mark, "1\n").unwrap();
        let marked = mark_layout(disk.path(), guest::LAYOUT_VERSION)
            .unwrap_err()
            .to_string();
        assert!(
            marked.contains("marked as layout 1, but holds layout 2"),
            "{marked}"
        );
    }

    // TEST_SCENARIO: on a disk with no journal an unclean stop can leave the mark with its name and none of its data, as an empty file or one of zeros. The home under it is intact, so the boot takes it for no mark and marks the disk again, instead of refusing every boot until the agent is deleted.
    #[test]
    fn a_mark_a_crash_emptied_is_taken_for_no_mark() {
        let disk = TempDir::new("disk");
        let mark = guest::system_store(disk.path(), guest::LAYOUT_FILE);
        fs::create_dir_all(mark.parent().unwrap()).unwrap();

        for emptied in ["", "\0\0"] {
            fs::write(&mark, emptied).unwrap();
            assert_eq!(
                mark_layout(disk.path(), guest::LAYOUT_VERSION).unwrap(),
                Some(guest::LAYOUT_VERSION),
                "{emptied:?}"
            );
            assert_eq!(
                fs::read_to_string(&mark).unwrap(),
                format!("{}\n", guest::LAYOUT_VERSION)
            );
        }
    }

    // TEST_SCENARIO: a runner rolled back past a layout change boots disks that a newer platform-init already moved on, and this one would seed or mount them by names they no longer use. A newer layout fails the boot and says why; so does a mark this platform-init cannot read, rather than being taken for any layout and overwritten.
    #[test]
    fn a_layout_this_platform_init_does_not_know_fails_the_boot() {
        let disk = TempDir::new("disk");
        let mark = guest::system_store(disk.path(), guest::LAYOUT_FILE);
        fs::create_dir_all(mark.parent().unwrap()).unwrap();

        fs::write(&mark, format!("{}\n", guest::LAYOUT_VERSION + 1)).unwrap();
        let newer = mark_layout(disk.path(), guest::LAYOUT_VERSION)
            .unwrap_err()
            .to_string();
        assert!(newer.contains("a newer platform-init wrote"), "{newer}");

        for unreadable in ["0", "one", "-1"] {
            fs::write(&mark, unreadable).unwrap();
            assert!(
                mark_layout(disk.path(), guest::LAYOUT_VERSION).is_err(),
                "{unreadable:?} was taken for a layout"
            );
            assert_eq!(fs::read_to_string(&mark).unwrap(), unreadable);
        }
    }

    // TEST_SCENARIO: the boot log of the running boot is bounded. A write that would take it past the cap moves it aside first, so the boot keeps at most two files of the cap each, the newest output is always in the log itself, and the output just before it is in the rotated file.
    #[test]
    fn the_running_boot_log_rotates_at_its_cap() {
        let dir = TempDir::new("capped");
        let path = dir.path().join(BOOT_LOG_NAME);
        let rotated = with_suffix(&path, ROTATED_SUFFIX);
        let mut log = CappedLog::open(&path, 10).unwrap();

        log.write(b"first\n");
        log.write(b"second\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), "second\n");
        assert_eq!(fs::read_to_string(&rotated).unwrap(), "first\n");

        log.write(b"third\n");
        assert_eq!(fs::read_to_string(&path).unwrap(), "third\n");
        assert_eq!(fs::read_to_string(&rotated).unwrap(), "second\n");

        log.write(b"a line longer than the cap\n");
        assert_eq!(
            fs::read_to_string(&path).unwrap(),
            "a line longer than the cap\n",
            "a single write over the cap is kept whole rather than dropped"
        );

        CappedLog::open(&dir.path().join("drained"), 1 << 20)
            .unwrap()
            .drain(&b"from the pipe"[..]);
        assert_eq!(
            fs::read_to_string(dir.path().join("drained")).unwrap(),
            "from the pipe"
        );
    }

    // TEST_SCENARIO: the kernel log is how FATAL and the hand-off reach the machine's console, which is all the runner reads of a guest. smolvm's quiet kernel prints only records below error level, and the kernel takes a record of about a kilobyte, so the line is sent at critical level and cut to fit, on a character boundary.
    #[test]
    fn console_lines_are_critical_and_fit_one_kernel_record() {
        assert_eq!(console_line("FATAL: x"), "<2>platform-init: FATAL: x\n");
        let long = console_line(&"é".repeat(2000));
        assert!(long.len() <= CONSOLE_LINE_MAX + 1);
        assert!(long.starts_with("<2>platform-init: é"));
        assert!(long.ends_with('\n'));
    }

    // TEST_SCENARIO: an entrypoint that keeps exiting is started again after a delay that doubles up to a minute, so a broken image does not spin the guest. One that ran for a minute had a working start, and waits the least again.
    #[test]
    fn restarts_back_off_while_the_entrypoint_keeps_failing() {
        let quick = std::time::Duration::from_secs(2);
        let mut delay = restart_delay(None, quick);
        assert_eq!(delay, FIRST_RESTART_DELAY);
        let mut seen = vec![delay.as_secs()];
        for _ in 0..8 {
            delay = restart_delay(Some(delay), quick);
            seen.push(delay.as_secs());
        }
        assert_eq!(seen, [1, 2, 4, 8, 16, 32, 60, 60, 60]);
        assert_eq!(
            restart_delay(Some(MAX_RESTART_DELAY), STABLE_RUN),
            FIRST_RESTART_DELAY
        );
    }

    // TEST_SCENARIO: the entrypoint is started with argv exactly as the image names it, argv[0] included although the binary was found on PATH, and with the trust cache and the launch record's env in its environment, and nothing of platform-init's own (cargo's CARGO here, the VMM's settings in a guest). platform-init blocks the signals it forwards, and Rust ignores SIGPIPE; the entrypoint must inherit neither, or a shell pipeline in the image is never ended by a closed pipe and the entrypoint never sees SIGTERM. The signals glibc reserves below SIGRTMIN are left out: under Docker's default seccomp profile the spawned process starts with them ignored, and the C library keeps them for its own use, so no program in the image can catch or send them.
    #[test]
    fn the_entrypoint_starts_with_the_images_argv_and_a_clean_signal_state() {
        let binary = look_path(OsStr::new("sh"), None).unwrap();
        let command = [
            OsString::from("image-sh"),
            OsString::from("-c"),
            OsString::from(
                r#"echo "$0 $PLATFORM_TRUST_CACHE $FROM_LAUNCH ${CARGO:-clean}"; grep -E '^Sig(Blk|Ign):' /proc/self/status"#,
            ),
        ];
        let thread = std::thread::spawn(move || {
            // SAFETY: the set is initialised by sigemptyset before sigaddset and pthread_sigmask read it, and the mask changed is this test thread's own.
            unsafe {
                let mut set: libc::sigset_t = std::mem::zeroed();
                libc::sigemptyset(&mut set);
                libc::sigaddset(&mut set, libc::SIGTERM);
                libc::pthread_sigmask(libc::SIG_BLOCK, &set, std::ptr::null_mut());
            }
            entrypoint(
                &binary,
                &command,
                &[("FROM_LAUNCH".into(), "yes".into())],
                Some(Path::new("/var/cache/platform/trust")),
            )
            .output()
            .unwrap()
        });
        let output = String::from_utf8(thread.join().unwrap().stdout).unwrap();
        let mut lines = output.lines();
        assert_eq!(
            lines.next(),
            Some("image-sh /var/cache/platform/trust yes clean")
        );
        let glibc_reserved: u64 = (32..libc::SIGRTMIN()).map(|s| 1 << (s - 1)).sum();
        for line in lines {
            let mask = u64::from_str_radix(line.split_whitespace().nth(1).unwrap(), 16).unwrap();
            assert_eq!(mask & !glibc_reserved, 0, "the entrypoint inherited {line}");
        }
    }

    #[test]
    fn exit_statuses_read_like_a_shells() {
        assert_eq!(exit_description(3 << 8), "exited with status 3");
        assert_eq!(exit_description(libc::SIGKILL), "was killed by signal 9");
        assert_eq!(exit_description(NOT_STARTED), "exited with status 127");
    }

    // TEST_SCENARIO: a signal the workload is stopped with ends the supervision, so an entrypoint that exits on it is not started again; every forwarded signal reaches the entrypoint, and SIGCHLD, which only wakes the reaper, does not.
    #[test]
    fn stopping_signals_end_the_supervision() {
        let mut stopping = false;
        assert!(on_signal(libc::SIGHUP, &mut stopping));
        assert!(!stopping, "a reload is not a stop");
        assert!(!on_signal(libc::SIGCHLD, &mut stopping));
        assert!(on_signal(libc::SIGTERM, &mut stopping));
        assert!(stopping);
    }

    // TEST_SCENARIO: only free blocks below the reporting order count as scattered, summed in pages over every zone. Counting the larger blocks would compact a guest whose free memory the host already took back, and dropping a zone would miss memory freed there.
    #[test]
    fn scattered_free_counts_blocks_below_the_reporting_order_in_every_zone() {
        let buddy = "Node 0, zone    DMA32      1      2      0      0      0      0      0      0      0      7    446 \n\
                     Node 0, zone   Normal      3      0      0      0      0      0      0      0      1      5      2 \n";
        assert_eq!(free_below_order(buddy, 9), 1 + 2 * 2 + 3 + 256);
        assert_eq!(free_below_order(buddy, 1), 4);
        assert_eq!(free_below_order("", 9), 0);
    }
    // TEST_SCENARIO: the cold memory is read from the root cgroup's memory.stat, where `inactive_file` and `inactive_anon` sit beside `file`, `active_file` and `inactive_anon`, all byte counts. Picking a neighbour would reclaim the wrong amount every minute — anonymous memory the guest cannot drop, or the active cache the agent is using.
    #[test]
    fn the_cold_memory_is_the_inactive_counts() {
        let stat = "anon 4096\nfile 1289818112\ninactive_anon 0\nactive_anon 4096\ninactive_file 1283219456\nactive_file 2838528\n";
        assert_eq!(stat_value(stat, "inactive_file"), Some(1283219456));
        assert_eq!(stat_value("file 1\nactive_file 1\n", "inactive_file"), None);
        assert_eq!(stat_value(stat, "inactive_anon"), Some(0));
    }

    // TEST_SCENARIO: an idle agent's cold memory must still go back to the host within minutes. With nothing coming back, each pass asks for twice what the last asked, from the floor up to the cold memory there is, and asks for nothing while less than the floor is cold.
    #[test]
    fn an_idle_agent_is_asked_for_twice_as_much_each_pass_up_to_its_cold_memory() {
        const MIB: u64 = 1 << 20;
        let mut asked = 0;
        let asks: Vec<u64> = (0..7)
            .map(|_| {
                asked = reclaim_step(3000 * MIB, 0, asked);
                asked / MIB
            })
            .collect();
        assert_eq!(asks, [64, 128, 256, 512, 1024, 2048, 3000]);
        assert_eq!(reclaim_step(100 * MIB, 0, 512 * MIB), 100 * MIB);
        assert_eq!(reclaim_step(RECLAIM_FLOOR - 1, 0, 512 * MIB), 0);
        assert_eq!(reclaim_step(u64::MAX, 0, u64::MAX), u64::MAX);
    }

    // TEST_SCENARIO: a busy agent's inactive lists hold memory it still uses, and what a pass took of it comes back as refaults before the next pass. Up to an eighth of the last request may come back; one byte more and the pass asks for nothing, and the pass after it starts again at the floor, held to an eighth of the floor, so a request that keeps coming back never grows.
    #[test]
    fn more_than_an_eighth_back_skips_the_pass_and_restarts_at_the_floor() {
        const MIB: u64 = 1 << 20;
        let lots = 3000 * MIB;
        assert_eq!(reclaim_step(lots, 32 * MIB, 256 * MIB), 512 * MIB);
        assert_eq!(reclaim_step(lots, 32 * MIB + 1, 256 * MIB), 0);
        assert_eq!(reclaim_step(lots, 8 * MIB, 0), RECLAIM_FLOOR);
        assert_eq!(reclaim_step(lots, 8 * MIB + 1, 0), 0);
        let mut asked = 0;
        let asks: Vec<u64> = [0, 0, 200, 2, 0, 200]
            .iter()
            .map(|&back| {
                asked = reclaim_step(lots, back * MIB, asked);
                asked / MIB
            })
            .collect();
        assert_eq!(asks, [64, 128, 0, 64, 128, 0]);
    }

    // TEST_SCENARIO: the kernel refuses swapon on a zram device whose first page is not a version 1 swap header with the right last page, and the guest then runs without swap. So the header carries the magic in the page's last ten bytes and names the last page of the device.
    #[test]
    fn the_zram_swap_header_is_the_one_mkswap_writes() {
        let header = swap_header(4096, 8 << 20);
        assert_eq!(header.len(), 4096);
        assert_eq!(&header[4086..], b"SWAPSPACE2");
        assert_eq!(header[1024..1028], 1u32.to_ne_bytes());
        assert_eq!(header[1028..1032], 2047u32.to_ne_bytes());
        assert!(header[..1024].iter().all(|&b| b == 0));
    }

    // TEST_SCENARIO: /tmp is on the platform's overlay root, where overlayfs shows a directory on a device of its own and each file on its upper layer's. Eviction must still offer a file, a symlink and a directory holding a file there, or a full disk frees nothing of /tmp. Needs root, for the overlay mount: `sudo -E cargo test -p platform-init -- --ignored overlay`.
    #[test]
    #[ignore = "needs root"]
    fn eviction_offers_files_on_an_overlay_root() {
        let dir = TempDir::new("evict-overlay");
        let d = dir.path();
        for name in ["lower", "upper", "work", "merged"] {
            fs::create_dir_all(d.join(name)).unwrap();
        }
        let options = format!(
            "lowerdir={},upperdir={},workdir={}",
            d.join("lower").display(),
            d.join("upper").display(),
            d.join("work").display()
        );
        let merged = d.join("merged");
        let out = std::process::Command::new("mount")
            .args(["-t", "overlay", "overlay", "-o", &options])
            .arg(&merged)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "{}",
            String::from_utf8_lossy(&out.stderr)
        );
        let checks = || {
            fs::write(merged.join("file"), b"x").unwrap();
            std::os::unix::fs::symlink("file", merged.join("link")).unwrap();
            fs::create_dir(merged.join("cache")).unwrap();
            fs::write(merged.join("cache/blob"), b"y").unwrap();
            let roots = open_scratch_roots(&[(merged.clone(), mount_of(&merged))]);
            assert_eq!(
                roots[0].dev, None,
                "an overlay root is bounded by its mount alone"
            );
            let later = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_secs()
                + 2 * EVICT_AGES[0];
            let mut names: Vec<_> = scratch_entries(
                &roots,
                &HashSet::new(),
                &HashSet::new(),
                later,
                EVICT_AGES[3],
            )
            .into_iter()
            .map(|entry| entry.name.to_string_lossy().into_owned())
            .collect();
            names.sort();
            assert_eq!(names, ["cache", "file", "link"]);
        };
        let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(checks));
        let _ = std::process::Command::new("umount").arg(&merged).status();
        result.unwrap();
    }
}
