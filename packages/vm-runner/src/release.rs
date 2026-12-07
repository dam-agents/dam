use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::api::{RunnerRelease, HELD_REBOOT, HELD_UNSTAGED};

// UNIT_BOUNDARY_DESCRIPTION: a runner release is the runner and the two guest binaries it copies into every share, staged together on the node so the runner and platform-init stay one version. runtime-id names the VM runtime the release was built against: the smolvm release with its patched libkrun, crane, the btrfs disk template a machine's disk is made from, and the base image's libc. The runtime travels with the release, staged once per id beside the releases, because the runner is itself the VMM of every machine it starts and loads that runtime's libraries and guest agent. Three more files travel when the release has them: the reboot key it declares, the loader the loader above it becomes, and the manifest of every file's bytes (see REBOOT_ID, LOADER and MANIFEST).
pub const FILES: [&str; 4] = ["vm-runner", "platform-init", "platform-runc", RUNTIME_ID];
pub const RUNNER: &str = "vm-runner";
pub const RUNTIME_ID: &str = "runtime-id";

// UNIT_BOUNDARY_DESCRIPTION: the release's own loader, which is the pod's entrypoint and the one process a hand-off used to leave alone: the loader a pod runs is the one its image was built with, so a release that changed the loader alone would otherwise need a pod roll, which reboots every machine of its owner. A release carries it, and the loader that runs the release's runner becomes the release's loader first, which keeps the pid, the subreaper and every machine under it. Only a loader already in the pod's image can become one, since only it reads this file: the release that first ships such a loader declares a reboot key of its own, and that roll delivers it.
pub const LOADER: &str = "vm-runner-loader";

// UNIT_BOUNDARY_DESCRIPTION: the file an image's release carries beside its binaries, naming the sha256 of every file the release has. The image build writes it, the stager copies it with the release, and a published chart pins the digest of its bytes: that is what a loader compares the release it is about to run against. A release built before it carries none, and a loader named no digest hands such a release off as it always did.
pub const MANIFEST: &str = "manifest.json";

// UNIT_BOUNDARY_DESCRIPTION: what a release carries besides the files every release has, and which a release staged before any of them was a file of a release need not have.
const TRAVELLING: [&str; 3] = [REBOOT_ID, LOADER, MANIFEST];

// UNIT_BOUNDARY_DESCRIPTION: the directory a release is staged under, named from the image reference the controller and the stager both know it by. A reference holds characters a file name cannot, so the name is a hash of it.
pub fn key(release: &str) -> String {
    hex::encode(Sha256::digest(release.as_bytes()))[..32].to_string()
}

// UNIT_BOUNDARY_DESCRIPTION: where the runtime a release names is staged, beside the releases: one copy for every release built against it.
pub fn runtime_dir(staged: &Path, id: &str) -> PathBuf {
    staged.join(format!("runtime-{id}"))
}

// UNIT_BOUNDARY_DESCRIPTION: the runtime a release names is staged in one directory beside the releases, so the file's content is a directory name and nothing else. A release whose file holds a separator, a parent or nothing names no runtime, and the loader then holds the release as not staged rather than reading a tree outside the staged directories, which is what the loader's own join of the id would do with a path.
pub fn runtime_id(release_dir: &Path) -> Option<String> {
    let id = std::fs::read_to_string(release_dir.join(RUNTIME_ID)).ok()?;
    let id = id.trim();
    let one_name = !id.is_empty() && id != "." && id != ".." && !id.contains(['/', '\\', '\0']);
    one_name.then(|| id.to_string())
}

pub fn reboot_id(release_dir: &Path) -> Option<String> {
    std::fs::read_to_string(release_dir.join(REBOOT_ID))
        .ok()
        .map(|id| id.trim().to_string())
        .filter(|id| !id.is_empty())
}

// UNIT_BOUNDARY_DESCRIPTION: the file a release declares its reboot key in: whatever an older key cannot take in place, so a runner refuses to hand the release's machines over and the pod rolls instead, which reboots them. That is what a machine booted — the runtime, its guest kernel and platform-init, the loader that runs inside it — and not the pod's own processes, which travel in the release: the runner and the loader above it are the release's, and a hand-off takes both. A release declares the same key as the one before it when it changes none of those, and a release built before keys declares none, so nothing compares it and it is handed off as any release was. The image build writes it from this package's `reboot-id`, which the change that needs the reboot bumps, as an agent image declares its root's key.
pub const REBOOT_ID: &str = "reboot-id";

// UNIT_BOUNDARY_DESCRIPTION: which binaries and runtime the loader runs for the release the controller asks for. The pod's own image is always there; a staged one only once the stager has put it, and the runtime it names, on this node. A release built against another runtime than the pod's is taken too: machines already running stay on the runtime they booted, and only machines started after the hand-off boot the new one. `runtime` is None for the pod's own runtime.
#[derive(Debug, PartialEq, Eq)]
pub enum Choice {
    Run {
        release: String,
        dir: PathBuf,
        runtime: Option<PathBuf>,
    },
    Held {
        held: &'static str,
        message: String,
    },
}

pub struct Releases {
    pub builtin: PathBuf,
    pub builtin_runtime: PathBuf,
    pub builtin_release: String,
    pub staged: PathBuf,
}

impl Releases {
    // UNIT_BOUNDARY_DESCRIPTION: the release to run for `target`, held where it is not on this node or not the bytes `digests` names. The digests are checked before anything else about the release decides its fate: a release whose copy is not the one the controller named holds as one the stager has not reached, rather than as one that reboots its machines.
    pub fn choose(&self, target: &str, digests: &str) -> Choice {
        if target.is_empty() || target == self.builtin_release {
            return self.builtin();
        }
        let dir = self.staged.join(key(target));
        let unstaged = |what: &str| Choice::Held {
            held: HELD_UNSTAGED,
            message: format!("{what} of {target} is not staged on this node yet"),
        };
        if !dir.join(RUNNER).is_file() {
            return unstaged("the release");
        }
        let Some(id) = runtime_id(&dir) else {
            return Choice::Held {
                held: HELD_UNSTAGED,
                message: format!("{target} names no VM runtime, so nothing is staged for it"),
            };
        };
        if !digests.is_empty() {
            if let Err(e) = verify(&dir, digests) {
                return Choice::Held {
                    held: HELD_UNSTAGED,
                    message: format!("{target} is not the release the controller named: {e:#}"),
                };
            }
        }
        if let (Some(theirs), Some(ours)) = (reboot_id(&dir), reboot_id(&self.builtin)) {
            if theirs != ours {
                return Choice::Held {
                    held: HELD_REBOOT,
                    message: format!(
                        "{target} reboots the machines booted before it, and this pod's release declares another key ({ours})"
                    ),
                };
            }
        }
        if Some(&id) == runtime_id(&self.builtin).as_ref() {
            return Choice::Run {
                release: target.to_string(),
                dir,
                runtime: None,
            };
        }
        let runtime = runtime_dir(&self.staged, &id);
        if !runtime.is_dir() {
            return unstaged("the VM runtime");
        }
        Choice::Run {
            release: target.to_string(),
            dir,
            runtime: Some(runtime),
        }
    }

    pub fn builtin(&self) -> Choice {
        Choice::Run {
            release: self.builtin_release.clone(),
            dir: self.builtin.clone(),
            runtime: None,
        }
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the runner's arguments for a release and runtime. The image's entrypoint names the pod's own binaries and smolvm; a staged release runs its own binaries, from its own directory, against its own runtime.
pub fn args_for(args: &[String], moves: &[(&Path, &Path)]) -> Vec<String> {
    args.iter()
        .map(|arg| {
            moves
                .iter()
                .find_map(|(from, to)| {
                    arg.strip_prefix(&format!("{}/", from.display()))
                        .map(|rest| format!("{}/{rest}", to.display()))
                })
                .unwrap_or_else(|| arg.clone())
        })
        .collect()
}

// UNIT_BOUNDARY_DESCRIPTION: the environment the controller gives a runner pod's loader: the node's staged releases, the loader's own directory, and the reference of the release the pod's image carries. None set, the loader runs the pod's own release and nothing else. contract/loader-env.json holds the controller to these names.
pub const RELEASES_ENV: &str = "VM_RUNNER_RELEASES";
pub const BUILTIN_RELEASE_ENV: &str = "VM_RUNNER_BUILTIN_RELEASE";

// UNIT_BOUNDARY_DESCRIPTION: the loader's own directory, an emptyDir of the pod: the release the controller named over the machine API, which the runner writes and the loader reads; the status the loader writes for the runner to serve; and its copies of the staged releases it runs. A copy is what the runner runs from, because the stager may remove a release from the node while a runner still copies its platform-init into every share. The named release outlives a runner process, so a release that crashes and restarts keeps its target, but not the pod: a new pod runs its own image until the controller names the release again.
pub const LOADER_DIR_ENV: &str = "VM_RUNNER_LOADER_DIR";

pub fn status_file(loader_dir: &Path) -> PathBuf {
    loader_dir.join("status.json")
}

pub fn target_file(loader_dir: &Path) -> PathBuf {
    loader_dir.join("target")
}

// UNIT_BOUNDARY_DESCRIPTION: where the runner writes the digests the controller named with the release, one per line, for the loader to check the release against. A file of its own and not a second line of the target: a loader built before it reads the target as one name, and a name with a digest after it matches no staged directory, so the hand-off would wait out a rolling upgrade. A loader that does not know the file never reads it.
pub fn target_digest_file(loader_dir: &Path) -> PathBuf {
    loader_dir.join("target-digest")
}

// UNIT_BOUNDARY_DESCRIPTION: what a loader hands the one that replaces it, across an exec that keeps the process and loses everything it held: the loader binary this process is, by its bytes, so a release's loader is compared with the loader this pod really became and not with whatever sits where that one was staged; the release this process accepted for it to start, which it must start even where the node no longer stages it; and the release this process ran before, so a release that fails right after it takes over gives the machines back to that one rather than to the pod's image. A pod that never became another loader has none, and its loader is the one its image carries.
#[derive(Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Handover {
    pub loader_digest: Vec<u8>,
    pub start: Option<Snapshot>,
    pub replaced: Option<Snapshot>,
}

// UNIT_BOUNDARY_DESCRIPTION: a release the pod runs from its own copy of it: the name it was staged under, the directory the loader copied it into, and the runtime that copy boots from. The pod's copied release outlives the node's staging of it, so this is what a loader passes on rather than a reference to look up again.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Snapshot {
    pub name: String,
    pub dir: PathBuf,
    pub runtime: PathBuf,
}

pub fn handover_file(loader_dir: &Path) -> PathBuf {
    loader_dir.join("handover.json")
}

pub fn write_handover(path: &Path, handover: &Handover) -> anyhow::Result<()> {
    replace(path, &serde_json::to_vec(handover)?)
}

// UNIT_BOUNDARY_DESCRIPTION: reads what the loader this process replaced left and removes it, so a runner that restarts later is not handed a handover that named the one exec before it: a handover describes that exec alone, and the release it names has been started by then. A file that cannot be read, or read back as a handover, or removed, is an error and not a default, since a default leaves the pod running its image after a loader became another.
pub fn take_handover(path: &Path) -> anyhow::Result<Handover> {
    let raw = match std::fs::read(path) {
        Ok(raw) => raw,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Handover::default()),
        Err(e) => return Err(e).with_context(|| format!("reading {}", path.display())),
    };
    let handover =
        serde_json::from_slice(&raw).with_context(|| format!("reading {}", path.display()))?;
    std::fs::remove_file(path).with_context(|| format!("removing {}", path.display()))?;
    Ok(handover)
}

// UNIT_BOUNDARY_DESCRIPTION: replaces a file of the loader directory whole, so the side that reads it never reads half of one.
pub fn replace(path: &Path, bytes: &[u8]) -> anyhow::Result<()> {
    let scratch = path.with_extension("partial");
    std::fs::write(&scratch, bytes).with_context(|| format!("writing {}", scratch.display()))?;
    std::fs::rename(&scratch, path).with_context(|| format!("replacing {}", path.display()))
}

pub fn write_status(path: &Path, status: &RunnerRelease) -> anyhow::Result<()> {
    replace(path, &serde_json::to_vec(status)?)
}

pub fn read_target(path: &Path) -> String {
    std::fs::read_to_string(path)
        .map(|t| t.trim().to_string())
        .unwrap_or_default()
}

// UNIT_BOUNDARY_DESCRIPTION: the digests the controller named with a release, one per line, and nothing where it named none. A file that cannot be read is an error rather than no digest: a digest the controller named and this cannot read is a release that would run unchecked.
pub fn read_digests(path: &Path) -> std::io::Result<String> {
    match std::fs::read_to_string(path) {
        Ok(raw) => Ok(raw.trim().to_string()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(String::new()),
        Err(e) => Err(e),
    }
}

pub fn read_status(path: &Path) -> RunnerRelease {
    std::fs::read(path)
        .ok()
        .and_then(|raw| serde_json::from_slice(&raw).ok())
        .unwrap_or_default()
}

// UNIT_BOUNDARY_DESCRIPTION: copies the release this image carries into the node's release directory, under its key, with the runtime it names, and keeps the `keep` most recently staged releases and the runtimes they name. A release or runtime appears whole or not at all: it is copied into a scratch directory and renamed into place, so a loader never takes one still being written. A release staged again under the same reference with other bytes, which a mutable tag gives, replaces the one there; a runtime is named by its build inputs, so one already staged is kept. Removing what a runner still runs is safe: the loader runs its own copies.
pub fn stage(
    builtin: &Path,
    runtime: &Path,
    into: &Path,
    release: &str,
    keep: usize,
) -> anyhow::Result<PathBuf> {
    let id = runtime_id(builtin).context("the release names no runtime")?;
    let dest = stage_files(builtin, into, release)?;
    copy_tree(runtime, &runtime_dir(into, &id))?;
    let mut staged: Vec<(std::time::SystemTime, PathBuf)> = std::fs::read_dir(into)?
        .filter_map(Result::ok)
        .filter(|entry| entry.path() != dest && !is_runtime(&entry.path()))
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    staged.sort_by_key(|entry| std::cmp::Reverse(entry.0));
    for (_, old) in staged.into_iter().skip(keep.saturating_sub(1)) {
        remove_if_present(&old)?;
    }
    let named: Vec<PathBuf> = std::fs::read_dir(into)?
        .filter_map(Result::ok)
        .filter_map(|entry| runtime_id(&entry.path()))
        .map(|id| runtime_dir(into, &id))
        .collect();
    for entry in std::fs::read_dir(into)?.filter_map(Result::ok) {
        if is_runtime(&entry.path()) && !named.contains(&entry.path()) {
            remove_if_present(&entry.path())?;
        }
    }
    Ok(dest)
}

fn is_runtime(path: &Path) -> bool {
    path.file_name()
        .and_then(|name| name.to_str())
        .is_some_and(|name| name.starts_with("runtime-"))
}

// UNIT_BOUNDARY_DESCRIPTION: copies a release's own files under its key in `into`, replacing a copy whose bytes differ, and returns where it is. The loader uses it to copy a staged release into the pod. Every file the release must have is copied or the copy fails; the two it may lack are copied where they are, so a release staged before loaders travelled in releases is copied without one and the pod keeps its own.
pub fn stage_files(builtin: &Path, into: &Path, release: &str) -> anyhow::Result<PathBuf> {
    let name = key(release);
    let dest = into.join(&name);
    if !same_release(builtin, &dest) {
        let scratch = into.join(format!(".staging-{name}"));
        let retired = into.join(format!(".retired-{name}"));
        for dir in [&scratch, &retired] {
            remove_if_present(dir)?;
        }
        std::fs::create_dir_all(&scratch)
            .with_context(|| format!("creating {}", scratch.display()))?;
        for file in FILES.iter().chain(
            TRAVELLING
                .iter()
                .filter(|file| builtin.join(file).is_file()),
        ) {
            std::fs::copy(builtin.join(file), scratch.join(file))
                .with_context(|| format!("copying {file} into {}", scratch.display()))?;
            std::fs::File::open(scratch.join(file))?.sync_all()?;
        }
        std::fs::File::open(&scratch)?.sync_all()?;
        if dest.exists() {
            std::fs::rename(&dest, &retired)?;
        }
        std::fs::rename(&scratch, &dest)
            .with_context(|| format!("moving the staged release to {}", dest.display()))?;
        remove_if_present(&retired)?;
    }
    std::fs::File::open(&dest)?.set_modified(std::time::SystemTime::now())?;
    Ok(dest)
}

// UNIT_BOUNDARY_DESCRIPTION: copies a directory tree to `dest` unless it is already there, through a scratch directory renamed into place. A runtime holds the guest agent's whole root filesystem, with its links and modes, which `cp -a` keeps.
pub fn copy_tree(from: &Path, dest: &Path) -> anyhow::Result<()> {
    if dest.is_dir() {
        return Ok(());
    }
    let name = dest.file_name().context("a copy needs a name")?;
    let scratch = dest.with_file_name(format!(".staging-{}", name.to_string_lossy()));
    remove_if_present(&scratch)?;
    let copied = std::process::Command::new("cp")
        .arg("-a")
        .arg(from)
        .arg(&scratch)
        .status()
        .context("running cp")?;
    anyhow::ensure!(
        copied.success(),
        "copying {} to {}: cp {copied}",
        from.display(),
        scratch.display()
    );
    std::fs::rename(&scratch, dest)
        .with_context(|| format!("moving the copy to {}", dest.display()))
}

// UNIT_BOUNDARY_DESCRIPTION: whether a VMM running under `proc` boots from the runtime in `dir`. smolvm runs every VMM as `_boot-vm-owned <boot-config> <ticket>`, or as `_boot-vm <boot-config>` in a release before smolvm v1.38, and beside that config the runner records the guest agent root the VMM serves, which lies in the runtime it booted on; smolvm deletes the config itself once the VMM has read it, while the record stays. A VMM makes itself non-dumpable, so its maps and exe are shut to the loader, but its command line and that record are not. A VMM with no readable record, one an older release started, keeps every runtime: nothing else says which one it needs.
pub fn booted_from(proc: &Path, dir: &Path) -> bool {
    std::fs::read_dir(proc)
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter_map(|entry| {
            let cmdline = std::fs::read(entry.path().join("cmdline")).ok()?;
            let mut args = cmdline.split(|b| *b == 0);
            args.position(|arg| arg == b"_boot-vm-owned" || arg == b"_boot-vm")?;
            Some(PathBuf::from(
                String::from_utf8_lossy(args.next()?).into_owned(),
            ))
        })
        .any(|config| {
            std::fs::read_to_string(config.with_file_name(crate::runtime::AGENT_ROOTFS_FILE))
                .ok()
                .is_none_or(|rootfs| Path::new(rootfs.trim()).starts_with(dir))
        })
}

// UNIT_BOUNDARY_DESCRIPTION: removes every release under `dir` but those in `keep`. The loader keeps exactly the release it runs and the one it would go back to, whatever was copied last.
pub fn prune(dir: &Path, keep: &[&Path]) -> anyhow::Result<()> {
    for entry in std::fs::read_dir(dir)?.filter_map(Result::ok) {
        if !keep.contains(&entry.path().as_path()) {
            remove_if_present(&entry.path())?;
        }
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: whether two release directories hold the same bytes, hashed as streams: the runner binary is tens of MiB and the stager runs in a few.
fn same_release(a: &Path, b: &Path) -> bool {
    FILES
        .iter()
        .chain(&TRAVELLING)
        .all(|file| same_bytes(&a.join(file), &b.join(file)))
}

// UNIT_BOUNDARY_DESCRIPTION: whether two files hold the same bytes. A file neither of them has is the same on both sides, which is how a release and a pod that carry no loader — one staged before loaders travelled in releases, one from an image before them — compare. A file one side has and the other does not, and a file either cannot read, are not the same: a required file that cannot be read is a release that is not whole, not one that matches.
pub fn same_bytes(a: &Path, b: &Path) -> bool {
    match (digest(a), digest(b)) {
        (Ok(Some(a)), Ok(Some(b))) => a == b,
        (Ok(None), Ok(None)) => true,
        _ => false,
    }
}

// UNIT_BOUNDARY_DESCRIPTION: a file's bytes, or that it is absent, so two loaders can be told apart by what they are rather than by where they were staged: a release staged again under the same name replaces the file a path would name.
pub fn digest(path: &Path) -> std::io::Result<Option<Vec<u8>>> {
    use std::io::Read;
    let mut file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let mut hasher = Sha256::new();
    let mut chunk = vec![0; 1 << 16];
    loop {
        match file.read(&mut chunk)? {
            0 => return Ok(Some(hasher.finalize().to_vec())),
            n => hasher.update(&chunk[..n]),
        }
    }
}

/// UNIT_BOUNDARY_DESCRIPTION: what a release's manifest names: each file the release carries, by its sha256 in hex.
#[derive(serde::Deserialize)]
struct Manifest {
    files: std::collections::BTreeMap<String, String>,
}

/// UNIT_BOUNDARY_DESCRIPTION: whether a staged release is the one the controller named: its manifest hashes to one of the digests named, every file the manifest names is those bytes, and the manifest names every file the release carries. It is asked of the copy the pod runs, since that copy is what executes. A release that does not hold is refused, and the loader holds it exactly as one the stager has not reached.
pub fn verify(dir: &Path, named: &str) -> anyhow::Result<()> {
    let raw =
        std::fs::read(dir.join(MANIFEST)).with_context(|| format!("it carries no {MANIFEST}"))?;
    let have = hex::encode(Sha256::digest(&raw));
    anyhow::ensure!(
        named.split_whitespace().any(|one| {
            one.strip_prefix("sha256:")
                .unwrap_or(one)
                .eq_ignore_ascii_case(&have)
        }),
        "its {MANIFEST} is {have}, which is no digest the controller named"
    );
    let manifest: Manifest =
        serde_json::from_slice(&raw).with_context(|| format!("reading {MANIFEST}"))?;
    for (file, want) in &manifest.files {
        let have = digest(&dir.join(file))
            .with_context(|| format!("reading {file}"))?
            .map(hex::encode);
        anyhow::ensure!(
            have.as_deref() == Some(want.as_str()),
            "{file} is not the bytes its {MANIFEST} names"
        );
    }
    for file in FILES
        .iter()
        .chain(TRAVELLING.iter())
        .copied()
        .filter(|file| *file != MANIFEST)
    {
        if dir.join(file).is_file() {
            anyhow::ensure!(
                manifest.files.contains_key(file),
                "the release carries {file}, which its {MANIFEST} does not name"
            );
        }
    }
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: sets the SELinux context of one file, or of a link itself rather than what it points at, as `chcon -h` would. Only Linux has one, and the binaries that call it run only from the runner image.
pub fn relabel(path: &Path, context: &str) -> std::io::Result<()> {
    #[cfg(target_os = "linux")]
    {
        use std::os::unix::ffi::OsStrExt;
        let path = std::ffi::CString::new(path.as_os_str().as_bytes())?;
        // SAFETY: both names are NUL-terminated and live for the call, and the value pointer and length describe one live byte slice.
        let rc = unsafe {
            libc::lsetxattr(
                path.as_ptr(),
                c"security.selinux".as_ptr(),
                context.as_ptr().cast(),
                context.len(),
                0,
            )
        };
        if rc == 0 {
            Ok(())
        } else {
            Err(std::io::Error::last_os_error())
        }
    }
    #[cfg(not(target_os = "linux"))]
    {
        let _ = (path, context);
        Err(std::io::ErrorKind::Unsupported.into())
    }
}

// UNIT_BOUNDARY_DESCRIPTION: sets the SELinux context of `dir` and of everything below it, as `chcon -hR` would. A file the stager creates inherits the label of the directory it is created in, but `cp -a` keeps the label a runtime's files had in the stager's own image, which a runner confined to its own categories may not read.
pub fn relabel_tree(dir: &Path, context: &str) -> anyhow::Result<()> {
    relabel(dir, context).with_context(|| format!("labelling {} {context}", dir.display()))?;
    if std::fs::symlink_metadata(dir)?.is_dir() {
        for entry in std::fs::read_dir(dir)? {
            relabel_tree(&entry?.path(), context)?;
        }
    }
    Ok(())
}

fn remove_if_present(dir: &Path) -> anyhow::Result<()> {
    match std::fs::remove_dir_all(dir) {
        Err(e) if e.kind() != std::io::ErrorKind::NotFound => {
            Err(e).with_context(|| format!("removing {}", dir.display()))
        }
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;

    fn release(dir: &Path, runner: &str, runtime: &str) {
        std::fs::create_dir_all(dir).unwrap();
        for file in FILES {
            std::fs::write(dir.join(file), file).unwrap();
        }
        std::fs::write(dir.join(RUNNER), runner).unwrap();
        std::fs::write(dir.join(RUNTIME_ID), runtime).unwrap();
    }

    // UNIT_BOUNDARY_DESCRIPTION: the runtime id decides which directory the loader copies a runtime from, so a release whose file names a path names no runtime: the loader stages nothing for it and the release is held as not staged on this node.
    #[test]
    fn a_runtime_id_that_is_not_one_name_is_no_runtime() {
        let dir = TempDir::new("runtime-id");
        release(dir.path(), "runner", "smolvm-v1.2.3-krun");
        assert_eq!(
            runtime_id(dir.path()).as_deref(),
            Some("smolvm-v1.2.3-krun")
        );
        for id in ["../../../etc", "a/runtime", ".", "..", ""] {
            release(dir.path(), "runner", id);
            assert_eq!(
                runtime_id(dir.path()),
                None,
                "{id:?} names no runtime directory"
            );
        }
    }

    // UNIT_BOUNDARY_DESCRIPTION: the stager publishes a release into the node's directory, so a release that names no runtime must publish nothing: the files are copied only once the runtime the release names is one name.
    #[test]
    fn a_release_that_names_no_runtime_is_not_staged() {
        let builtin = TempDir::new("builtin");
        let into = TempDir::new("staged");
        let runtime = TempDir::new("runtime");
        release(builtin.path(), "runner", "../../outside");
        assert!(stage(builtin.path(), runtime.path(), into.path(), "runner:1", 2).is_err());
        assert_eq!(
            std::fs::read_dir(into.path()).unwrap().count(),
            0,
            "nothing of a release that names no runtime is published"
        );
    }

    // UNIT_BOUNDARY_DESCRIPTION: what one loader leaves the loader that replaces it is read once and then gone: a handover names the one exec that followed it, so a runner that restarts later is not handed an old one.
    #[test]
    fn a_handover_is_read_once_and_then_gone() {
        let dir = TempDir::new("handover");
        let path = handover_file(dir.path());
        assert_eq!(take_handover(&path).unwrap(), Handover::default());
        let handover = Handover {
            loader_digest: b"the loader".to_vec(),
            start: Some(Snapshot {
                name: "runner:3".into(),
                dir: PathBuf::from("/releases/c"),
                runtime: PathBuf::from("/runtimes/b"),
            }),
            replaced: Some(Snapshot {
                dir: PathBuf::from("/releases/b"),
                name: "runner:2".into(),
                runtime: PathBuf::from("/runtimes/a"),
            }),
        };
        write_handover(&path, &handover).unwrap();
        assert_eq!(take_handover(&path).unwrap(), handover);
        assert_eq!(take_handover(&path).unwrap(), Handover::default());
        std::fs::write(&path, b"not a handover").unwrap();
        assert!(take_handover(&path).is_err());
    }

    fn boots(dir: &Path, key: &str) {
        std::fs::write(dir.join(REBOOT_ID), key).unwrap();
    }

    fn runtime(dir: &Path, agent: &str) {
        std::fs::create_dir_all(dir.join("agent-rootfs/etc")).unwrap();
        std::fs::write(dir.join("agent-rootfs/etc/agent"), agent).unwrap();
        std::os::unix::fs::symlink("etc/agent", dir.join("agent-rootfs/agent")).unwrap();
    }

    fn releases(dir: &Path) -> Releases {
        Releases {
            builtin: dir.join("builtin"),
            builtin_runtime: dir.join("builtin-runtime"),
            builtin_release: "runner:1".into(),
            staged: dir.join("staged"),
        }
    }

    fn stage_as(r: &Releases, name: &str, runner: &str, id: &str) {
        let image = r.staged.parent().unwrap().join(format!("image-{runner}"));
        release(&image, runner, id);
        boots(&image, "runner-1");
        let tree = r
            .staged
            .parent()
            .unwrap()
            .join(format!("runtime-tree-{id}"));
        if !tree.exists() {
            runtime(&tree, id);
        }
        stage(&image, &tree, &r.staged, name, 10).unwrap();
    }

    // TEST_SCENARIO: the loader travels in the release, so a release that changes only the loader needs no key of its own — but only a loader that reads the release's own can become it, and a pod's loader is the one its image was built with: a release declaring another key than the pod's is refused, and the pod rolls onto the image carrying both. So the key is bumped by the release that first ships a loader a hand-off can become, and the key this package ships is pinned, so dropping it is a decision and not an accident.
    #[test]
    fn the_key_this_release_ships_rolls_a_pod_onto_the_loader_that_becomes_another() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        assert_eq!(reboot_id(dir).as_deref(), Some("runner-6"));
    }

    // TEST_SCENARIO: the runtime is what a machine booted, so a release built against another one reaches a running machine only by rebooting it. `reboot-id.pins` records the pins the key in `reboot-id` was declared for, and a `smolvm.pin` that no longer names one fails here: the failure is a tripwire, since nothing else makes whoever moves a pin decide the key. It compares no key, and it says nothing about `platform-init` or the loader, which take the same decision.
    #[test]
    fn a_runtime_pin_that_moves_forces_a_decision_on_the_reboot_key() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR"));
        let pin = std::fs::read_to_string(dir.join("smolvm.pin")).unwrap();
        let declared = std::fs::read_to_string(dir.join("reboot-id.pins")).unwrap();
        let lines: Vec<&str> = declared
            .lines()
            .map(str::trim)
            .filter(|line| !line.is_empty() && !line.starts_with('#'))
            .collect();
        assert!(!lines.is_empty(), "reboot-id.pins names no pin");
        for line in lines {
            assert!(
                pin.lines().any(|pinned| pinned.trim() == line),
                "smolvm.pin no longer names {line}, which `reboot-id.pins` declares for `{}`: decide whether the new runtime needs a new key, bump `reboot-id` if it does, and re-declare the pins there",
                reboot_id(dir).unwrap_or_default()
            );
        }
    }

    // TEST_SCENARIO: a release carries its own loader and the manifest of its files, and the loader copies what the release carries into the pod: the release's loader travels with its runner, its guest binaries and its key. A release built before loaders travelled in releases carries none, and the pod keeps the loader it has.
    #[test]
    fn a_release_carries_its_loader_where_it_has_one() {
        let dir = TempDir::new("release-loader");
        let image = dir.path().join("image");
        release(&image, "one", "runtime-a");
        boots(&image, "runner-3");
        let into = dir.path().join("into");
        std::fs::create_dir_all(&into).unwrap();
        let without = stage_files(&image, &into, "runner:1").unwrap();
        assert!(
            !without.join(LOADER).exists(),
            "a release carries no loader it has not got"
        );

        std::fs::write(image.join(LOADER), "a loader").unwrap();
        let digest = manifest(&image);
        let with = stage_files(&image, &into, "runner:1").unwrap();
        assert_eq!(
            std::fs::read_to_string(with.join(LOADER)).unwrap(),
            "a loader",
            "the loader a release carries is copied with it"
        );
        assert_eq!(
            std::fs::read_to_string(with.join(REBOOT_ID)).unwrap(),
            "runner-3"
        );
        assert!(
            verify(&with, &digest).is_ok(),
            "the manifest a release carries is copied with it"
        );
    }

    // UNIT_BOUNDARY_DESCRIPTION: writes the manifest an image's build writes, naming each file the release carries, and answers its own digest, which is what a published chart pins.
    fn manifest(dir: &Path) -> String {
        let mut files = std::collections::BTreeMap::new();
        for file in FILES
            .iter()
            .chain(TRAVELLING.iter())
            .copied()
            .filter(|file| *file != MANIFEST)
        {
            if let Ok(bytes) = std::fs::read(dir.join(file)) {
                files.insert(file.to_string(), hex::encode(Sha256::digest(&bytes)));
            }
        }
        let raw = serde_json::json!({ "files": files }).to_string();
        std::fs::write(dir.join(MANIFEST), &raw).unwrap();
        hex::encode(Sha256::digest(raw.as_bytes()))
    }

    // TEST_SCENARIO: the loader runs only a release that is the one the controller named. A manifest that is no digest the controller named, a file that is not the bytes its manifest names, a release carrying no manifest at all, and a manifest that leaves out a file the release carries are each refused, so a release the node's directory was not given whole never runs.
    #[test]
    fn a_release_runs_only_where_it_is_the_one_the_controller_named() {
        let dir = TempDir::new("release-verify");
        let image = dir.path().join("image");
        release(&image, "one", "runtime-a");
        boots(&image, "runner-1");
        let digest = manifest(&image);
        assert!(verify(&image, &digest).is_ok());
        assert!(
            verify(&image, &format!("sha256:{digest}")).is_ok(),
            "a digest with its algorithm named is the same digest"
        );
        assert!(
            verify(&image, &format!("00ff\nsha256:{digest}")).is_ok(),
            "another architecture's release is named with this one"
        );
        let refused = |named: &str| verify(&image, named).unwrap_err().to_string();
        assert!(
            refused("00ff").contains(MANIFEST),
            "a manifest no digest names was accepted"
        );

        std::fs::remove_file(image.join(MANIFEST)).unwrap();
        assert!(
            refused(&digest).contains(MANIFEST),
            "a release carrying no manifest was accepted"
        );

        let digest = manifest(&image);
        std::fs::write(image.join(RUNNER), "other bytes").unwrap();
        assert!(
            refused(&digest).contains(&format!("{RUNNER} is not the bytes its {MANIFEST} names")),
            "a file that is not the bytes its manifest names was accepted"
        );
        let digest = manifest(&image);
        std::fs::write(image.join(LOADER), "a loader").unwrap();
        assert!(
            refused(&digest).contains(&format!(
                "the release carries {LOADER}, which its {MANIFEST} does not name"
            )),
            "a file the manifest does not name was accepted"
        );
    }

    // TEST_SCENARIO: the loader runs a staged release once it, and the runtime it names, are on this node. A release built against the pod's own runtime runs against that runtime; one built against another runs against its own staged runtime.
    #[test]
    fn a_release_runs_once_it_and_its_runtime_are_staged() {
        let dir = TempDir::new("release-choose");
        let r = releases(dir.path());
        release(&r.builtin, "one", "runtime-a");
        assert_eq!(r.choose("runner:1", ""), r.builtin());
        assert_eq!(r.choose("", ""), r.builtin());
        assert!(matches!(
            r.choose("runner:2", ""),
            Choice::Held {
                held: HELD_UNSTAGED,
                ..
            }
        ));
        stage_as(&r, "runner:2", "two", "runtime-a");
        assert_eq!(
            r.choose("runner:2", ""),
            Choice::Run {
                release: "runner:2".into(),
                dir: r.staged.join(key("runner:2")),
                runtime: None,
            }
        );
        stage_as(&r, "runner:3", "three", "runtime-b");
        assert_eq!(
            r.choose("runner:3", ""),
            Choice::Run {
                release: "runner:3".into(),
                dir: r.staged.join(key("runner:3")),
                runtime: Some(runtime_dir(&r.staged, "runtime-b")),
            }
        );
    }

    // TEST_SCENARIO: a release that declares another reboot key than the pod's own is held, since the machines booted by the older key cannot take what it changes in place; one declaring the same key, or declaring none because it was built before keys, is handed off as any release was.
    #[test]
    fn a_release_that_reboots_machines_is_held() {
        let dir = TempDir::new("release-reboot");
        let r = releases(dir.path());
        release(&r.builtin, "one", "runtime-a");
        assert!(matches!(
            r.choose("runner:1", ""),
            Choice::Run { ref release, .. } if release == "runner:1"
        ));
        stage_as(&r, "runner:2", "two", "runtime-a");
        assert!(matches!(
            r.choose("runner:2", ""),
            Choice::Run { ref release, .. } if release == "runner:2"
        ));
        boots(&r.builtin, "runner-1");
        boots(&r.staged.join(key("runner:2")), "runner-2");
        assert!(matches!(
            r.choose("runner:2", ""),
            Choice::Held {
                held: HELD_REBOOT,
                ..
            }
        ));
        boots(&r.staged.join(key("runner:2")), "runner-1");
        assert!(matches!(
            r.choose("runner:2", ""),
            Choice::Run { ref release, .. } if release == "runner:2"
        ));
        stage_as(&r, "runner:3", "three", "runtime-b");
        assert!(matches!(
            r.choose("runner:3", ""),
            Choice::Run { ref release, .. } if release == "runner:3"
        ));
    }

    // TEST_SCENARIO: a staged release runs its own binaries against its own runtime, so every argument naming one of the pod's own binaries or its smolvm is pointed at the release's copy, and nothing else changes.
    #[test]
    fn a_staged_release_runs_its_own_binaries_and_runtime() {
        let args = [
            "--platform-init".to_string(),
            "/usr/local/libexec/vm-runner/platform-init".to_string(),
            "--smolvm".to_string(),
            "/opt/smolvm/smolvm".to_string(),
            "--crane".to_string(),
            "/usr/local/bin/crane".to_string(),
        ];
        assert_eq!(
            args_for(
                &args,
                &[
                    (
                        Path::new("/usr/local/libexec/vm-runner"),
                        Path::new("/releases/abc")
                    ),
                    (Path::new("/opt/smolvm"), Path::new("/runtimes/b")),
                ]
            ),
            [
                "--platform-init",
                "/releases/abc/platform-init",
                "--smolvm",
                "/runtimes/b/smolvm",
                "--crane",
                "/usr/local/bin/crane"
            ]
        );
    }

    // TEST_SCENARIO: the node keeps only the newest few releases, the one just staged always among them, and only the runtimes those name, each once however many releases share it; a runtime keeps its links. Staging the same bytes again keeps them; a mutable tag staged again with other bytes replaces what is there, since a loader would otherwise run the old bytes under the new name.
    #[test]
    fn staging_keeps_the_newest_releases_and_the_runtimes_they_name() {
        let dir = TempDir::new("release-stage");
        let r = releases(dir.path());
        std::fs::create_dir_all(&r.staged).unwrap();
        stage_as(&r, "runner:1", "bytes-1", "runtime-a");
        std::thread::sleep(std::time::Duration::from_millis(20));
        stage_as(&r, "runner:2", "bytes-2", "runtime-b");
        std::thread::sleep(std::time::Duration::from_millis(20));
        stage_as(&r, "runner:3", "bytes-3", "runtime-b");
        let names = |dir: &Path| {
            let mut names: Vec<String> = std::fs::read_dir(dir)
                .unwrap()
                .map(|e| e.unwrap().file_name().into_string().unwrap())
                .collect();
            names.sort();
            names
        };
        let mut all = vec![
            key("runner:1"),
            key("runner:2"),
            key("runner:3"),
            "runtime-runtime-a".to_string(),
            "runtime-runtime-b".to_string(),
        ];
        all.sort();
        assert_eq!(names(&r.staged), all, "one runtime-b for two releases");
        let staged = runtime_dir(&r.staged, "runtime-b");
        assert_eq!(
            std::fs::read_link(staged.join("agent-rootfs/agent")).unwrap(),
            Path::new("etc/agent")
        );

        let image = dir.path().join("rebuilt");
        release(&image, "rebuilt", "runtime-b");
        let dest = stage(
            &image,
            &dir.path().join("runtime-tree-runtime-b"),
            &r.staged,
            "runner:3",
            2,
        )
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(dest.join(RUNNER)).unwrap(),
            "rebuilt"
        );
        let mut two = vec![
            key("runner:2"),
            key("runner:3"),
            "runtime-runtime-b".to_string(),
        ];
        two.sort();
        assert_eq!(
            names(&r.staged),
            two,
            "runtime-a is named by no kept release"
        );
    }

    // TEST_SCENARIO: a runtime stays in the pod while any VMM boots from it, which is how a machine booted before a hand-off keeps the runtime it booted. A VMM is non-dumpable, so it shows the loader no maps, and smolvm has deleted its boot config: the loader finds it by its `_boot-vm-owned` command line, or the `_boot-vm` one a VMM of an older release has, and reads the guest agent root the runner recorded beside that config. A VMM with no record keeps every runtime.
    #[test]
    fn a_runtime_a_vmm_boots_from_is_in_use() {
        let dir = TempDir::new("release-booted");
        let proc = dir.path().join("proc");
        let vmm = |pid: &str, vm: &str| {
            std::fs::create_dir_all(proc.join(pid)).unwrap();
            let config = dir.path().join(vm).join("boot-config.json");
            let cmdline = format!("/proc/self/exe\0_boot-vm\0{}\0", config.display());
            std::fs::write(proc.join(pid).join("cmdline"), cmdline).unwrap();
            dir.path().join(vm)
        };
        let booted = vmm("42", "vm-a");
        std::fs::create_dir_all(&booted).unwrap();
        std::fs::write(
            booted.join(crate::runtime::AGENT_ROOTFS_FILE),
            "/pod/runtimes/a/agent-rootfs",
        )
        .unwrap();
        std::fs::create_dir_all(proc.join("7")).unwrap();
        std::fs::write(
            proc.join("7/cmdline"),
            "vm-runner\0--state-dir=/pod/runtimes/b\0",
        )
        .unwrap();
        assert!(booted_from(&proc, Path::new("/pod/runtimes/a")));
        assert!(!booted_from(&proc, Path::new("/pod/runtimes/ab")));
        assert!(!booted_from(&proc, Path::new("/pod/runtimes/b")));

        vmm("43", "vm-older");
        assert!(booted_from(&proc, Path::new("/pod/runtimes/b")));

        let proc = dir.path().join("proc-owned");
        let owned = dir.path().join("vm-c");
        std::fs::create_dir_all(proc.join("44")).unwrap();
        std::fs::create_dir_all(&owned).unwrap();
        std::fs::write(
            proc.join("44/cmdline"),
            format!(
                "/proc/self/exe\0_boot-vm-owned\0{}\0ticket-1\0",
                owned.join("boot-config.json").display()
            ),
        )
        .unwrap();
        std::fs::write(
            owned.join(crate::runtime::AGENT_ROOTFS_FILE),
            "/pod/runtimes/c/agent-rootfs",
        )
        .unwrap();
        assert!(booted_from(&proc, Path::new("/pod/runtimes/c")));
        assert!(!booted_from(&proc, Path::new("/pod/runtimes/b")));
    }

    // TEST_SCENARIO: the controller sets the loader's environment from Go, so a renamed variable is a loader that silently runs only the pod's own release. Both sides are held to the names in contract/loader-env.json.
    #[test]
    fn the_loader_reads_the_environment_the_controller_sets() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/contract/loader-env.json");
        let names: Vec<String> =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(names, [RELEASES_ENV, LOADER_DIR_ENV, BUILTIN_RELEASE_ENV]);
    }

    // TEST_SCENARIO: the digests the controller names travel in a file of their own, and a file that cannot be read is an error rather than a naming with none: a release the controller named a digest for must not run unchecked because its digest file could not be read.
    #[test]
    fn the_digests_read_as_named_and_as_none_only_where_none_were_named() {
        let dir = TempDir::new("release-digests");
        let path = dir.path().join("target-digest");
        assert_eq!(read_digests(&path).unwrap(), "");
        std::fs::write(&path, "sha256:1\nsha256:2\n").unwrap();
        assert_eq!(read_digests(&path).unwrap(), "sha256:1\nsha256:2");
        assert!(
            read_digests(dir.path()).is_err(),
            "a digest file that cannot be read reads as one naming no digest"
        );
    }

    // TEST_SCENARIO: the runner serves what the loader last wrote, and before the loader has written anything, or where no loader runs, an empty status rather than an error.
    #[test]
    fn the_status_reads_as_written_and_as_empty_before_it_is() {
        let dir = TempDir::new("release-status");
        let path = dir.path().join("status.json");
        assert_eq!(read_status(&path), RunnerRelease::default());
        let status = RunnerRelease {
            running: "runner:1".into(),
            target: "runner:2".into(),
            held: HELD_UNSTAGED.into(),
            message: "waiting".into(),
        };
        write_status(&path, &status).unwrap();
        assert_eq!(read_status(&path), status);
    }
}
