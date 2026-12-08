use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::Duration;

use anyhow::Context;
use smolvm::agent::fork::{control_socket_cmd, control_socket_path};
use smolvm::agent::{
    state_probe, vm_data_dir, AgentClient, AgentManager, HostMount, PortMapping, VmResources,
};
use smolvm::config::{RecordState, VmRecord};
use smolvm::data::image_source::{classify, packed_layers_dir_for_ref, resolve, ResolvedImage};
use smolvm::db::SmolvmDb;
use smolvm::embedded::{EmbeddedRuntime, MachineSpec as SmolvmSpec};
use smolvm::network::NetworkBackend;
use smolvm::storage::{expand_disk, Storage, StorageDisk, STORAGE_DISK_FILENAME};

use crate::api::{MachineSpec, State};
use crate::console;
use crate::guest::SHARE_PATH;
use crate::runtime::{
    clear_for_start, grown_storage, image_env_beside, kill_orphans, orphan_pids, timed,
    updated_env, vmms_left, workload, ImageTree, Machine, Runtime, Update, VmmKilled,
    GUEST_AGENT_PORT, VMM_EXIT_WAIT,
};

// UNIT_BOUNDARY_DESCRIPTION: the runtime backed by smolvm's embedding API. It keeps smolvm's own state — the machine database and the machine directories — where smolvm keeps it by default, under the runner's HOME, which is the runner's claim. Each call is synchronous and may block for as long as a boot takes, so the server runs them off its async threads.
pub struct Smolvm {
    runtime: EmbeddedRuntime,
    db: SmolvmDb,
    proc_root: PathBuf,
    nested: bool,
    btrfs: PathBuf,
    image_dir: PathBuf,
}

const USER: &str = "root";

// UNIT_BOUNDARY_DESCRIPTION: whether the node's KVM lets a guest run KVM itself, read from the `nested` parameter of kvm_intel or kvm_amd — the same files libkrun's krun_check_nested_virt reads, so a runner the install lets nest asks for it exactly when smolvm would grant it, and on a node that cannot nest boots its machines as before instead of refusing them. A runner pod sees the node's kernel under /sys.
fn host_nests(sys_root: &Path) -> bool {
    ["kvm_intel", "kvm_amd"].iter().any(|module| {
        std::fs::read_to_string(
            sys_root
                .join("module")
                .join(module)
                .join("parameters/nested"),
        )
        .is_ok_and(|value| {
            let value = value.trim();
            value == "1" || value.eq_ignore_ascii_case("y")
        })
    })
}

// UNIT_BOUNDARY_DESCRIPTION: where smolvm's gateway forwards a guest's DNS when the spec names no resolver. The gateway answers every guest query on port 53, whatever address it was sent to, by relaying it from the runner's own network, and its egress allowlist never gates that relay — so with smolvm's default, the runner's resolver, a guest that holds nothing but its gateway's address could still tunnel data out through DNS. The relay therefore goes only to the paired gateway's own resolver, which answers every name with the gateway's address and forwards nothing, or, with none named, nowhere. No address is safe to relay to for that: a pod's loopback has nothing on port 53, but a Mac's often runs a resolver of its own there. So a machine with no resolver named gets an empty list of names it may resolve, which smolvm still reads as a filter: its gateway answers every query itself — its own name with its address, anything else NXDOMAIN — and relays none. The record's resolver is set to this address all the same, so the record reads as relaying nowhere too.
const GUEST_DNS_SINK: std::net::Ipv4Addr = std::net::Ipv4Addr::LOCALHOST;

// UNIT_BOUNDARY_DESCRIPTION: the label smolvm stores on every machine this runner creates. smolvm never reads it; it is how an operator listing smolvm's machines tells the runner's own from anything else in the same database.
const MANAGED_BY: (&str, &str) = ("app.kubernetes.io/managed-by", "vm-runner");

// UNIT_BOUNDARY_DESCRIPTION: the longest name smolvm binds a unix socket under in a machine's directory: the VMM's control socket, which grow speaks to. Every other socket there (agent.sock, agent.ready, egress.sock, ports.sock) is shorter.
pub const LONGEST_MACHINE_SOCKET: &str = "control.sock";

// UNIT_BOUNDARY_DESCRIPTION: the bytes a unix socket path may hold, NUL included: sockaddr_un's sun_path, 104 on macOS and 108 on Linux. libkrun refuses a longer path as it starts the VM, so a machine whose directory does not leave room for it never boots.
#[cfg(target_os = "macos")]
const SUN_PATH_LEN: usize = 104;
#[cfg(not(target_os = "macos"))]
const SUN_PATH_LEN: usize = 108;

// UNIT_BOUNDARY_DESCRIPTION: refuses a machine directory whose sockets would not fit a unix socket path. smolvm puts every machine at one fixed depth under HOME, so one check at start, on the directory a machine of any name would get, covers them all, and the refusal names the path and the limit, where a boot under it says only that libkrun rejected its configuration.
pub fn machine_sockets_fit(machine_dir: &Path) -> anyhow::Result<()> {
    let longest = machine_dir.join(LONGEST_MACHINE_SOCKET);
    let len = longest.as_os_str().len();
    anyhow::ensure!(
        len < SUN_PATH_LEN,
        "a machine's sockets would not fit a unix socket path: {} is {len} bytes and this host allows {}; run the runner under a shorter HOME",
        longest.display(),
        SUN_PATH_LEN - 1
    );
    Ok(())
}

impl Smolvm {
    pub fn open(allow_nesting: bool, btrfs: PathBuf, image_dir: PathBuf) -> anyhow::Result<Self> {
        let nested = allow_nesting && host_nests(Path::new("/sys"));
        tracing::info!(
            allow_nesting,
            nested,
            "nested virtualization for this runner's machines"
        );
        Ok(Self {
            runtime: EmbeddedRuntime::new().context("opening the smolvm runtime")?,
            db: SmolvmDb::open().context("opening the smolvm database")?,
            proc_root: PathBuf::from("/proc"),
            nested,
            btrfs,
            image_dir,
        })
    }

    fn record(&self, id: &str) -> anyhow::Result<Option<VmRecord>> {
        Ok(self.db.get_vm(id)?)
    }

    fn existing(&self, id: &str) -> anyhow::Result<VmRecord> {
        self.record(id)?
            .ok_or_else(|| anyhow::anyhow!("machine '{id}' not found"))
    }

    // UNIT_BOUNDARY_DESCRIPTION: runs a smolvm stop or delete, and powers the machine off when smolvm refuses it. smolvm stops a running guest only once the guest confirms its disks are quiesced, and when the guest does not confirm, it leaves the VMM running and fails the call. The runner still has to end the machine: the controller asked for the stop, a restart cannot apply a change without it, and a delete of a machine that never confirms would never finish. So a refusal while a VMM still holds the machine's directory kills that VMM, which is what a stop did before smolvm asked for the confirmation, and the call is made once more, against a machine that is now down.
    fn ended(&self, id: &str, end: impl Fn() -> smolvm::Result<()>) -> anyhow::Result<()> {
        let Err(refused) = end() else {
            return Ok(());
        };
        let dir = vm_data_dir(id);
        let vmms = orphan_pids(&self.proc_root, &dir)
            .map(|found| found.pids())
            .unwrap_or_default();
        if vmms.is_empty() {
            return Err(refused.into());
        }
        tracing::warn!(machine = id, error = %refused, "the guest did not stop cleanly; powering it off");
        kill_orphans(&self.proc_root, &dir);
        let _ = vmms_left(&self.proc_root, &dir, vmms, VMM_EXIT_WAIT);
        Ok(end()?)
    }

    // UNIT_BOUNDARY_DESCRIPTION: removes a machine directory no record owns. smolvm forgets a machine before it removes its directory, so a delete cut short between the two — a killed runner, a removal that failed — leaves the disk with no record, and smolvm then neither deletes it nor creates over it: a machine created again under the name would boot on the deleted one's home. Any VMM still holding that directory is killed first.
    fn remove_unowned(&self, id: &str) -> anyhow::Result<()> {
        let dir = vm_data_dir(id);
        if !dir.exists() || self.record(id)?.is_some() {
            return Ok(());
        }
        tracing::warn!(machine = id, dir = %dir.display(), "removing a machine directory no record owns");
        kill_orphans(&self.proc_root, &dir);
        std::fs::remove_dir_all(&dir).with_context(|| format!("removing {}", dir.display()))
    }
}

impl Runtime for Smolvm {
    // UNIT_BOUNDARY_DESCRIPTION: read from the record and the VMM process alone, never by pinging the guest agent: every probe reads it, and each ping is a line in both of the machine's logs. A live VMM reads as running whatever its guest is doing: the machine is up and holds its memory, and whether it serves is the health prober's to judge, so a guest that stays quiet is restarted after the unhealthy grace, and counted. Only a VMM that is gone reads as stopped.
    fn state(&self, id: &str) -> anyhow::Result<State> {
        Ok(match self.record(id)? {
            None => State::Absent,
            Some(record) => match record.actual_state() {
                RecordState::Running => State::Running,
                _ => State::Stopped,
            },
        })
    }

    fn vm_dir(&self, id: &str) -> Option<PathBuf> {
        Some(vm_data_dir(id))
    }

    fn create(&self, id: &str, machine: &Machine<'_>) -> anyhow::Result<()> {
        let secrets: Vec<&str> = machine.spec.env.values().map(String::as_str).collect();
        timed("create", id, &secrets, || {
            self.remove_unowned(id)?;
            let (spec, workload) = embedded_spec(id, machine)?;
            let storage_gib = spec.resources.storage_gib;
            self.runtime.create_machine_with_workload(
                spec,
                workload.env,
                workload.workdir,
                Some(USER.to_string()),
            )?;
            if let Some(gib) = storage_gib {
                if let Err(e) = raw_storage_disk(id, gib, &self.btrfs) {
                    if let Err(deleted) = self.runtime.delete_machine(id) {
                        tracing::warn!(machine = id, error = %deleted, "could not delete a machine whose disk was not made");
                    }
                    return Err(e);
                }
            }
            record_gateway_host_port(id, machine.spec)?;
            let resolver = guest_resolver(machine.spec)?;
            let nested = machine.spec.nested_virtualization && self.nested;
            self.db.update_vm(id, |r| {
                guest_dns(r, resolver);
                r.nested_virt = Some(nested);
            })?;
            Ok(())
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: applies a new shape to a machine that is not running. A record can still say running while its VMM lives on after a stop that did not finish, and smolvm refuses to update a running record — so that VMM is taken down first, as a start would, and waited out before the record is read again, since the record reads stopped only once the process is gone. Everything smolvm boots from is read out of the record at each start: the image and the command, workdir and env it launches, and the allowlist the VMM enforces. So a new image or allowlist is only a record write here, and the storage disk and published port are untouched. A new image is safe to take this way because platform-init never boots a new image on the root an old one wrote: the next start names the new image in the share, and platform-init starts it on an empty root. The root smolvm keeps on the disk for this machine is never the one any image runs on.
    fn update(&self, id: &str, update: &Update<'_>) -> anyhow::Result<()> {
        let Update {
            desired,
            applied,
            image,
        } = *update;
        let secrets: Vec<&str> = desired.env.values().map(String::as_str).collect();
        timed("update", id, &secrets, || {
            let mut record = self.existing(id)?;
            if record.actual_state() == RecordState::Running
                && state_probe::resolve_state(id, &record) != RecordState::Running
            {
                let dir = vm_data_dir(id);
                let vmms = orphan_pids(&self.proc_root, &dir)
                    .map(|found| found.pids())
                    .unwrap_or_default();
                let _ = self.runtime.stop_machine(id);
                kill_orphans(&self.proc_root, &dir);
                let _ = vmms_left(&self.proc_root, &dir, vmms, VMM_EXIT_WAIT);
                record = self.existing(id)?;
            }
            if !matches!(
                record.actual_state(),
                RecordState::Stopped | RecordState::Created
            ) {
                anyhow::bail!("machine '{id}' must be stopped to update it");
            }
            let cpus = u8::try_from(desired.cpus).context("cpus")?;
            let mem = u32::try_from(desired.memory_mib).context("memoryMiB")?;
            VmResources {
                cpus,
                memory_mib: mem,
                ..record.vm_resources()
            }
            .validate()?;
            let disk = storage_disk_path(id);
            let grown = match std::fs::metadata(&disk) {
                Ok(on_disk) => grown_storage(on_disk.len(), desired),
                Err(_) => grown_storage(record.storage_gb.unwrap_or(0) << 30, desired),
            };
            if let Some(gib) = grown {
                if disk.exists() {
                    expand_disk::<Storage>(&disk, gib)?;
                }
            }
            let allowed_cidrs = allowed_cidrs(desired)?;
            record_gateway_host_port(id, desired)?;
            let resolver = guest_resolver(desired)?;
            let image_env = match image {
                Some(_) => None,
                None => recorded_image_env(record.image.as_deref(), None, None)
                    .ok()
                    .flatten(),
            };
            let relaunch = image
                .map(|(image, launch)| {
                    anyhow::Ok((resolved_image(image)?, workload(desired, launch)?))
                })
                .transpose()?;
            self.db.update_vm(id, |r| {
                r.cpus = cpus;
                r.mem = mem;
                if let Some(gib) = grown {
                    r.storage_gb = Some(gib);
                }
                r.allowed_cidrs = allowed_cidrs;
                r.nested_virt = Some(desired.nested_virtualization && self.nested);
                guest_dns(r, resolver);
                match relaunch {
                    Some((image, workload)) => {
                        r.image = Some(image);
                        r.entrypoint = Vec::new();
                        r.cmd = workload.command;
                        r.workdir = workload.workdir;
                        r.env = workload.env;
                    }
                    None => r.env = updated_env(&r.env, applied, desired, image_env.as_deref()),
                }
            })?;
            Ok(())
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: a start is always a fresh boot. Whatever the last VMM left is cleared first — a stop issued to a machine that died with its runner, a VMM that outlived its stop, its sockets and lock files, the guest agent's root overlay — and the image this boot runs is named in the share, so platform-init keeps the machine's root only for the image that wrote it. A record with no allowlist is never booted: smolvm reads none as no filter, and only a record edited or migrated outside the runner holds none, since every running spec the runner admits names one. A start that fails kills any VMM it left half-booted, so the next attempt does not inherit it. A VMM that survives even its kill fails the start, since booting beside it would put two VMMs on one disk. A record that names no resolver, or names the sink, gets the sink and its empty name list on every start, so a machine created by an earlier runner never boots onto smolvm's default, the runner's own resolver, nor relays to whatever answers on the runner's loopback. Nesting is the one thing a start may only take away: the record holds what the machine's spec asked for, as its create or last update wrote it, and a start keeps it only while this runner still nests, so a machine never boots with more than the runner grants. Every start keeps only the share among the recorded mounts, so a machine an earlier runner booted with the node's harness tools boots without them. Every start also puts the machine's link sockets first in its record (link::with_link_sockets), which smolvm launches from.
    fn start(
        &self,
        id: &str,
        boot_mib: i32,
        _memory_mib: i32,
        digest: Option<&str>,
        record_dir: Option<&Path>,
    ) -> anyhow::Result<()> {
        let dir = vm_data_dir(id);
        if dir.is_dir() {
            let vmms = orphan_pids(&self.proc_root, &dir)
                .map(|found| found.pids())
                .unwrap_or_default();
            let _ = self.runtime.stop_machine(id);
            clear_for_start(id, &self.proc_root, &dir, vmms, VMM_EXIT_WAIT)
                .map_err(|e| anyhow::anyhow!("smolvm machine start: {e:#}"))?;
        }
        let record = self.record(id)?;
        if record.as_ref().is_some_and(|r| r.allowed_cidrs.is_none()) {
            anyhow::bail!("smolvm machine start: {id} records no egress allowlist, which smolvm reads as no filter");
        }
        if let Some(record) = &record {
            write_boot_image(record, digest, record_dir)?;
            write_boot_unpacked_as(record)?;
            write_launch(record)?;
        }
        let boot = u32::try_from(boot_mib).context("boot memory")?;
        let rootfs = AgentManager::default_rootfs_path()?;
        crate::files::write(
            &dir.join(crate::runtime::AGENT_ROOTFS_FILE),
            rootfs.as_os_str().as_encoded_bytes(),
            0o644,
        )
        .context("recording the guest agent root the machine boots")?;
        self.db.update_vm(id, |r| {
            r.mem = boot;
            guest_dns(r, r.dns.unwrap_or(GUEST_DNS_SINK));
            r.nested_virt = Some(r.nested_virt == Some(true) && self.nested);
            r.mounts = boot_mounts(&r.mounts);
            r.published_sockets = crate::link::with_link_sockets(&dir, &r.published_sockets);
        })?;
        let result = timed("start", id, &[], || Ok(self.runtime.start_machine(id)?));
        if result.is_err() {
            // UNIT_BOUNDARY_DESCRIPTION: smolvm reads the status of a VMM it is still waiting for itself, so a machine killed during its boot is not this process's to reap, and the only thing left of the kill is the signal smolvm kept. It goes in the error for the runner to report as the reason the machine restarted.
            let killed = booting_vmm_pid(&dir)
                .and_then(|pid| {
                    smolvm::process::peek_exit_signal(pid).map(|signal| VmmKilled { pid, signal })
                })
                .or_else(|| launch_exit(&dir));
            kill_orphans(&self.proc_root, &dir);
            if let Some(killed) = killed {
                return Err(result
                    .err()
                    .unwrap_or_else(|| anyhow::anyhow!("smolvm machine start"))
                    .context(killed));
            }
        }
        result
    }

    // UNIT_BOUNDARY_DESCRIPTION: grows the guest's RAM through the virtio-mem area smolvm gives every machine, as smolvm's own resize does, but without its two host checks: it refuses a VMM that is not in a cgroup of its own, and every VMM of a runner shares the runner pod's, and it admits the growth against the host's free memory, while a runner admits its machines by what they use (see capacity). The VMM maps the added RAM, the guest agent puts each memory block online as the guest's virtio-mem driver adds it (the driver adds no more once 1 GiB of it waits offline), and the grow ends once the VMM reports all of it plugged, the order smolvm's own resize takes. Each step is idempotent, so a retry of a grow that stopped part-way finishes it. The record is set to the size the guest now has.
    fn grow(&self, id: &str, memory_mib: i32) -> anyhow::Result<()> {
        let target = u32::try_from(memory_mib).context("memoryMiB")?;
        timed("grow", id, &[], || {
            let socket = control_socket_path(id);
            let info = || -> anyhow::Result<RamGeometry> {
                ram_geometry(&control_socket_cmd(&socket, "PROTOTYPE_MEMORY_INFO")?)
            };
            let geometry = info()?;
            let added = ram_to_add(&geometry, target).max(geometry.mapped);
            if added == 0 {
                return Ok(());
            }
            anyhow::ensure!(
                geometry.driver,
                "the guest's virtio-mem driver did not take the RAM area, so no RAM added to it can reach the guest"
            );
            if added > geometry.mapped {
                let reply =
                    control_socket_cmd(&socket, &format!("PROTOTYPE_GROW_MEMORY {}", added >> 20))?;
                anyhow::ensure!(
                    reply.trim() == "OK RAM registered; guest onlining pending",
                    "the VMM did not add the RAM: {}",
                    reply.trim()
                );
            }
            let manager = AgentManager::for_vm(id)?;
            manager.detach();
            AgentClient::connect(manager.vsock_socket())?
                .online_memory(geometry.base, added)
                .context("the guest did not put its added RAM online")?;
            let deadline = std::time::Instant::now() + RAM_PLUG_WAIT;
            loop {
                let plugged = info()?.plugged;
                if plugged == added {
                    break;
                }
                anyhow::ensure!(
                    std::time::Instant::now() < deadline,
                    "the guest plugged {plugged} of {added} bytes of its added RAM within {RAM_PLUG_WAIT:?}"
                );
                std::thread::sleep(Duration::from_millis(25));
            }
            let total = geometry.boot_mib + u32::try_from(added >> 20).context("added RAM")?;
            self.db.update_vm(id, |r| r.mem = total)?;
            tracing::info!(
                machine = id,
                boot_mib = geometry.boot_mib,
                memory_mib = total,
                "the guest has all its added RAM online"
            );
            Ok(())
        })
    }

    fn stop(&self, id: &str) -> anyhow::Result<()> {
        timed("stop", id, &[], || {
            self.ended(id, || self.runtime.stop_machine(id))
        })?;
        Ok(())
    }

    fn delete(&self, id: &str) -> anyhow::Result<()> {
        timed("delete", id, &[], || {
            self.ended(id, || self.runtime.delete_machine(id))?;
            self.remove_unowned(id)
        })
    }

    // UNIT_BOUNDARY_DESCRIPTION: the tree the machine's record names, read from the record alone.
    fn image_path(&self, id: &str) -> anyhow::Result<Option<PathBuf>> {
        Ok(self
            .record(id)?
            .and_then(|record| record.image.as_deref().and_then(packed_layers_dir_for_ref)))
    }

    // UNIT_BOUNDARY_DESCRIPTION: a `local-dir:` or `local:` reference is mapped back to its host directory the way a start maps it, so this answers exactly what that start would find. A cache entry is whole only with the launch record the cache publishes beside every entry it stages; the layout says which tree is an entry's, and never a file inside one, because an eviction renames the whole entry away. An entry without that record is `Incomplete`, which a wake refuses rather than boots. A record that cannot be read or parsed is an error naming it: the disk is what fails, and that entry is neither whole nor one to replace.
    fn image_tree(&self, id: &str) -> anyhow::Result<Option<ImageTree>> {
        let Some(tree) = self.image_path(id)? else {
            return Ok(None);
        };
        match std::fs::metadata(&tree) {
            Ok(found) if !found.is_dir() => Ok(Some(ImageTree::Gone)),
            Ok(_) => {
                let Some((entry, digest)) = crate::cache::entry_of(&tree, &self.image_dir)? else {
                    return Ok(Some(ImageTree::Whole(tree)));
                };
                match crate::launch::read_launch(&entry) {
                    Ok(Some(_)) => Ok(Some(ImageTree::Whole(tree))),
                    Ok(None) => Ok(Some(ImageTree::Incomplete { tree, digest })),
                    Err(e) => Err(e).with_context(|| {
                        format!(
                            "reading the launch record beside {}",
                            entry.join(crate::launch::LAUNCH_FILE).display()
                        )
                    }),
                }
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Some(ImageTree::Gone)),
            Err(e) => {
                Err(e).with_context(|| format!("looking up the image tree {}", tree.display()))
            }
        }
    }

    fn console_tail(&self, id: &str) -> String {
        console::machine_tail(&vm_data_dir(id))
    }

    fn kernel_log(&self, id: &str) -> Option<std::path::PathBuf> {
        Some(vm_data_dir(id).join(console::VMM_LOG))
    }

    fn nests(&self) -> bool {
        self.nested
    }

    fn resident_mib(&self, id: &str) -> Option<i32> {
        let record = self.record(id).ok()??;
        if !record.is_process_alive() {
            return None;
        }
        resident_mib(&self.proc_root, record.pid?)
    }

    fn holds_vmm(&self, id: &str) -> bool {
        // UNIT_BOUNDARY_DESCRIPTION: a scan that could not look, or one that left a process the kernel would not describe, has not shown that no VMM holds the machine, so it answers as one that found a VMM: a machine whose record no longer decodes is then counted and keeps its storage share.
        orphan_pids(&self.proc_root, &vm_data_dir(id))
            .map_or(true, |found| !found.named.is_empty() || found.unknown > 0)
    }

    fn cpu_usec(&self, id: &str) -> Option<u64> {
        let record = self.record(id).ok()??;
        if !record.is_process_alive() {
            return None;
        }
        cpu_usec(&self.proc_root, record.pid?)
    }

    fn disk_used_bytes(&self, id: &str) -> Option<u64> {
        allocated_bytes(&vm_data_dir(id))
    }

    // UNIT_BOUNDARY_DESCRIPTION: the pid of the machine's VMM, given only while that pid still names the process the record was written for. A pid is reused after its process ends, and the reap reads the exit status of the pid it is given, so a record whose pid now belongs to some other process would report that process's death as this machine's: the start time the record kept tells the two apart, and a pid the kernel no longer lists is the record's own, dead child. A VMM still booting is named by smolvm's own pid file, which it writes before it waits for the guest: its record carries no pid until the boot succeeds, and a VMM killed during that boot is exactly the death the runner has to name.
    fn vmm_pid(&self, id: &str) -> Option<i32> {
        let record = self.record(id).ok()??;
        if let Some(pid) = record.pid {
            return match (
                record.pid_start_time,
                smolvm::process::process_start_time(pid),
            ) {
                (Some(recorded), Some(now)) if recorded != now => None,
                _ => Some(pid),
            };
        }
        booting_vmm_pid(&vm_data_dir(id))
    }

    fn vmm_start_time(&self, id: &str) -> Option<u64> {
        // UNIT_BOUNDARY_DESCRIPTION: the identity smolvm wrote down when it booted this machine's VMM, which is the only thing left to compare a record against once the VMM is gone: a record carries the start time the kernel gave its process, and the kernel answers for a live process alone. A VMM still booting is named by its pid file, which carries the same pair.
        let record = self.record(id).ok()??;
        record
            .pid_start_time
            .or_else(|| booting_vmm_start_time(&vm_data_dir(id)))
    }

    fn vmm_exit_signal(&self, pid: i32) -> Option<i32> {
        smolvm::process::peek_exit_signal(pid)
    }

    fn forget_vmm_exit(&self, pid: i32) {
        smolvm::process::forget_exit_signal(pid);
    }
}

// UNIT_BOUNDARY_DESCRIPTION: how long a grow waits for the guest to plug its added RAM and put it online, as smolvm's own resize waits.
const RAM_PLUG_WAIT: Duration = Duration::from_secs(30);

// UNIT_BOUNDARY_DESCRIPTION: the VMM's virtio-mem area as its control socket reports it, in bytes but for the boot RAM: where the area starts in guest memory, how much of it the VMM has mapped, how much the guest has plugged, how much it may ever hold, and whether the guest's virtio-mem driver took the device. A driver that never took it, as when its probe failed, plugs nothing the VMM adds.
#[derive(Debug, PartialEq, Eq)]
struct RamGeometry {
    boot_mib: u32,
    base: u64,
    mapped: u64,
    plugged: u64,
    capacity: u64,
    driver: bool,
}

fn ram_geometry(reply: &str) -> anyhow::Result<RamGeometry> {
    let words: Vec<&str> = reply.split_whitespace().collect();
    let ["OK", "boot_mib", boot, "base", base, "mapped", mapped, "plugged", plugged, "capacity", capacity, "driver", driver] =
        words.as_slice()
    else {
        anyhow::bail!("the VMM reported no RAM area it can grow: {}", reply.trim());
    };
    let bytes = |field: &str| field.parse::<u64>().context("RAM area");
    Ok(RamGeometry {
        boot_mib: boot.parse().context("RAM area")?,
        base: bytes(base)?,
        mapped: bytes(mapped)?,
        plugged: bytes(plugged)?,
        capacity: bytes(capacity)?,
        driver: match *driver {
            "1" => true,
            "0" => false,
            other => anyhow::bail!("the VMM reported a driver state of {other}"),
        },
    })
}

// UNIT_BOUNDARY_DESCRIPTION: the bytes the area must hold for the guest to have `target_mib` in all. The VMM adds RAM in whole units of RAM_GROW_UNIT, so a size that is not one boot plus whole units is rounded down, never up past what admission was told; the area's capacity caps it too.
fn ram_to_add(geometry: &RamGeometry, target_mib: u32) -> u64 {
    let wanted = u64::from(target_mib.saturating_sub(geometry.boot_mib)) << 20;
    (wanted - wanted % RAM_GROW_UNIT).min(geometry.capacity)
}

// UNIT_BOUNDARY_DESCRIPTION: the unit libkrun's virtio-mem area grows in.
const RAM_GROW_UNIT: u64 = 128 << 20;

fn resident_mib(proc_root: &Path, pid: i32) -> Option<i32> {
    #[cfg(target_os = "macos")]
    if !proc_root.is_dir() {
        let (bytes, _) = crate::runtime::darwin::task_usage(pid)?;
        return i32::try_from(bytes >> 20).ok();
    }
    let status = std::fs::read_to_string(proc_root.join(pid.to_string()).join("status")).ok()?;
    let kib: i64 = status
        .lines()
        .find_map(|line| line.strip_prefix("VmRSS:"))?
        .split_whitespace()
        .next()?
        .parse()
        .ok()?;
    i32::try_from(kib >> 10).ok()
}

// UNIT_BOUNDARY_DESCRIPTION: utime plus stime from /proc/<pid>/stat, in microseconds. The fields after the command name are counted from its closing parenthesis, since the name itself may hold spaces.
fn cpu_usec(proc_root: &Path, pid: i32) -> Option<u64> {
    #[cfg(target_os = "macos")]
    if !proc_root.is_dir() {
        return crate::runtime::darwin::task_usage(pid).map(|(_, usec)| usec);
    }
    let stat = std::fs::read_to_string(proc_root.join(pid.to_string()).join("stat")).ok()?;
    let mut fields = stat
        .get(stat.rfind(')')? + 1..)?
        .split_whitespace()
        .skip(11);
    let ticks = fields.next()?.parse::<u64>().ok()? + fields.next()?.parse::<u64>().ok()?;
    // SAFETY: sysconf only reads a configuration value.
    let per_second = u64::try_from(unsafe { libc::sysconf(libc::_SC_CLK_TCK) }).ok()?;
    (per_second > 0).then(|| ticks * 1_000_000 / per_second)
}

fn allocated_bytes(dir: &Path) -> Option<u64> {
    use std::os::unix::fs::MetadataExt;
    let mut total = 0;
    for entry in std::fs::read_dir(dir).ok()?.flatten() {
        let Ok(meta) = entry.metadata() else { continue };
        total += if meta.is_dir() {
            allocated_bytes(&entry.path()).unwrap_or(0)
        } else {
            meta.blocks() * 512
        };
    }
    Some(total)
}

// UNIT_BOUNDARY_DESCRIPTION: the smolvm record for one machine: the image, cpus, memory and storage disk; networking on the virtio-net backend with egress limited to the spec's CIDRs; the agent port published on a loopback port; the share mounted read-only; and the workload platform-init hands off to.
fn embedded_spec(
    id: &str,
    machine: &Machine<'_>,
) -> anyhow::Result<(SmolvmSpec, crate::runtime::Workload)> {
    let spec = machine.spec;
    let workload = workload(spec, machine.launch)?;
    let resources = VmResources {
        cpus: u8::try_from(spec.cpus).context("cpus")?,
        memory_mib: u32::try_from(spec.memory_mib).context("memoryMiB")?,
        network: true,
        network_backend: Some(NetworkBackend::VirtioNet),
        storage_gib: Some(u64::try_from(spec.storage_gib).context("storageGiB")?),
        allowed_cidrs: allowed_cidrs(spec)?,
        ..VmResources::default()
    };
    resources.validate()?;
    let share = machine
        .share
        .canonicalize()
        .with_context(|| format!("the machine share {}", machine.share.display()))?;
    let smolvm_spec = SmolvmSpec {
        name: id.to_string(),
        mounts: vec![HostMount {
            source: share,
            target: PathBuf::from(SHARE_PATH),
            read_only: true,
            staged: false,
            recorded_ownership: false,
            owner: None,
        }],
        ports: vec![PortMapping::new(machine.host_port, GUEST_AGENT_PORT)],
        resources,
        image: Some(resolved_image(machine.image)?),
        command: workload.command.clone(),
        persistent: true,
        labels: BTreeMap::from([(MANAGED_BY.0.to_string(), MANAGED_BY.1.to_string())]),
        ..SmolvmSpec::default()
    };
    Ok((smolvm_spec, workload))
}

// UNIT_BOUNDARY_DESCRIPTION: writes the share's launch record (guest::Launch) for the boot about to run, from the machine's record, which every create and update keeps current: platform-init is the guest's init and reads what it runs from there. A machine an older runner created records platform-init in front of the image's command, as the workload smolvm ran in a container; that is dropped, or the init would start a second platform-init inside the image. It is written whole and renamed into place, so a guest never reads half of it, and is readable by the guest's root alone, since the env holds the agent's secrets.
fn write_launch(record: &VmRecord) -> anyhow::Result<()> {
    let Some((share, _, _)) = record
        .mounts
        .iter()
        .find(|(_, target, _)| target == SHARE_PATH)
    else {
        anyhow::bail!(
            "machine {} has no share to write its launch record into",
            record.name
        );
    };
    // UNIT_BOUNDARY_DESCRIPTION: the strip goes once no runner logs this line, at any start of any machine: a record's command is rewritten only when the machine's image changes (update's relaunch), so a machine that kept one image since an older runner recorded it still holds that form.
    let command = match record.cmd.split_first() {
        Some((first, rest)) if first == crate::guest::INIT_PATH => {
            tracing::info!(machine = %record.name, "the machine's record still runs platform-init in front of the image's command, as an older runner recorded it; the launch record drops it");
            rest.to_vec()
        }
        _ => record.cmd.clone(),
    };
    let launch = crate::guest::Launch {
        command,
        env: record.env.clone(),
        workdir: record.workdir.clone(),
    };
    let path = Path::new(share).join(crate::guest::LAUNCH_FILE);
    crate::files::write(&path, &serde_json::to_vec(&launch)?, 0o600)
        .with_context(|| format!("writing the launch record {}", path.display()))
}

// UNIT_BOUNDARY_DESCRIPTION: writes the share's image record for the boot about to run, or removes it for a record that names no image. A record that cannot be written fails the start, after an attempt to remove it: a stale record naming the last image would have platform-init keep that image's root under a new one.
fn write_boot_image(
    record: &VmRecord,
    digest: Option<&str>,
    record_dir: Option<&Path>,
) -> anyhow::Result<()> {
    let Some((share, _, _)) = record
        .mounts
        .iter()
        .find(|(_, target, _)| target == SHARE_PATH)
    else {
        return Ok(());
    };
    let path = Path::new(share).join(crate::share::IMAGE_FILE);
    let identity = record
        .image
        .as_deref()
        .map(|image| {
            image_identity(
                image,
                recorded_image_env(Some(image), digest, record_dir)?.as_deref(),
            )
        })
        .transpose()?;
    let written = match identity {
        Some(identity) => crate::files::write(
            &path,
            format!("{identity}\n").as_bytes(),
            crate::share::CA_MODE,
        ),
        None => std::fs::remove_file(&path).or_else(|e| match e.kind() {
            std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        }),
    };
    if let Err(e) = written {
        let _ = std::fs::remove_file(&path);
        return Err(e).with_context(|| format!("naming the boot's image in {}", path.display()));
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: copies the stager's record of an unprivileged unpack into the share, or removes the share's copy for a tree without one, so platform-init maps an owner only for a tree a stager recorded unpacking without privilege and keeps the image's owners for every tree unpacked with it. A record that cannot be read copies nothing: a tree with no proof of an unprivileged unpack boots as it always did.
fn write_boot_unpacked_as(record: &VmRecord) -> anyhow::Result<()> {
    let Some((share, _, _)) = record
        .mounts
        .iter()
        .find(|(_, target, _)| target == SHARE_PATH)
    else {
        return Ok(());
    };
    let path = Path::new(share).join(crate::share::UNPACKED_AS_FILE);
    let stager = record
        .image
        .as_deref()
        .and_then(packed_layers_dir_for_ref)
        .and_then(|tree| {
            tree.parent()
                .map(|entry| entry.join(crate::share::UNPACKED_AS_FILE))
        })
        .and_then(|marker| std::fs::read_to_string(marker).ok())
        .and_then(|text| text.lines().next().map(str::trim).map(str::to_string))
        .filter(|line| !line.is_empty());
    let written = match stager {
        Some(line) => {
            crate::files::write(&path, format!("{line}\n").as_bytes(), crate::share::CA_MODE)
        }
        None => std::fs::remove_file(&path).or_else(|e| match e.kind() {
            std::io::ErrorKind::NotFound => Ok(()),
            _ => Err(e),
        }),
    };
    written.with_context(|| format!("recording who unpacked the image in {}", path.display()))
}

// UNIT_BOUNDARY_DESCRIPTION: the one line that names a machine's root to platform-init, which keeps the root while the line stays the same. An image that declares its root generation in its own env (ROOT_GENERATION_ENV) is named by that key alone, so a new image of the same key keeps what the agent wrote outside HOME, and any other key, an extending image's included, starts an empty root. The key is compared whole and never parsed. Any other image is named exactly: the record's image, and for a `local-dir:` or `local:` reference also the inode and mtime of the host directory a start maps it to. A cached tree is staged by renaming a new directory over the old one, so a tag rebuilt under the same name, such as platform-default:latest, is a new directory and so a new image. A tree the start cannot find fails it here: naming it without its inode would clear the kept root, and one republished before the VMM opens the tree would then boot under that name. Only the image's env is read, never the spec's.
fn image_identity(image: &str, image_env: Option<&[String]>) -> anyhow::Result<String> {
    use std::os::unix::fs::MetadataExt;
    let generation = image_env
        .unwrap_or_default()
        .iter()
        .rev()
        .find_map(|var| var.strip_prefix(ROOT_GENERATION_ENV)?.strip_prefix('='))
        .filter(|key| !key.trim().is_empty());
    if let Some(generation) = generation {
        return Ok(format!("root-generation {generation}"));
    }
    let Some(dir) = packed_layers_dir_for_ref(image) else {
        return Ok(image.to_string());
    };
    let dir = std::fs::metadata(&dir)
        .with_context(|| format!("reading the image tree {}", dir.display()))?;
    Ok(format!(
        "{image} {} {}.{:09}",
        dir.ino(),
        dir.mtime(),
        dir.mtime_nsec()
    ))
}

// UNIT_BOUNDARY_DESCRIPTION: the env the image a machine's record boots names; see image_env_beside. The image cache publishes a launch record beside every tree it stages, and a machine that recorded a digest boots that digest's entry wherever its directory is: an entry of it without the record is not whole — the wake says so and is retried, and a directory that moved leaves it to be resolved again — so it is an error here rather than an image named by its path alone, which platform-init reads as another image and clears the kept root. The machine's own digest is what identifies that tree, never the shape of the path alone: a staged tree may stage a `rootfs` that links to a digest-shaped target, and names no digest, so it keeps the old answer and an install's tree without a record names none.
fn recorded_image_env(
    image: Option<&str>,
    digest: Option<&str>,
    record_dir: Option<&Path>,
) -> anyhow::Result<Option<Vec<String>>> {
    if let Some(entry_dir) = record_dir {
        let env = crate::launch::read_launch(entry_dir)
            .with_context(|| {
                format!(
                    "reading the image's launch record beside {}",
                    entry_dir.join(crate::imagecache::ROOTFS_DIR).display()
                )
            })?
            .map(|launch| launch.env);
        if env.is_none() {
            anyhow::bail!(
                "the image cache publishes a launch record with every tree it stages, and the tree {} has none, so it is not whole; the machine is not booted on it and the wake is retried",
                entry_dir.join(crate::imagecache::ROOTFS_DIR).display()
            );
        }
        return Ok(env);
    }
    let Some(rootfs) = image.and_then(packed_layers_dir_for_ref) else {
        return Ok(None);
    };
    let env = image_env_beside(&rootfs)?;
    if env.is_none()
        && digest
            .is_some_and(|digest| crate::cache::entry_shaped(&rootfs).as_deref() == Some(digest))
    {
        anyhow::bail!(
            "the image cache publishes a launch record with every tree it stages, and the tree {} has none, so it is not whole; the machine is not booted on it and the wake is retried",
            rootfs.display()
        );
    }
    Ok(env)
}

// UNIT_BOUNDARY_DESCRIPTION: the image env var that names which root generation an image boots, as a key its build changes on a change that breaks what an older image's root kept: a new base distribution release, or a file the image changes that an agent's writes would hide. The default image's key is one segment, such as `default-1`, and an image built on another appends its own, such as `default-1/gepa-1`, so the key names the image's lineage. Images of one key keep each other's root. It replaces PLATFORM_ROOT_COMPAT, whose roots hold the boot's writes to /etc/passwd and the trust store, so no root kept under that one is kept again.
pub const ROOT_GENERATION_ENV: &str = "PLATFORM_ROOT_GENERATION";

// UNIT_BOUNDARY_DESCRIPTION: the mounts a machine boots with: the share its create recorded. Any other recorded mount is dropped, such as the node's harness tools an earlier runner mounted for an image from before the default image baked them.
fn boot_mounts(recorded: &[(String, String, bool)]) -> Vec<(String, String, bool)> {
    recorded
        .iter()
        .filter(|(_, target, _)| target == SHARE_PATH)
        .cloned()
        .collect()
}

// UNIT_BOUNDARY_DESCRIPTION: the allowlist as a create records it: none for a spec that names none, and each range in smolvm's own normal form otherwise, so an update writes what a create of the same spec would. A gateway on the host's loopback denies every range, which smolvm records as an empty list; the one port the guest keeps is the host service its VMM maps.
fn allowed_cidrs(spec: &MachineSpec) -> anyhow::Result<Option<Vec<String>>> {
    if spec.gateway_host_port != 0 {
        return Ok(Some(Vec::new()));
    }
    if spec.allow_cidrs.is_empty() {
        return Ok(None);
    }
    let parsed = spec
        .allow_cidrs
        .iter()
        .map(|cidr| smolvm::smolfile::parse_cidr(cidr))
        .collect::<Result<Vec<_>, _>>()
        .map_err(|reason| anyhow::anyhow!("allowCidrs: {reason}"))?;
    Ok(Some(parsed))
}

// UNIT_BOUNDARY_DESCRIPTION: records where the machine's gateway relays guest DNS. Relaying to the sink is relaying nowhere, so the gateway is also given no name to resolve, and a resolver named later takes that empty list away again.
fn guest_dns(record: &mut VmRecord, resolver: std::net::Ipv4Addr) {
    record.dns = Some(resolver);
    record.dns_filter_hosts = (resolver == GUEST_DNS_SINK).then(Vec::new);
}

// UNIT_BOUNDARY_DESCRIPTION: the kill smolvm read while it booted a machine, from the record it leaves when the launch failed because its VMM was reaped with a signal. Read once, so the reason it names is reported once.
fn launch_exit(dir: &Path) -> Option<VmmKilled> {
    let path = dir.join(crate::runtime::LAUNCH_EXIT_FILE);
    let text = std::fs::read_to_string(&path).ok()?;
    let mut lines = text.lines();
    let killed = VmmKilled {
        pid: lines.next()?.trim().parse().ok()?,
        signal: lines.next()?.trim().parse().ok()?,
    };
    let _ = std::fs::remove_file(&path);
    Some(killed)
}

// UNIT_BOUNDARY_DESCRIPTION: the pid file smolvm writes for a machine it is booting, which is the only naming of a VMM whose record carries no pid yet. Its first line is the pid, its second the process's start time; a pid the kernel has since reused fails that comparison and is refused, and one written without a start time is taken as it is, as a record without one is.
fn booting_vmm_start_time(dir: &Path) -> Option<u64> {
    let text = std::fs::read_to_string(dir.join("agent.pid")).ok()?;
    text.lines().nth(1)?.trim().parse().ok()
}

fn booting_vmm_pid(dir: &Path) -> Option<i32> {
    let text = std::fs::read_to_string(dir.join("agent.pid")).ok()?;
    let mut lines = text.lines();
    let pid: i32 = lines.next()?.trim().parse().ok()?;
    match lines
        .next()
        .and_then(|start| start.trim().parse::<u64>().ok())
    {
        Some(recorded) => {
            (smolvm::process::process_start_time(pid) == Some(recorded)).then_some(pid)
        }
        None => Some(pid),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: smolvm maps one gateway port to the host's loopback per VMM process, so the port a machine may reach is written beside its boot config, where its own VMM reads it before it boots (see GATEWAY_HOST_PORT_FILE). A machine without one has the file removed, so an update that drops the port also drops the mapping.
// UNIT_BOUNDARY_DESCRIPTION: the resolver the spec names for guest DNS, or the sink when it names none. A name that is not an IPv4 address is refused rather than read as none, since relaying nowhere would leave the machine unable to resolve with no word of why.
fn guest_resolver(spec: &MachineSpec) -> anyhow::Result<std::net::Ipv4Addr> {
    if spec.guest_resolver.is_empty() {
        return Ok(GUEST_DNS_SINK);
    }
    spec.guest_resolver.parse().with_context(|| {
        format!(
            "guestResolver {:?} is not an IPv4 address",
            spec.guest_resolver
        )
    })
}

fn record_gateway_host_port(id: &str, spec: &MachineSpec) -> anyhow::Result<()> {
    let file = vm_data_dir(id).join(crate::runtime::GATEWAY_HOST_PORT_FILE);
    if spec.gateway_host_port == 0 {
        return match std::fs::remove_file(&file) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        };
    }
    crate::files::write(&file, spec.gateway_host_port.to_string().as_bytes(), 0o644)
        .with_context(|| format!("recording the gateway host port in {}", file.display()))
}

// UNIT_BOUNDARY_DESCRIPTION: the image as the record must name it. A directory becomes a `local-dir:` reference smolvm boots in place, which is what lets every machine of an image share one unpacked tree. A registry reference passes through. The CLI resolves the same way before it writes a record; the embedding API does not, so it is done here.
fn resolved_image(image: &str) -> anyhow::Result<String> {
    Ok(match resolve(classify(image))? {
        ResolvedImage::Registry(reference) => reference,
        ResolvedImage::Local { reference, .. } => reference,
    })
}

// UNIT_BOUNDARY_DESCRIPTION: creates the machine's storage disk as a raw sparse file before its first boot, made btrfs from the template (format_btrfs). Left to smolvm, a disk of smolvm's default size is made instead as a qcow2 overlay over the ext4 template shipped with the runner image, named by its absolute path in that image — so an upgrade that ships a different template would change the bytes under every such agent's home. A raw disk depends on nothing. A disk that cannot be made fails the create, which then deletes the machine: smolvm would otherwise make a disk of its own at the next start. Only a file no guest has written is formatted, so the host never parses a filesystem a guest had root on.
fn raw_storage_disk(id: &str, gib: u64, template: &Path) -> anyhow::Result<()> {
    let disk = storage_disk_path(id);
    let fresh = !disk.exists();
    StorageDisk::open_or_create_at(&disk, gib)?;
    if fresh {
        if let Err(e) = format_btrfs(&disk, gib, template) {
            let _ = std::fs::remove_file(&disk);
            return Err(e.context(format!(
                "making {} btrfs from {}",
                disk.display(),
                template.display()
            )));
        }
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the btrfs template, beside the smolvm release: an empty 256 MiB btrfs with mixed block groups (see the image build: a guard file that preallocates the guest's room must not starve its metadata) and single profiles, compressed with zstd to a few KiB.
pub const BTRFS_TEMPLATE: &str = "storage-template.btrfs.zst";

// UNIT_BOUNDARY_DESCRIPTION: makes a fresh sparse disk btrfs by expanding the template over its first 256 MiB, sparse, so only the few MiB that hold data are written, puts the file back at its full size, and gives it a UUID of its own. The guest grows the filesystem to the disk while it mounts it. A format that succeeds writes smolvm's format marker, so smolvm never copies its ext4 template over the disk.
fn format_btrfs(disk: &Path, gib: u64, template: &Path) -> anyhow::Result<()> {
    let out = std::process::Command::new("zstd")
        .args(["-d", "-q", "-f", "--sparse", "-o"])
        .arg(disk)
        .arg(template)
        .output()
        .context("running zstd")?;
    anyhow::ensure!(
        out.status.success(),
        "zstd: {}",
        String::from_utf8_lossy(&out.stderr).trim()
    );
    std::fs::OpenOptions::new()
        .write(true)
        .open(disk)?
        .set_len(gib << 30)?;
    give_unique_fsid(disk)?;
    std::fs::write(disk.with_extension("formatted"), "1")?;
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: where a btrfs superblock copy sits that the template can hold: the primary at 64 KiB and the first mirror at 64 MiB. The second mirror, at 256 GiB, is past the template's end.
const BTRFS_SUPERBLOCKS: [u64; 2] = [0x1_0000, 0x400_0000];
const BTRFS_INCOMPAT_METADATA_UUID: u64 = 1 << 10;

// UNIT_BOUNDARY_DESCRIPTION: gives a disk made from the btrfs template a filesystem UUID of its own, as `btrfstune -m` does: the superblocks take a random UUID, keep the template's as the metadata UUID (the METADATA_UUID incompat flag) so no tree block is rewritten, and get their crc32c again. Two disks from one template would otherwise share a UUID, and a guest or host that sees both would take them for one filesystem. A superblock copy that is not btrfs, or not checksummed with crc32c, fails the format.
fn give_unique_fsid(disk: &Path) -> std::io::Result<()> {
    use std::io::Read;
    use std::os::unix::fs::FileExt;
    let file = std::fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(disk)?;
    let mut fsid = [0u8; 16];
    std::fs::File::open("/dev/urandom")?.read_exact(&mut fsid)?;
    fsid[6] = fsid[6] & 0x0f | 0x40;
    fsid[8] = fsid[8] & 0x3f | 0x80;
    for offset in BTRFS_SUPERBLOCKS {
        let mut sb = [0u8; 4096];
        file.read_exact_at(&mut sb, offset)?;
        if &sb[64..72] != b"_BHRfS_M" || sb[196..198] != [0, 0] {
            return Err(std::io::Error::other(format!(
                "no crc32c btrfs superblock at {offset:#x}"
            )));
        }
        let incompat = u64::from_le_bytes(sb[188..196].try_into().expect("8 bytes"));
        if incompat & BTRFS_INCOMPAT_METADATA_UUID == 0 {
            sb.copy_within(32..48, 571);
            sb[188..196].copy_from_slice(&(incompat | BTRFS_INCOMPAT_METADATA_UUID).to_le_bytes());
        }
        sb[32..48].copy_from_slice(&fsid);
        sb[..32].fill(0);
        let crc = crc32c(&sb[32..]);
        sb[..4].copy_from_slice(&crc.to_le_bytes());
        file.write_all_at(&sb, offset)?;
    }
    file.sync_all()
}

// UNIT_BOUNDARY_DESCRIPTION: CRC-32C (Castagnoli, reflected 0x82F63B78), bit by bit: it runs over two 4 KiB superblocks once per new disk, so a table or a crate buys nothing.
fn crc32c(data: &[u8]) -> u32 {
    !data.iter().fold(!0u32, |crc, &byte| {
        (0..8).fold(crc ^ u32::from(byte), |crc, _| {
            (crc >> 1) ^ (0x82F6_3B78 & (crc & 1).wrapping_neg())
        })
    })
}

fn storage_disk_path(id: &str) -> PathBuf {
    vm_data_dir(id).join(STORAGE_DISK_FILENAME)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::launch::ImageLaunch;
    use std::fs;
    use std::sync::Mutex;

    // UNIT_BOUNDARY_DESCRIPTION: smolvm finds its database and machine directories through HOME and the XDG variables, which are process-wide. The tests that open a real runtime take this lock and point both at their own directory, so they cannot see each other's machines.
    static HOME: Mutex<()> = Mutex::new(());

    struct Home {
        path: PathBuf,
        _dir: crate::testdir::TempDir,
        _lock: std::sync::MutexGuard<'static, ()>,
    }

    impl Home {
        fn new(name: &str) -> Self {
            let lock = HOME.lock().unwrap_or_else(|e| e.into_inner());
            let dir = crate::testdir::TempDir::new(&format!("smolvm-{name}"));
            let path = dir.path().to_path_buf();
            std::env::set_var("HOME", &path);
            std::env::set_var("XDG_DATA_HOME", path.join("data"));
            std::env::set_var("XDG_CACHE_HOME", path.join("cache"));
            Self {
                path,
                _dir: dir,
                _lock: lock,
            }
        }
    }

    // TEST_SCENARIO: smolvm binds a machine's sockets at a fixed depth under HOME, and a unix socket path holds a bounded number of bytes, so a long HOME makes every boot fail with libkrun's EINVAL. The runner refuses such a directory at start, naming the path and the limit, and takes one with room.
    #[test]
    fn a_machine_directory_whose_sockets_cannot_fit_is_refused() {
        let room = SUN_PATH_LEN - 1 - LONGEST_MACHINE_SOCKET.len() - 1;
        let fits = PathBuf::from(format!("/{}", "d".repeat(room - 1)));
        machine_sockets_fit(&fits).unwrap();
        let over = PathBuf::from(format!("/{}", "d".repeat(room)));
        let err = machine_sockets_fit(&over).unwrap_err().to_string();
        assert!(err.contains(&format!("{SUN_PATH_LEN} bytes")), "{err}");
        assert!(
            err.contains(&format!("allows {}", SUN_PATH_LEN - 1)),
            "{err}"
        );
    }

    // TEST_SCENARIO: a launch whose VMM was killed names the kill smolvm left in the machine's directory, once: the pid file that boot was waited on goes with the launch, so this record is all there is, and a record missing its signal line names nothing rather than a clean exit.
    #[test]
    fn a_launch_that_failed_on_a_kill_carries_its_signal() {
        let _home = Home::new("launch-exit");
        let dir = vm_data_dir("m1");
        fs::create_dir_all(&dir).unwrap();
        let record = dir.join(crate::runtime::LAUNCH_EXIT_FILE);
        assert!(launch_exit(&dir).is_none(), "no record, no kill");
        fs::write(&record, "4242\n").unwrap();
        assert!(
            launch_exit(&dir).is_none(),
            "a record with no signal names no kill"
        );
        assert!(
            record.exists(),
            "the record is left for the read that can name it"
        );
        fs::write(&record, "4242\n31").unwrap();
        let killed = launch_exit(&dir).expect("the record names the kill");
        assert_eq!((killed.pid, killed.signal), (4242, 31));
        assert!(!record.exists(), "read once");
    }

    // TEST_SCENARIO: a machine that is still booting has no pid in its record yet, so the pid file smolvm writes as it boots is the only naming of its VMM — and a pid the kernel has handed to another process must not be read as that VMM, or its status is taken from whatever holds the pid now.
    #[test]
    fn a_booting_vmm_is_named_only_while_its_pid_is_that_process() {
        let _home = Home::new("booting-pid");
        let dir = vm_data_dir("m1");
        fs::create_dir_all(&dir).unwrap();
        assert!(booting_vmm_pid(&dir).is_none());
        let mut vmm = std::process::Command::new("sleep")
            .arg("60")
            .spawn()
            .unwrap();
        let pid = i32::try_from(vmm.id()).unwrap();
        let started = smolvm::process::process_start_time(pid).expect("a start time of its own");
        let file = dir.join("agent.pid");
        fs::write(&file, format!("{pid}\n{started}")).unwrap();
        assert_eq!(booting_vmm_pid(&dir), Some(pid));
        fs::write(&file, format!("{pid}\n{}", started + 1)).unwrap();
        assert_eq!(
            booting_vmm_pid(&dir),
            None,
            "a pid whose process is another one is refused"
        );
        let _ = vmm.kill();
        let _ = vmm.wait();
    }

    fn spec() -> MachineSpec {
        MachineSpec {
            image: "quay.io/x/vm:1".into(),
            cpus: 2,
            memory_mib: 2048,
            storage_gib: 20,
            env: [("TOKEN".to_string(), "hunter22".to_string())].into(),
            allow_cidrs: vec!["10.96.0.7/32".into()],
            running: true,
            ..MachineSpec::default()
        }
    }

    fn launch() -> ImageLaunch {
        ImageLaunch {
            entrypoint: vec!["/entry".into()],
            cmd: vec![],
            env: vec!["PATH=/usr/bin".into()],
            working_dir: "/app".into(),
        }
    }

    // TEST_SCENARIO: the record a create writes is the machine: what it boots, how big it is, where it may send traffic, which port it is published on and what it runs. Each field is read back from smolvm's own database rather than from what this code meant to write. A start keeps the share as the only mount, dropping the node's harness tools that an earlier runner recorded.
    #[test]
    fn a_created_machine_is_recorded_as_its_spec_says() {
        let home = Home::new("create");
        let share = home.path.join("share");
        let tree = home.path.join("images/quay.io_x_vm_1/rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();

        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();

        let record = smolvm
            .db
            .get_vm("m1")
            .unwrap()
            .expect("the machine was recorded");
        assert_eq!(
            record.image.as_deref(),
            Some(format!("local-dir:{}", tree.canonicalize().unwrap().display()).as_str()),
            "an unpacked tree must be booted in place, not staged into a copy"
        );
        assert_eq!(
            (record.cpus, record.mem, record.storage_gb),
            (2, 2048, Some(20))
        );
        assert_eq!(record.ports, vec![(32000, GUEST_AGENT_PORT)]);
        assert_eq!(record.user.as_deref(), Some(USER));
        assert_eq!(record.workdir.as_deref(), Some("/app"));
        assert_eq!(record.cmd, vec!["/entry"]);
        assert_eq!(
            record.env,
            vec![
                ("PATH".to_string(), "/usr/bin".to_string()),
                ("TOKEN".to_string(), "hunter22".to_string()),
            ]
        );
        assert_eq!(record.allowed_cidrs, Some(vec!["10.96.0.7/32".to_string()]));
        assert!(record.network);
        assert_eq!(record.network_backend, Some(NetworkBackend::VirtioNet));
        assert_eq!(
            record.mounts,
            vec![(
                share.canonicalize().unwrap().to_string_lossy().into_owned(),
                SHARE_PATH.to_string(),
                true
            )]
        );
        assert!(!record.ephemeral, "a machine must survive a stop");
        assert_eq!(smolvm.state("m1").unwrap(), State::Stopped);
        use std::os::unix::fs::PermissionsExt;
        write_launch(&record).unwrap();
        let launch = share.join(crate::guest::LAUNCH_FILE);
        assert_eq!(
            serde_json::from_slice::<crate::guest::Launch>(&fs::read(&launch).unwrap()).unwrap(),
            crate::guest::Launch {
                command: vec!["/entry".into()],
                env: record.env.clone(),
                workdir: Some("/app".into()),
            },
            "platform-init runs what the record says, and only that"
        );
        assert_eq!(
            fs::metadata(&launch).unwrap().permissions().mode() & 0o777,
            0o600
        );
        let mut legacy = record.clone();
        legacy.cmd.insert(0, crate::guest::INIT_PATH.into());
        write_launch(&legacy).unwrap();
        assert_eq!(
            serde_json::from_slice::<crate::guest::Launch>(&fs::read(&launch).unwrap())
                .unwrap()
                .command,
            vec!["/entry".to_string()],
            "a record an older runner wrote names platform-init first, which is the init itself now"
        );

        let entry = home.path.join("images/quay.io_x_vm_1");
        fs::write(entry.join(crate::share::UNPACKED_AS_FILE), b"501 20\n").unwrap();
        write_boot_unpacked_as(&record).unwrap();
        assert_eq!(
            fs::read_to_string(share.join(crate::share::UNPACKED_AS_FILE)).unwrap(),
            "501 20\n",
            "a start must hand platform-init the record of an unprivileged unpack"
        );
        fs::remove_file(entry.join(crate::share::UNPACKED_AS_FILE)).unwrap();
        write_boot_unpacked_as(&record).unwrap();
        assert!(
            !share.join(crate::share::UNPACKED_AS_FILE).exists(),
            "a tree without the stager's record must not keep the last boot's"
        );

        assert_eq!(
            (record.dns, record.dns_filter_hosts),
            (Some(GUEST_DNS_SINK), Some(Vec::new())),
            "with no resolver named, the gateway relays guest DNS past the allowlist, so it must answer every query itself"
        );

        smolvm
            .db
            .update_vm("m1", |r| {
                r.mounts.push((
                    "/var/lib/platform/tools".into(),
                    "/usr/share/mise".into(),
                    true,
                ))
            })
            .unwrap();
        let _ = smolvm.start("m1", 1024, 1024, None, None);
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().mem,
            1024,
            "a start boots the RAM it is given, not the size the record held"
        );
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().mounts,
            record.mounts,
            "a start must drop the node's tools an earlier runner mounted, keeping the share alone"
        );
        assert_eq!(
            fs::read_to_string(share.join(crate::share::IMAGE_FILE)).unwrap(),
            format!(
                "{}\n",
                image_identity(
                    record.image.as_deref().unwrap(),
                    recorded_image_env(record.image.as_deref(), None, None)
                        .unwrap()
                        .as_deref()
                )
                .unwrap()
            ),
            "a start must name the image it boots to platform-init"
        );
    }

    // TEST_SCENARIO: platform-init keeps a machine's root while the image line stays the same, so the line must change whenever the image does. A registry reference is its own name. A cached tree keeps its path when a tag such as platform-default:latest is staged again, but the new tree is a new directory renamed over the old one, and its inode tells them apart.
    #[test]
    fn an_image_staged_again_under_its_name_is_a_new_image() {
        assert_eq!(
            image_identity("quay.io/x/vm:1", None).unwrap(),
            "quay.io/x/vm:1"
        );
        let dir = crate::testdir::TempDir::new("identity");
        let tree = dir.path().join("rootfs");
        fs::create_dir(&tree).unwrap();
        let image = format!("local-dir:{}", tree.display());
        let first = image_identity(&image, None).unwrap();
        assert!(first.starts_with(&format!("{image} ")), "{first}");
        assert_eq!(
            image_identity(&image, None).unwrap(),
            first,
            "an unchanged tree is the same image"
        );

        let staged = dir.path().join("rootfs.new");
        fs::create_dir(&staged).unwrap();
        fs::rename(&staged, &tree).unwrap();
        assert_ne!(image_identity(&image, None).unwrap(), first);
    }

    // TEST_SCENARIO: an image that declares its root generation is named by that key alone, so the next image of the same key keeps the machine's root. Any other key starts an empty one: a bumped key, an image that extends the default one and appends its segment, and the old integer generation, whose roots hold the boot's writes. An empty key declares nothing, and the image is named exactly, as one with no declaration is.
    #[test]
    fn images_of_one_root_generation_share_a_root() {
        let gen = |key: &str| {
            vec![
                format!("{ROOT_GENERATION_ENV}={key}"),
                "PATH=/usr/bin".to_string(),
            ]
        };
        let one = image_identity("quay.io/x/default:1", Some(&gen("default-1"))).unwrap();
        assert_eq!(one, "root-generation default-1");
        assert_eq!(
            one,
            image_identity("quay.io/x/default:2", Some(&gen("default-1"))).unwrap()
        );
        for other in [
            image_identity("quay.io/x/default:3", Some(&gen("default-2"))).unwrap(),
            image_identity("quay.io/x/gepa:1", Some(&gen("default-1/gepa-1"))).unwrap(),
            image_identity(
                "quay.io/x/default:1",
                Some(&["PLATFORM_ROOT_COMPAT=1".to_string()]),
            )
            .unwrap(),
        ] {
            assert_ne!(one, other);
        }
        assert_eq!(
            image_identity("quay.io/x/custom:1", Some(&gen(""))).unwrap(),
            "quay.io/x/custom:1"
        );
        assert_eq!(
            image_identity("quay.io/x/custom:1", Some(&["PATH=/usr/bin".to_string()])).unwrap(),
            "quay.io/x/custom:1"
        );
    }

    // TEST_SCENARIO: a wake names the machine's root generation from the launch record beside the image's tree. A record the runner cannot read or parse must fail the start before the share is written: naming the image without its generation would make platform-init clear the kept root. Once the record reads again, the next start names the same generation, so the root is kept. A tree with no record is named exactly, as before. A tree the runner cannot stat for a reason other than its absence fails the same way, since its name without its inode is another image, and it is not reported absent either, since an absent tree has the wake resolve the tag again.
    #[test]
    fn a_start_that_cannot_read_the_images_generation_names_nothing() {
        let home = Home::new("unreadable-launch");
        let share = home.path.join("share");
        let entry = home.path.join("images/quay.io_x_default_1");
        let tree = entry.join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        let launch_file = entry.join(crate::launch::LAUNCH_FILE);
        let declared = format!(r#"{{"env":["{ROOT_GENERATION_ENV}=default-1"]}}"#);
        fs::write(&launch_file, &declared).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let named = share.join(crate::share::IMAGE_FILE);
        let _ = smolvm.start("m1", 1024, 1024, None, None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n"
        );

        fs::write(&launch_file, b"{not json").unwrap();
        let unparsable = format!(
            "{:#}",
            smolvm.start("m1", 1024, 1024, None, None).unwrap_err()
        );
        fs::remove_file(&launch_file).unwrap();
        fs::create_dir(&launch_file).unwrap();
        let unreadable = format!(
            "{:#}",
            smolvm.start("m1", 1024, 1024, None, None).unwrap_err()
        );
        for err in [unparsable, unreadable] {
            assert!(err.contains("launch record"), "{err}");
            assert_eq!(
                fs::read_to_string(&named).unwrap(),
                "root-generation default-1\n",
                "a start that cannot read the generation must leave the share as it was"
            );
        }

        fs::remove_dir(&launch_file).unwrap();
        fs::write(&launch_file, &declared).unwrap();
        fs::remove_file(&named).unwrap();
        if let Err(e) = smolvm.start("m1", 1024, 1024, None, None) {
            assert!(!format!("{e:#}").contains("launch record"), "{e:#}");
        }
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n",
            "once the record reads again, the kept root is named as before"
        );

        fs::remove_file(&launch_file).unwrap();
        let _ = smolvm.start("m1", 1024, 1024, None, None);
        let image = smolvm.record("m1").unwrap().unwrap().image.unwrap();
        let exact = fs::read_to_string(&named).unwrap();
        assert!(exact.starts_with(&format!("{image} ")), "{exact}");
        assert_eq!(
            exact,
            format!("{}\n", image_identity(&image, None).unwrap())
        );

        let file = home.path.join("file");
        fs::write(&file, b"").unwrap();
        let unstatable = format!("local-dir:{}", file.join("rootfs").display());
        assert!(image_identity(&unstatable, None).is_err());
        let missing = format!("local-dir:{}", home.path.join("gone").display());
        assert!(
            image_identity(&missing, None).is_err(),
            "a tree the start cannot find must fail it, never be named by its path alone"
        );

        let aside = home.path.join("aside");
        fs::rename(&entry, &aside).unwrap();
        fs::write(&entry, b"").unwrap();
        assert!(
            smolvm.image_tree("m1").is_err(),
            "a tree that cannot be looked up must not read as gone"
        );
        fs::remove_file(&entry).unwrap();
        assert!(matches!(
            smolvm.image_tree("m1").unwrap(),
            Some(ImageTree::Gone)
        ));
        fs::rename(&aside, &entry).unwrap();
        assert!(matches!(
            smolvm.image_tree("m1").unwrap(),
            Some(ImageTree::Whole(_))
        ));
    }

    // TEST_SCENARIO: a tree the image cache stages under a digest always has a launch record beside it, and that record is the entry's own mark of being complete. An eviction renames the whole entry away, record and all, so a start that finds the entry gone names nothing: the machine's kept root stays as it was and the wake is retried. Once the entry is back, the next start writes the generation again, and nothing is cleared.
    #[test]
    fn a_start_on_a_cached_entry_evicted_under_it_keeps_the_kept_root() {
        let home = Home::new("evicted-entry");
        let images = home.path.join("images");
        let share = home.path.join("share");
        let entry = images.join(format!("sha256_{}", "a".repeat(64)));
        let tree = entry.join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        let declared = format!(r#"{{"env":["{ROOT_GENERATION_ENV}=default-1"]}}"#);
        fs::write(entry.join(crate::launch::LAUNCH_FILE), &declared).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images.clone()).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let digest = format!("sha256:{}", "a".repeat(64));
        let named = share.join(crate::share::IMAGE_FILE);
        let _ = smolvm.start("m1", 1024, 1024, Some(&digest), None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n"
        );

        let aside = images.join(".unpack-evicted");
        fs::rename(&entry, &aside).unwrap();
        let evicted = smolvm.start("m1", 1024, 1024, Some(&digest), None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n",
            "a start whose entry was evicted under it must not name another image"
        );
        let evicted = format!("{:#}", evicted.unwrap_err());
        assert!(evicted.contains("launch record"), "{evicted}");

        fs::rename(&aside, &entry).unwrap();
        fs::remove_file(&named).unwrap();
        let _ = smolvm.start("m1", 1024, 1024, Some(&digest), None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n",
            "the entry whose record is back writes the generation the machine kept"
        );
    }

    // TEST_SCENARIO: the cache's directory can be moved under a sleeping machine, and the record then names a tree under the old root. A tree shaped like an entry that is not under the runner's cache root and has lost its launch record is still not named by its path, which platform-init reads as another image: the start stops and the machine keeps the generation its share names, rather than booting a tree the cache no longer holds or names.
    #[test]
    fn a_start_on_an_entry_the_moved_cache_left_behind_keeps_the_kept_root() {
        let home = Home::new("moved-entry");
        let images = home.path.join("images");
        let share = home.path.join("share");
        let old = home.path.join("images-old");
        let entry = old.join(format!("sha256_{}", "a".repeat(64)));
        let tree = entry.join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        let declared = format!(r#"{{"env":["{ROOT_GENERATION_ENV}=default-1"]}}"#);
        let launch_file = entry.join(crate::launch::LAUNCH_FILE);
        fs::write(&launch_file, &declared).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let digest = format!("sha256:{}", "a".repeat(64));
        let named = share.join(crate::share::IMAGE_FILE);
        let _ = smolvm.start("m1", 1024, 1024, Some(&digest), None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n"
        );

        fs::remove_file(&launch_file).unwrap();
        let left = smolvm.start("m1", 1024, 1024, Some(&digest), None);
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n",
            "a start on an entry the moved cache left behind must not name another image"
        );
        let left = format!("{:#}", left.unwrap_err());
        assert!(left.contains("launch record"), "{left}");
    }

    // TEST_SCENARIO: when only the `rootfs` of a cache entry is bind-mounted under an alias path whose parent has no `launch.json`, `start` reads the launch record from the verified cache entry directory passed to it while keeping the machine's alias path for the VMM and the path-based root marker.
    #[test]
    fn a_start_reads_the_verified_cache_entrys_record_while_keeping_the_machines_path() {
        let home = Home::new("verified-record-dir");
        let images = home.path.join("images");
        let share = home.path.join("share");
        let digest = format!("sha256:{}", "a".repeat(64));
        let entry = images.join(format!("sha256_{}", "a".repeat(64)));
        let alias = home
            .path
            .join("alias")
            .join(format!("sha256_{}", "a".repeat(64)))
            .join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(entry.join("rootfs")).unwrap();
        fs::create_dir_all(&alias).unwrap();
        let launch_file = entry.join(crate::launch::LAUNCH_FILE);
        fs::write(&launch_file, r#"{"env":[]}"#).unwrap();

        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: alias.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let named = share.join(crate::share::IMAGE_FILE);
        let _ = smolvm.start("m1", 1024, 1024, Some(&digest), Some(&entry));
        let marker = fs::read_to_string(&named)
            .expect("start did not write the root marker from the verified cache entry");
        assert!(
            marker.starts_with(&format!(
                "local-dir:{} ",
                alias.canonicalize().unwrap().display()
            )),
            "start did not keep the machine's alias path for the root marker: {marker}"
        );

        fs::write(
            &launch_file,
            format!(r#"{{"env":["{ROOT_GENERATION_ENV}=default-1"]}}"#),
        )
        .unwrap();
        let _ = smolvm.start("m1", 1024, 1024, Some(&digest), Some(&entry));
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            "root-generation default-1\n",
            "start did not read the generation from the verified cache entry's launch record"
        );
    }

    // TEST_SCENARIO: the launch record is what makes a cache entry whole, and an entry without one is refused rather than booted. A record that cannot be read or parsed is not an entry without one: it is an error naming the record, so the wake says why instead of reporting the entry incomplete. A tree that is not shaped like an entry owes no record at all, and is whole as it always was.
    #[test]
    fn an_entry_without_its_record_is_incomplete_and_one_it_cannot_read_stops_the_wake() {
        let home = Home::new("incomplete-entry");
        let images = home.path.join("images");
        let share = home.path.join("share");
        let entry = images.join(format!("sha256_{}", "a".repeat(64)));
        let tree = entry.join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        let launch_file = entry.join(crate::launch::LAUNCH_FILE);
        fs::write(&launch_file, r#"{"env":[]}"#).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let image = smolvm.record("m1").unwrap().unwrap().image.unwrap();
        let Some(ImageTree::Whole(named)) = smolvm.image_tree("m1").unwrap() else {
            panic!("a whole entry must read as the tree the record names");
        };
        assert_eq!(
            named,
            PathBuf::from(image.trim_start_matches("local-dir:")),
            "the entry's tree is the one the record boots"
        );

        fs::remove_file(&launch_file).unwrap();
        assert!(
            matches!(
                smolvm.image_tree("m1").unwrap(),
                Some(ImageTree::Incomplete { .. })
            ),
            "an entry without its launch record must be refused"
        );

        fs::write(&launch_file, b"{not json").unwrap();
        let unparsable = match smolvm.image_tree("m1").map_err(|e| format!("{e:#}")) {
            Err(error) => error,
            Ok(_) => panic!("a record that cannot be parsed did not fail"),
        };
        fs::remove_file(&launch_file).unwrap();
        fs::create_dir(&launch_file).unwrap();
        let unreadable = match smolvm.image_tree("m1").map_err(|e| format!("{e:#}")) {
            Err(error) => error,
            Ok(_) => panic!("a record that cannot be read did not fail"),
        };
        fs::remove_dir(&launch_file).unwrap();
        for error in [unparsable, unreadable] {
            assert!(
                error.contains("launch record"),
                "a record that cannot be read is a disk that failed, named with the record: {error}"
            );
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the line a staged tree that declares no root generation is named by, worked out from the filesystem here rather than from the function under test: its image, and the inode and mtime of the tree a start maps it to.
    fn staged_marker(image: &str) -> String {
        use std::os::unix::fs::MetadataExt;
        let tree = Path::new(image.trim_start_matches("local-dir:"));
        let found = fs::metadata(tree).unwrap();
        format!(
            "{image} {} {}.{:09}\n",
            found.ino(),
            found.mtime(),
            found.mtime_nsec()
        )
    }

    // TEST_SCENARIO: only a tree under the cache root is the cache's entry, and no file or directory name says otherwise. A machine can boot a staged tree beside a build tool's own `origin.json`, under a directory named like an entry, outside the cache root: it is whole, and it is named by its own launch record — the root generation it declares, or its path and inode when it declares none.
    #[test]
    fn a_staged_tree_under_a_digests_name_is_named_as_before() {
        let home = Home::new("digest-shaped-staged");
        let share = home.path.join("share");
        let staged = home.path.join(format!("build/sha256_{}", "a".repeat(64)));
        let tree = staged.join("unpacked");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        fs::write(staged.join("origin.json"), r#"{"built":"here"}"#).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        assert!(
            matches!(smolvm.image_tree("m1").unwrap(), Some(ImageTree::Whole(_))),
            "a tree outside the cache root is whole without a launch record"
        );
        let _ = smolvm.start("m1", 1024, 1024, None, None);
        let named = share.join(crate::share::IMAGE_FILE);
        let image = smolvm.record("m1").unwrap().unwrap().image.unwrap();
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            staged_marker(&image),
            "a staged tree is named by its path and inode, whatever the directory above it is called"
        );
    }

    // TEST_SCENARIO: a staged tree can stage a `rootfs` that links to a digest-shaped target, and smolvm records the target's canonical path. The machine recorded no digest, so that tree is not a cache entry, and the start reads the launch record beside the tree it boots — the target — not the one beside the link: the link declares a root generation the boot does not take, so the tree is named by its path and inode, and the start is not refused for a record no cache wrote beside the target.
    #[test]
    fn a_staged_tree_linking_to_a_digests_name_is_named_as_before() {
        let home = Home::new("staged-link");
        let images = home.path.join("images");
        let share = home.path.join("share");
        let target = home
            .path
            .join(format!("build/sha256_{}/rootfs", "a".repeat(64)));
        let staged = images.join("quay.io_x_vm_1");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&target).unwrap();
        fs::create_dir_all(&staged).unwrap();
        fs::write(
            staged.join(crate::launch::LAUNCH_FILE),
            format!(r#"{{"env":["{ROOT_GENERATION_ENV}=staged-link"]}}"#),
        )
        .unwrap();
        std::os::unix::fs::symlink(&target, staged.join(crate::imagecache::ROOTFS_DIR)).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images).unwrap();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: staged.join(crate::imagecache::ROOTFS_DIR).to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch(),
                },
            )
            .unwrap();
        let named = share.join(crate::share::IMAGE_FILE);
        let _ = smolvm.start("m1", 1024, 1024, None, None);
        let image = smolvm.record("m1").unwrap().unwrap().image.unwrap();
        assert_eq!(
            fs::read_to_string(&named).unwrap(),
            staged_marker(&image),
            "a staged tree is named by the record beside the tree it boots, and the generation declared beside the link is not read"
        );
    }

    // TEST_SCENARIO: a runner outside the cluster reaches the machine's gateway on its own loopback. Allowing the gateway address would open every loopback port, so the record denies every range and the VMM is told the one port it maps; an update that drops the port drops the mapping too, and the machine is back on its allowlist.
    #[test]
    fn a_gateway_on_the_hosts_loopback_is_the_machines_only_egress() {
        let home = Home::new("loopback");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let looped = MachineSpec {
            allow_cidrs: Vec::new(),
            gateway_host_port: 30100,
            ..spec()
        };
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &looped,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        let port_file = vm_data_dir("m1").join(crate::runtime::GATEWAY_HOST_PORT_FILE);
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().allowed_cidrs,
            Some(Vec::new())
        );
        assert_eq!(fs::read_to_string(&port_file).unwrap(), "30100");

        let back = MachineSpec {
            gateway_host_port: 0,
            ..spec()
        };
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &back,
                    applied: Some(&looped),
                    image: None,
                },
            )
            .unwrap();
        assert!(!port_file.exists());
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().allowed_cidrs,
            Some(vec!["10.96.0.7/32".to_string()])
        );
    }

    // TEST_SCENARIO: the runner nests guests only on a node whose KVM module allows it. kvm_intel reports `Y`, kvm_amd `1`, and either is enough; `N`, `0` or no KVM module at all means no nesting, so a node that cannot nest boots its machines as before.
    #[test]
    fn nesting_follows_the_nodes_kvm_module() {
        let dir = crate::testdir::TempDir::new("sys");
        let param = |module: &str, value: &str| {
            let params = dir.path().join("module").join(module).join("parameters");
            fs::create_dir_all(&params).unwrap();
            fs::write(params.join("nested"), value).unwrap();
        };
        assert!(!host_nests(dir.path()));
        param("kvm_intel", "N\n");
        assert!(!host_nests(dir.path()));
        param("kvm_amd", "0\n");
        assert!(!host_nests(dir.path()));
        param("kvm_amd", "1\n");
        assert!(host_nests(dir.path()));
        param("kvm_amd", "0\n");
        param("kvm_intel", "Y\n");
        assert!(host_nests(dir.path()));
    }

    fn nested(smolvm: &Smolvm, id: &str) -> Option<bool> {
        smolvm.record(id).unwrap().unwrap().nested_virt
    }

    // TEST_SCENARIO: nesting is per machine. Two machines share a runner that nests, and only the one whose spec asks for it is recorded to boot with the node's virtualization extensions; an update that stops asking takes them away and one that asks again gives them back. A start keeps what the record holds only while the runner still nests, so a runner the install stops letting nest never boots a guest with them, whatever its spec asked.
    #[test]
    fn only_the_machine_that_asks_nests_and_only_while_the_runner_does() {
        let home = Home::new("nested");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let mut smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        smolvm.nested = true;
        let plain = MachineSpec {
            gateway_host_port: 30100,
            ..spec()
        };
        let nesting = MachineSpec {
            nested_virtualization: true,
            ..plain.clone()
        };
        let launch = launch();
        for (id, spec, port) in [("m1", &nesting, 32000), ("m2", &plain, 32001)] {
            smolvm
                .create(
                    id,
                    &Machine {
                        spec,
                        image: "quay.io/x/vm:1",
                        host_port: port,
                        share: &share,
                        launch: &launch,
                    },
                )
                .unwrap();
        }
        assert_eq!(nested(&smolvm, "m1"), Some(true));
        assert_eq!(nested(&smolvm, "m2"), Some(false));

        for (desired, applied, want) in [(&plain, &nesting, false), (&nesting, &plain, true)] {
            smolvm
                .update(
                    "m1",
                    &Update {
                        desired,
                        applied: Some(applied),
                        image: None,
                    },
                )
                .unwrap();
            assert_eq!(nested(&smolvm, "m1"), Some(want));
        }

        let _ = smolvm.start("m1", 2048, 2048, None, None);
        assert_eq!(nested(&smolvm, "m1"), Some(true));
        smolvm.nested = false;
        let _ = smolvm.start("m1", 2048, 2048, None, None);
        assert_eq!(nested(&smolvm, "m1"), Some(false));
        assert!(!smolvm.nests());
    }

    // TEST_SCENARIO: a record whose allowlist is gone, by an edit or a migration outside the runner, would boot with no egress filter at all, so its start is refused before anything boots.
    #[test]
    fn a_record_without_an_allowlist_never_boots() {
        let home = Home::new("open");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec(),
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        smolvm
            .db
            .update_vm("m1", |r| r.allowed_cidrs = None)
            .unwrap();

        let err = smolvm.start("m1", 2048, 2048, None, None).unwrap_err();

        assert!(
            format!("{err:#}").contains("no egress allowlist"),
            "{err:#}"
        );
    }

    // TEST_SCENARIO: a machine recorded by an earlier runner carries smolvm's default resolver and no name list, so its gateway would relay the guest's DNS to a real resolver — on a Mac, the one on its own loopback. Its next start pins the sink and the empty list before anything boots, even when, as here, the boot itself then fails, and the policy smolvm builds from that record, a gateway-port machine's included, forwards no name at all.
    #[test]
    fn every_start_without_a_resolver_resolves_no_guest_name() {
        let home = Home::new("dns");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = MachineSpec {
            gateway_host_port: 30100,
            ..spec()
        };
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        smolvm
            .db
            .update_vm("m1", |r| {
                r.dns = None;
                r.dns_filter_hosts = None;
            })
            .unwrap();

        let _ = smolvm.start("m1", 2048, 2048, None, None);

        let record = smolvm.record("m1").unwrap().unwrap();
        assert_eq!(record.dns, Some(GUEST_DNS_SINK));
        let egress = smolvm_network::EgressPolicy::new(
            record.allowed_cidrs.as_deref(),
            record.dns_filter_hosts.as_deref(),
        );
        assert!(egress.dns_filter_active());
        assert!(!egress.hostname_allowed("github.com"));
    }

    // TEST_SCENARIO: a machine in the cluster relays guest DNS to its paired gateway's resolver, which answers every name with the gateway's address and forwards nothing. The record names that resolver from create with no name filter, so the gateway forwards every query to it; a start keeps both rather than pinning the sink over them, an update that stops naming one puts the sink and its empty name list back, one that names it again takes that list away, and a resolver that is not an address is refused instead of silently relaying nowhere.
    #[test]
    fn guest_dns_goes_to_the_resolver_the_spec_names() {
        let home = Home::new("resolver");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let named = MachineSpec {
            guest_resolver: "10.96.0.7".into(),
            ..spec()
        };
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &named,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        let relayed = (Some(std::net::Ipv4Addr::new(10, 96, 0, 7)), None);
        let dns = |smolvm: &Smolvm| {
            let record = smolvm.record("m1").unwrap().unwrap();
            (record.dns, record.dns_filter_hosts)
        };
        assert_eq!(dns(&smolvm), relayed);

        let _ = smolvm.start("m1", 2048, 2048, None, None);
        assert_eq!(dns(&smolvm), relayed);

        let unnamed = spec();
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &unnamed,
                    applied: Some(&named),
                    image: None,
                },
            )
            .unwrap();
        assert_eq!(dns(&smolvm), (Some(GUEST_DNS_SINK), Some(Vec::new())));

        smolvm
            .update(
                "m1",
                &Update {
                    desired: &named,
                    applied: Some(&unnamed),
                    image: None,
                },
            )
            .unwrap();
        assert_eq!(dns(&smolvm), relayed);

        let garbled = MachineSpec {
            guest_resolver: "gateway.example".into(),
            ..spec()
        };
        assert!(smolvm
            .update(
                "m1",
                &Update {
                    desired: &garbled,
                    applied: Some(&named),
                    image: None,
                },
            )
            .is_err());
    }

    // TEST_SCENARIO: an update that carries a new image reads no record of the image it replaces: the record beside the old tree belongs to another image, and a read of it that stalls would hold the new image back for nothing. The old env is read only where the image stays, and the new image's workload is what the record gets.
    #[test]
    fn an_update_to_a_new_image_reads_no_record_of_the_old_one() {
        let home = Home::new("update-past-record");
        let share = home.path.join("share");
        let images = home.path.join("images");
        let entry = images.join(format!("sha256_{}", "a".repeat(64)));
        let tree = entry.join("rootfs");
        let next = images
            .join(format!("sha256_{}", "b".repeat(64)))
            .join("rootfs");
        fs::create_dir_all(&share).unwrap();
        fs::create_dir_all(&tree).unwrap();
        fs::create_dir_all(&next).unwrap();
        let stall = entry.join(crate::launch::LAUNCH_FILE);
        fs::write(&stall, r#"{"env":["OLD=1"]}"#).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, images).unwrap();
        let applied = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &applied,
                    image: tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();

        fs::remove_file(&stall).unwrap();
        assert!(
            std::process::Command::new("mkfifo")
                .arg(&stall)
                .status()
                .unwrap()
                .success(),
            "the tests need mkfifo"
        );

        let (done, waited) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut desired = spec();
            desired.cpus = 4;
            let _ = done.send(smolvm.update(
                "m1",
                &Update {
                    desired: &desired,
                    applied: Some(&applied),
                    image: Some((next.to_str().unwrap(), &launch)),
                },
            ));
        });
        assert!(
            waited
                .recv_timeout(Duration::from_secs(10))
                .is_ok_and(|updated| updated.is_ok()),
            "the update waited on a record of the image it replaces"
        );
    }

    // TEST_SCENARIO: a storage disk of smolvm's default size would otherwise be a qcow2 overlay over the template in the runner image, named by its path there — a runner upgrade that ships another template would change the bytes under that agent's home. The create leaves a raw disk behind instead, which smolvm then boots as it is.
    #[test]
    fn a_default_sized_disk_is_raw_and_depends_on_no_template() {
        let home = Home::new("raw");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();

        let disk = storage_disk_path("m1");
        assert!(disk.exists(), "no raw disk was made");
        assert_eq!(fs::metadata(&disk).unwrap().len(), 20 << 30);
        assert!(!vm_data_dir("m1").join("storage.qcow2").exists());
    }

    // TEST_SCENARIO: smolvm formats a storage disk that lacks its format marker, by copying its template over it or by running mkfs.ext4 on it, and either erases the home the disk holds; a start of an earlier runner image runs that format on every start. This runner's create writes the marker, so two machines whose markers went missing are prepared here, one whose disk carries only an ext4 signature at the offsets holds_filesystem probes — its primary btrfs magic cleared, so it reads as a legacy ext4 disk there — and one whose disk the create made btrfs: the runner must put the markers back before an earlier image's format runs, so that format leaves the agent's home on the ext4 disk, and leaves the btrfs disk btrfs.
    #[test]
    fn a_start_never_copies_the_template_over_a_disk_that_holds_a_filesystem() {
        use std::os::unix::fs::FileExt;
        let home = Home::new("keep-disk");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let ext4 = |path: &std::path::Path, payload: &[u8]| {
            let file = fs::OpenOptions::new()
                .create(true)
                .write(true)
                .truncate(false)
                .open(path)
                .unwrap();
            file.write_all_at(&[0x53, 0xEF], 1024 + 56).unwrap();
            file.write_all_at(payload, 1 << 20).unwrap();
        };
        let payload = |path: &std::path::Path| {
            let mut read = [0; 8];
            fs::File::open(path)
                .unwrap()
                .read_exact_at(&mut read, 1 << 20)
                .unwrap();
            read
        };
        fs::create_dir_all(home.path.join(".smolvm")).unwrap();
        ext4(
            &home.path.join(".smolvm/storage-template.ext4"),
            b"TEMPLATE",
        );
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();
        for id in ["used", "fresh"] {
            smolvm
                .create(
                    id,
                    &Machine {
                        spec: &spec,
                        image: "quay.io/x/vm:1",
                        host_port: 32000,
                        share: &share,
                        launch: &launch,
                    },
                )
                .unwrap();
        }
        ext4(&storage_disk_path("used"), b"HOMEDATA");
        fs::OpenOptions::new()
            .write(true)
            .open(storage_disk_path("used"))
            .unwrap()
            .write_all_at(&[0; 8], 0x10040)
            .unwrap();
        let proc_root = home.path.join("proc");
        fs::create_dir_all(&proc_root).unwrap();

        for id in ["used", "fresh"] {
            let marker = storage_disk_path(id).with_extension("formatted");
            fs::remove_file(&marker).unwrap();
            clear_for_start(id, &proc_root, &vm_data_dir(id), Vec::new(), VMM_EXIT_WAIT).unwrap();
            assert!(
                marker.exists(),
                "the runner must put back the marker an earlier image's format reads"
            );
            StorageDisk::open_or_create_at(&storage_disk_path(id), 20)
                .unwrap()
                .ensure_formatted()
                .unwrap();
        }

        assert_eq!(&payload(&storage_disk_path("used")), b"HOMEDATA");
        let mut magic = [0; 8];
        fs::File::open(storage_disk_path("fresh"))
            .unwrap()
            .read_exact_at(&mut magic, 0x10040)
            .unwrap();
        assert_eq!(&magic, b"_BHRfS_M");
    }

    // UNIT_BOUNDARY_DESCRIPTION: the btrfs disk template a machine's disk is expanded from, with the directory it sits in, which the test holds so the template goes when the test does: the image is zeros but for two superblocks, so compressing it costs less than a boot.
    fn test_template() -> (tempfile::TempDir, PathBuf) {
        use std::os::unix::fs::FileExt;
        let dir = tempfile::tempdir().unwrap();
        let image = dir.path().join("template");
        let file = fs::File::create(&image).unwrap();
        file.set_len(256 << 20).unwrap();
        for at in BTRFS_SUPERBLOCKS {
            file.write_all_at(b"TEMPLATEFSIDXXXX", at + 32).unwrap();
            file.write_all_at(b"_BHRfS_M", at + 64).unwrap();
        }
        let template = dir.path().join(BTRFS_TEMPLATE);
        assert!(std::process::Command::new("zstd")
            .args(["-q", "-f", "-o"])
            .arg(&template)
            .arg(&image)
            .status()
            .expect("the tests need zstd")
            .success());
        (dir, template)
    }

    // TEST_SCENARIO: a new machine's disk is the btrfs template expanded over a sparse file at its full size, marked formatted so smolvm never copies its ext4 template over it, under a UUID of its own: both superblock copies take it, and keep the template's as the metadata UUID. A template that cannot be expanded fails the create rather than leaving a disk smolvm would format, and the next create starts again on no disk.
    #[test]
    fn a_new_disk_is_the_btrfs_template_at_its_full_size_with_its_own_uuid() {
        use std::os::unix::fs::{FileExt, MetadataExt};
        let _home = Home::new("btrfs");
        let at = |disk: &Path, offset: u64| {
            let mut read = [0; 16];
            fs::File::open(disk)
                .unwrap()
                .read_exact_at(&mut read, offset)
                .unwrap();
            read
        };

        fs::create_dir_all(vm_data_dir("m1")).unwrap();
        let (_dir, template) = test_template();
        raw_storage_disk("m1", 20, &template).unwrap();
        let disk = storage_disk_path("m1");
        assert_eq!(&at(&disk, 0x10040)[..8], b"_BHRfS_M");
        assert!(
            disk.with_extension("formatted").exists(),
            "the btrfs disk is not marked"
        );
        assert_eq!(fs::metadata(&disk).unwrap().len(), 20 << 30);
        assert!(
            fs::metadata(&disk).unwrap().blocks() * 512 < 1 << 20,
            "expanding the template filled the sparse disk"
        );
        let fsid = at(&disk, 0x10000 + 32);
        assert_ne!(
            &fsid, b"TEMPLATEFSIDXXXX",
            "the disk kept the template's UUID"
        );
        for sb in BTRFS_SUPERBLOCKS {
            assert_eq!(at(&disk, sb + 32), fsid, "the superblock copies disagree");
            assert_eq!(
                &at(&disk, sb + 571),
                b"TEMPLATEFSIDXXXX",
                "the metadata UUID is not the template's"
            );
        }

        fs::create_dir_all(vm_data_dir("m3")).unwrap();
        let (_dir, template) = test_template();
        raw_storage_disk("m3", 20, &template).unwrap();
        assert_ne!(
            at(&storage_disk_path("m3"), 0x10000 + 32),
            fsid,
            "two disks share a UUID"
        );

        fs::create_dir_all(vm_data_dir("m2")).unwrap();
        assert!(raw_storage_disk("m2", 20, Path::new("/nonexistent/template.zst")).is_err());
        assert!(
            !storage_disk_path("m2").exists(),
            "a failed format left a disk"
        );
    }

    // TEST_SCENARIO: a create whose disk cannot be made btrfs fails and leaves no machine: a record left behind would boot at its next start on a disk smolvm makes itself, from its ext4 template.
    #[test]
    fn a_create_whose_disk_cannot_be_made_leaves_no_machine() {
        let home = Home::new("no-template");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let smolvm = Smolvm::open(
            false,
            PathBuf::from("/nonexistent/template.zst"),
            home.path.join("images"),
        )
        .unwrap();
        let spec = spec();
        let launch = launch();
        let created = smolvm.create(
            "m1",
            &Machine {
                spec: &spec,
                image: "quay.io/x/vm:1",
                host_port: 32000,
                share: &share,
                launch: &launch,
            },
        );
        assert!(created.is_err());
        assert!(
            smolvm.db.get_vm("m1").unwrap().is_none(),
            "the failed create left its record"
        );
        assert!(
            !storage_disk_path("m1").exists(),
            "the failed create left a disk"
        );
    }

    // TEST_SCENARIO: the kernel refuses a superblock whose crc32c is wrong, so the checksum is the standard CRC-32C, checked against its published check value.
    #[test]
    fn the_superblock_checksum_is_crc32c() {
        assert_eq!(crc32c(b"123456789"), 0xE306_9283);
    }

    // TEST_SCENARIO: a disk the runner gave its own UUID must still be a btrfs filesystem that btrfs-progs checks clean, with the new UUID and the template's as its metadata UUID. Runs where mkfs.btrfs and btrfs are installed.
    #[test]
    fn a_disk_with_its_own_uuid_checks_clean() {
        let dir = crate::testdir::TempDir::new("btrfs-uuid");
        let image = dir.path().join("disk");
        let run = |args: &[&str]| {
            std::process::Command::new(args[0])
                .args(&args[1..])
                .output()
        };
        fs::File::create(&image)
            .unwrap()
            .set_len(256 << 20)
            .unwrap();
        let Ok(made) = run(&[
            "mkfs.btrfs",
            "-q",
            "-M",
            "-d",
            "single",
            "-m",
            "single",
            image.to_str().unwrap(),
        ]) else {
            eprintln!("skipping: no mkfs.btrfs on this host");
            return;
        };
        assert!(made.status.success(), "{made:?}");
        let uuid = |field: &str| {
            let out = run(&[
                "btrfs",
                "inspect-internal",
                "dump-super",
                image.to_str().unwrap(),
            ])
            .unwrap();
            String::from_utf8_lossy(&out.stdout)
                .lines()
                .find_map(|line| line.strip_prefix(field).map(|v| v.trim().to_string()))
                .unwrap()
        };
        let before = uuid("fsid");
        give_unique_fsid(&image).unwrap();
        assert_ne!(uuid("fsid"), before);
        assert_eq!(uuid("metadata_uuid"), before);
        let checked = run(&["btrfs", "check", "--readonly", image.to_str().unwrap()]).unwrap();
        assert!(
            checked.status.success(),
            "{}",
            String::from_utf8_lossy(&checked.stderr)
        );
    }

    // TEST_SCENARIO: an update reshapes a stopped machine in place — size, env, and a disk that grows — so the agent keeps its disk across a resize.
    #[test]
    fn an_update_reshapes_the_stopped_machine_and_keeps_its_disk() {
        let home = Home::new("update");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let applied = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &applied,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();

        let mut desired = spec();
        desired.cpus = 4;
        desired.memory_mib = 4096;
        desired.storage_gib = 30;
        desired.env = [("NEW".to_string(), "x".to_string())].into();
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &desired,
                    applied: Some(&applied),
                    image: None,
                },
            )
            .unwrap();

        let record = smolvm.db.get_vm("m1").unwrap().unwrap();
        assert_eq!(
            (record.cpus, record.mem, record.storage_gb),
            (4, 4096, Some(30))
        );
        assert_eq!(
            record.env,
            vec![
                ("NEW".to_string(), "x".to_string()),
                ("PATH".to_string(), "/usr/bin".to_string()),
            ]
        );
        assert_eq!(
            fs::metadata(storage_disk_path("m1")).unwrap().len(),
            30 << 30
        );
    }

    // TEST_SCENARIO: the disk is grown from its own size, not from the spec the runner kept: a machine whose stored spec was lost is updated with no applied spec at all, and its disk still grows to the size asked for.
    #[test]
    fn a_disk_grows_to_the_size_asked_even_with_no_applied_spec() {
        let home = Home::new("grow-unknown");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let created = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &created,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();

        let mut desired = spec();
        desired.storage_gib = 25;
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &desired,
                    applied: None,
                    image: None,
                },
            )
            .unwrap();
        assert_eq!(
            fs::metadata(storage_disk_path("m1")).unwrap().len(),
            25 << 30
        );
        assert_eq!(smolvm.record("m1").unwrap().unwrap().storage_gb, Some(25));
    }

    // TEST_SCENARIO: a failure's text reaches the Agent's status, and the env it was given holds the Agent's Secret values. Neither may appear in it.
    #[test]
    fn a_failed_create_does_not_repeat_the_agents_secrets() {
        let home = Home::new("redact");
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let mut spec = spec();
        spec.env.insert("TOKEN".into(), "hunter22".into());
        spec.cpus = 0;
        let launch = launch();
        let err = smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &home.path.join("missing"),
                    launch: &launch,
                },
            )
            .unwrap_err()
            .to_string();
        assert!(err.starts_with("smolvm machine create: "), "{err}");
        assert!(!err.contains("hunter22"), "{err}");
        assert_eq!(smolvm.state("m1").unwrap(), State::Absent);
    }

    // UNIT_BOUNDARY_DESCRIPTION: a test's stand-in VMM has exited. On a Mac the runner reaps an exited child itself, so the test's own wait finds no child, which means it is gone too.
    fn vmm_gone(vmm: &mut std::process::Child) -> bool {
        vmm.try_wait().map_or(true, |status| status.is_some())
    }

    // TEST_SCENARIO: a live VMM whose guest agent does not answer its ping is what a busy guest looks like, so it reads as running: the health prober decides whether it is restarted, after the unhealthy grace, and it keeps being counted against the runner's memory. Read as stopped, the next reconcile would start it, and the start would kill a guest that was only busy. An update that still finds such a VMM under a record that says running — a stop that did not finish — takes it down and applies, rather than leaving the machine stuck.
    #[test]
    fn a_vmm_whose_agent_does_not_answer_reads_running_and_an_update_takes_it_down() {
        let home = Home::new("zombie");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        let mut vmm = std::process::Command::new("sh")
            .args(["-c", "sleep 60; true", "_boot-vm"])
            .arg(format!("{}/", vm_data_dir("m1").display()))
            .spawn()
            .unwrap();
        let pid = i32::try_from(vmm.id()).unwrap();
        smolvm
            .db
            .update_vm("m1", |r| {
                r.state = RecordState::Running;
                r.pid = Some(pid);
                r.pid_start_time = smolvm::process::process_start_time(pid);
            })
            .unwrap();
        assert_eq!(smolvm.state("m1").unwrap(), State::Running);

        let mut desired = spec.clone();
        desired.cpus = 1;
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &desired,
                    applied: Some(&spec),
                    image: None,
                },
            )
            .unwrap();
        assert_eq!(smolvm.record("m1").unwrap().unwrap().cpus, 1);
        let deadline = std::time::Instant::now() + std::time::Duration::from_secs(20);
        while !vmm_gone(&mut vmm) {
            assert!(
                std::time::Instant::now() < deadline,
                "the dead agent's VMM was left running"
            );
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }

    // TEST_SCENARIO: smolvm refuses to stop a running guest that does not confirm its disks are quiesced, and leaves its VMM up. A stop the controller asked for must still end the machine, so the runner powers that VMM off and the machine reads stopped. Here the guest agent never answers at all.
    #[test]
    fn a_guest_that_does_not_confirm_its_stop_is_powered_off() {
        let home = Home::new("unconfirmed");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        let mut vmm = std::process::Command::new("sh")
            .args(["-c", "sleep 60; true", "_boot-vm"])
            .arg(format!("{}/", vm_data_dir("m1").display()))
            .spawn()
            .unwrap();
        let pid = i32::try_from(vmm.id()).unwrap();
        smolvm
            .db
            .update_vm("m1", |r| {
                r.state = RecordState::Running;
                r.pid = Some(pid);
                r.pid_start_time = smolvm::process::process_start_time(pid);
            })
            .unwrap();
        let started = smolvm::process::process_start_time(pid).unwrap();
        fs::write(
            vm_data_dir("m1").join("agent.pid"),
            format!("{pid}\n{started}\n"),
        )
        .unwrap();
        assert!(
            smolvm.runtime.stop_machine("m1").is_err(),
            "smolvm stopped a guest that never confirmed, so this fallback is not needed"
        );
        assert!(vmm.try_wait().unwrap().is_none());

        smolvm.stop("m1").unwrap();
        assert!(
            vmm_gone(&mut vmm),
            "the unconfirmed guest's VMM was left running"
        );
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().actual_state(),
            RecordState::Stopped
        );
    }

    // TEST_SCENARIO: a delete is asked of every runner for an agent's name, and all but one never had that machine. Deleting nothing must succeed, and deleting a machine must leave it absent with its directory gone.
    #[test]
    fn a_delete_removes_the_machine_and_deleting_nothing_succeeds() {
        let home = Home::new("delete");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        smolvm.delete("never-created").unwrap();

        let spec = spec();
        let launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &spec,
                    image: "quay.io/x/vm:1",
                    host_port: 32000,
                    share: &share,
                    launch: &launch,
                },
            )
            .unwrap();
        smolvm.delete("m1").unwrap();
        assert_eq!(smolvm.state("m1").unwrap(), State::Absent);
        assert!(!vm_data_dir("m1").exists());
    }

    // TEST_SCENARIO: a delete was cut short after smolvm forgot the machine and before its directory went, leaving the disk with no record. The controller's retried delete must remove that disk, and a machine created again under the name must never boot on a disk such a delete left.
    #[test]
    fn a_disk_an_interrupted_delete_left_is_removed_and_never_reused() {
        let home = Home::new("leftover");
        let share = home.path.join("share");
        fs::create_dir_all(&share).unwrap();
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let spec = spec();
        let launch = launch();
        let machine = Machine {
            spec: &spec,
            image: "quay.io/x/vm:1",
            host_port: 32000,
            share: &share,
            launch: &launch,
        };
        let interrupted = |smolvm: &Smolvm| {
            smolvm.create("m1", &machine).unwrap();
            fs::write(vm_data_dir("m1").join("home-of-the-deleted"), "secret").unwrap();
            smolvm.db.remove_vm("m1").unwrap();
            assert_eq!(smolvm.state("m1").unwrap(), State::Absent);
        };

        interrupted(&smolvm);
        smolvm.delete("m1").unwrap();
        assert!(!vm_data_dir("m1").exists());

        interrupted(&smolvm);
        smolvm.create("m1", &machine).unwrap();
        assert!(!vm_data_dir("m1").join("home-of-the-deleted").exists());
        assert!(storage_disk_path("m1").exists());
    }

    // TEST_SCENARIO: a new image and a new allowlist are applied to the same machine. smolvm reads the image, the command it launches, its workdir, env and allowlist from the record at every start, so the update rewrites those fields and nothing else: the record is the one the create wrote, the port is kept, and the storage disk holds the same bytes. The env is rebuilt from the new image's, so a variable only the old image set is gone.
    #[test]
    fn a_new_image_and_allowlist_are_written_to_the_same_machine() {
        use std::io::{Read, Write};
        let home = Home::new("in-place");
        let share = home.path.join("share");
        let old_tree = home.path.join("images/old/rootfs");
        let new_tree = home.path.join("images/new/rootfs");
        for dir in [&share, &old_tree, &new_tree] {
            fs::create_dir_all(dir).unwrap();
        }
        let (_dir, template) = test_template();
        let smolvm = Smolvm::open(false, template, home.path.join("images")).unwrap();
        let old = spec();
        let old_launch = launch();
        smolvm
            .create(
                "m1",
                &Machine {
                    spec: &old,
                    image: old_tree.to_str().unwrap(),
                    host_port: 32000,
                    share: &share,
                    launch: &old_launch,
                },
            )
            .unwrap();
        let created_at = smolvm.record("m1").unwrap().unwrap().created_at;
        fs::OpenOptions::new()
            .write(true)
            .open(storage_disk_path("m1"))
            .unwrap()
            .write_all(b"agent home")
            .unwrap();

        let mut new = spec();
        new.image = "quay.io/x/vm:2".into();
        new.allow_cidrs = vec!["10.96.0.9/32".into()];
        let new_launch = ImageLaunch {
            entrypoint: vec!["/entry2".into()],
            cmd: vec!["serve".into()],
            env: vec!["LANG=C".into()],
            working_dir: "/srv".into(),
        };
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &new,
                    applied: Some(&old),
                    image: Some((new_tree.to_str().unwrap(), &new_launch)),
                },
            )
            .unwrap();

        let record = smolvm.record("m1").unwrap().unwrap();
        assert_eq!(record.created_at, created_at, "the machine was recreated");
        assert_eq!(
            record.image.as_deref(),
            Some(format!("local-dir:{}", new_tree.canonicalize().unwrap().display()).as_str())
        );
        assert!(record.entrypoint.is_empty());
        assert_eq!(record.cmd, vec!["/entry2", "serve"]);
        assert_eq!(record.workdir.as_deref(), Some("/srv"));
        assert_eq!(
            record.env,
            vec![
                ("LANG".to_string(), "C".to_string()),
                ("TOKEN".to_string(), "hunter22".to_string()),
            ]
        );
        assert_eq!(record.allowed_cidrs, Some(vec!["10.96.0.9/32".to_string()]));
        assert_eq!(record.ports, vec![(32000, GUEST_AGENT_PORT)]);
        let mut head = [0u8; 10];
        fs::File::open(storage_disk_path("m1"))
            .unwrap()
            .read_exact(&mut head)
            .unwrap();
        assert_eq!(&head, b"agent home");

        new.allow_cidrs.clear();
        smolvm
            .update(
                "m1",
                &Update {
                    desired: &new,
                    applied: Some(&new),
                    image: None,
                },
            )
            .unwrap();
        assert_eq!(
            smolvm.record("m1").unwrap().unwrap().allowed_cidrs,
            None,
            "an update must write the allowlist a create of the same spec would"
        );
    }

    // TEST_SCENARIO: a grow reads the VMM's RAM area from the control socket's one-line answer, and asks it for whole 128 MiB units: a size that is not one boot plus whole units is rounded down, never past what admission was told, and the area's capacity caps it. A reply in any other shape fails the grow, which the server then handles as a machine that cannot grow.
    #[test]
    fn a_grow_asks_for_whole_units_within_the_area() {
        let geometry = ram_geometry(
            "OK boot_mib 2048 base 4294967296 mapped 0 plugged 0 capacity 68719476736 driver 1\n",
        )
        .unwrap();
        assert_eq!(
            geometry,
            RamGeometry {
                boot_mib: 2048,
                base: 4 << 30,
                mapped: 0,
                plugged: 0,
                capacity: 64 << 30,
                driver: true,
            }
        );
        assert_eq!(ram_to_add(&geometry, 12032), 9984 << 20);
        assert_eq!(ram_to_add(&geometry, 4096), 2048 << 20);
        assert_eq!(ram_to_add(&geometry, 2048 + 200), 128 << 20);
        assert_eq!(ram_to_add(&geometry, 1024), 0);
        assert_eq!(ram_to_add(&geometry, 200 << 10), 64 << 30);
        assert!(!ram_geometry("OK boot_mib 2048 base 4294967296 mapped 0 plugged 0 capacity 68719476736 driver 0\n").unwrap().driver);
        assert!(ram_geometry(
            "OK boot_mib 2048 base 4294967296 mapped 0 plugged 0 capacity 68719476736\n"
        )
        .is_err());
        assert!(ram_geometry("ERR EIO RAM hot-add topology is unavailable\n").is_err());
    }

    // TEST_SCENARIO: a Mac has no /proc, so a VMM's memory and CPU time are read from the kernel's task info instead: this test process holds the buffer it just touched, and the CPU it burned shows up, scaled to microseconds whatever the machine's timebase.
    #[cfg(target_os = "macos")]
    #[test]
    fn a_mac_reads_a_processs_memory_and_cpu_without_proc() {
        let no_proc = Path::new("/proc");
        let pid = i32::try_from(std::process::id()).unwrap();
        let held = vec![1u8; 64 << 20];
        let mib = resident_mib(no_proc, pid).unwrap();
        assert!(mib >= 64, "resident {mib} MiB");
        let before = cpu_usec(no_proc, pid).unwrap();
        let started = std::time::Instant::now();
        let mut spin = 0u64;
        while started.elapsed() < Duration::from_millis(200) {
            spin = std::hint::black_box(spin.wrapping_add(1));
        }
        let burned = cpu_usec(no_proc, pid).unwrap() - before;
        assert!((100_000..2_000_000).contains(&burned), "burned {burned} us");
        assert_eq!(resident_mib(no_proc, i32::MAX), None);
        drop(held);
    }

    // TEST_SCENARIO: a VMM's command name may hold spaces and parentheses, so its CPU time is read from the fields after the name's last parenthesis; and a sparse disk as large as the pool counts only what was written to it.
    #[test]
    fn a_machines_cpu_time_and_disk_share_read_as_used_not_as_sized() {
        let proc_root = crate::testdir::TempDir::new("cpu-stat");
        fs::create_dir_all(proc_root.path().join("42")).unwrap();
        fs::write(
            proc_root.path().join("42/stat"),
            "42 (vm (runner) x) S 1 2 3 4 5 6 7 8 9 10 300 200 0 0 20 0 1 0\n",
        )
        .unwrap();
        // SAFETY: sysconf only reads a configuration value.
        let hz = unsafe { libc::sysconf(libc::_SC_CLK_TCK) } as u64;
        assert_eq!(cpu_usec(proc_root.path(), 42), Some(500 * 1_000_000 / hz));
        assert_eq!(cpu_usec(proc_root.path(), 7), None);

        let dir = crate::testdir::TempDir::new("allocated");
        fs::create_dir_all(dir.path().join("sub")).unwrap();
        let disk = fs::File::create(dir.path().join("storage.raw")).unwrap();
        disk.set_len(100 << 30).unwrap();
        fs::write(dir.path().join("sub/log"), vec![1u8; 1 << 20]).unwrap();
        let used = allocated_bytes(dir.path()).unwrap();
        assert!((1 << 20..8 << 20).contains(&used), "{used}");
    }
}
