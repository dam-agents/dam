use std::collections::BTreeSet;
use std::fs;
use std::path::{Path, PathBuf};

use anyhow::Context;
use serde::{Deserialize, Serialize};

use crate::api::MachineSpec;
use crate::files;

// UNIT_BOUNDARY_DESCRIPTION: what a machine leaves on disk, which is what lets a runner be restarted without losing the machines it was running. Every answer here is read from the filesystem rather than from memory, because the machines outlive the process that made them: a spec on disk says what a machine was asked to be, its port file says where it is published, and the directory's existence says it is this runner's at all.

// UNIT_BOUNDARY_DESCRIPTION: the spec a machine was created with, kept beside it so a runner that restarts can tell a machine that already matches from one that has to be reshaped.
pub const SPEC_FILE: &str = "spec.json";

// UNIT_BOUNDARY_DESCRIPTION: the version of the spec file's own shape, written into it beside the spec. The wire type drops fields it does not know, so a spec a newer runner wrote would otherwise read back here as a different machine that happens to parse. A spec of another version reads as none, like one that cannot be parsed, and the runner reshapes the machine from what the controller sends next. A spec from before the version was written is this one.
pub const SPEC_SCHEMA: u32 = 1;

#[derive(Serialize, Deserialize)]
struct StoredSpec {
    #[serde(default = "first_spec_schema")]
    schema: u32,
    #[serde(flatten)]
    spec: MachineSpec,
}

fn first_spec_schema() -> u32 {
    1
}

// UNIT_BOUNDARY_DESCRIPTION: the published port, kept as a file rather than in memory because the allocator reads every machine's to find a free one, and a runner that forgot them would hand out a port another machine is already published on.
pub const PORT_FILE: &str = "port";

// UNIT_BOUNDARY_DESCRIPTION: the digest a machine was created from, kept beside its spec. The spec keeps the reference the controller asked for, and a tag no longer says which tree a machine has mounted once it has moved, so the runner reads this file to know which digest it holds against the cache's eviction, including after a restart.
pub const IMAGE_DIGEST_FILE: &str = "image-digest";

// UNIT_BOUNDARY_DESCRIPTION: the VM runtime the machine's running VMM booted, written at each start. A runner release may bring another runtime than the one that started a machine still running, and a machine on another runtime is managed on the assumption that the two are compatible, with any failure ending in a reboot onto the runner's own (see Server::foreign).
pub const RUNTIME_FILE: &str = "runtime";

// UNIT_BOUNDARY_DESCRIPTION: where the loader records the signal that ended a VMM it reaped, one file per pid, so the runner that adopted a machine across a hand-off still learns how it died: after its own process exits, the machine's VMMs are the loader's children and only the loader can read their status. It shares the machine directory root and its name is a valid machine id, so the inventory tells it from a machine of the same name by what is inside it.
pub const EXIT_RECORDS: &str = "vmm-exits";

pub fn runtime(state_dir: &Path, id: &str) -> Option<String> {
    let dir = machine_dir(state_dir, id)?;
    fs::read_to_string(dir.join(RUNTIME_FILE))
        .ok()
        .map(|text| text.trim().to_string())
}

pub fn write_runtime(state_dir: &Path, id: &str, runtime: &str) -> anyhow::Result<()> {
    let dir = require_machine_dir(state_dir, id)?;
    files::write(&dir.join(RUNTIME_FILE), runtime.as_bytes(), PORT_MODE)?;
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the mode the port file is written with. Stated rather than left to the umask so a machine's state reads the same whatever umask the runner was started under.
pub const PORT_MODE: u32 = 0o644;

// UNIT_BOUNDARY_DESCRIPTION: the mode the spec is written with, named because it is the exception: every other file this runner writes is world-readable, and this one is not, because its env holds the Agent's secrets in plaintext.
pub const SPEC_MODE: u32 = 0o600;

// UNIT_BOUNDARY_DESCRIPTION: whether a name is one this runner will keep state under. Hand-written to the pattern `^[a-z0-9][a-z0-9-]{0,62}$` and pinned by a test: lower-case alphanumeric to start, then lower-case alphanumeric or a dash, at most 63 characters. It is the guard that keeps an id out of the parent directory — a machine directory is this name joined to the state directory and nothing else, so a name that escaped would let a request write anywhere the runner can.
pub fn is_machine_id(id: &str) -> bool {
    let mut chars = id.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let lower_alnum = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit();
    if !lower_alnum(first) || id.chars().count() > 63 {
        return false;
    }
    chars.all(|c| lower_alnum(c) || c == '-')
}

// UNIT_BOUNDARY_DESCRIPTION: where a machine's state lives, or nothing when the name is not one this runner accepts. Refusing is the whole point: the directory is the state directory joined to a caller-supplied name.
pub fn machine_dir(state_dir: &Path, id: &str) -> Option<PathBuf> {
    is_machine_id(id).then(|| state_dir.join(id))
}

pub fn require_machine_dir(state_dir: &Path, id: &str) -> anyhow::Result<PathBuf> {
    machine_dir(state_dir, id).ok_or_else(|| anyhow::anyhow!("invalid machine id {id:?}"))
}

// UNIT_BOUNDARY_DESCRIPTION: the machines this runner has state for, which is the answer to what it is running — not a list it keeps, because it is restarted and the machines are not. A state directory that does not exist yet is no machines rather than an error, since that is a runner that has not made one.
// UNIT_BOUNDARY_DESCRIPTION: an entry it cannot read is skipped rather than failing the answer, and what that costs is the machine it misses: a shutdown leaves it running, startup does not republish its port so nothing reaches it, admission counts none of its memory, and usage does not list it. Failing instead would cost every machine on the runner, which is why only the allocator, whose answer decides which port a new machine gets, cannot take the gap and reads the directory itself.
// UNIT_BOUNDARY_DESCRIPTION: the loader's records share this root under a name that is a valid machine id, so that name is a machine only when it holds what makes one: a directory with no share, no port and no spec is the loader's bookkeeping and is left out. A machine created under that name keeps its state there and is listed like any other.
pub fn machine_ids(state_dir: &Path) -> std::io::Result<BTreeSet<String>> {
    let entries = match fs::read_dir(state_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(e) => return Err(e),
    };
    Ok(entries
        .flatten()
        .filter(|entry| entry.file_type().map(|k| k.is_dir()).unwrap_or(false))
        .map(|entry| entry.file_name().to_string_lossy().into_owned())
        .filter(|name| is_machine_id(name))
        .filter(|name| name != EXIT_RECORDS || holds_machine_state(state_dir, name))
        .collect())
}

// UNIT_BOUNDARY_DESCRIPTION: whether a directory holds a machine rather than the loader's records: the share a machine is set up around, the port it is published on, or the spec it was created from. A records directory has none of the three — what it writes is named by pid — and a machine has its share before anything else is written to it. Only a lookup the kernel answers with NotFound is an absence; a lookup that failed for any other reason says nothing about what is there, and is taken for state, because leaving a real machine out of the inventory costs its adoption and its memory.
fn holds_machine_state(state_dir: &Path, id: &str) -> bool {
    let Some(dir) = machine_dir(state_dir, id) else {
        return false;
    };
    [crate::share::SHARE_DIR, PORT_FILE, SPEC_FILE]
        .iter()
        .any(|name| match fs::metadata(dir.join(name)) {
            Err(e) => e.kind() != std::io::ErrorKind::NotFound,
            Ok(_) => true,
        })
}

// UNIT_BOUNDARY_DESCRIPTION: the spec a machine was created with, or nothing — unreadable, unparseable and untrustworthy are one answer here, because every caller does the same thing with them. The image is checked on the way out rather than only on the way in: this file is read back by a later process, and a reference that could name a path outside the cache is refused however it got there.
pub fn read_spec(state_dir: &Path, id: &str) -> Option<MachineSpec> {
    read_applied_spec(state_dir, id).ok().flatten()
}

// UNIT_BOUNDARY_DESCRIPTION: read_spec for a wake, which resolves the image's tag again when it finds no applied spec. A spec that is not there, cannot be parsed or is not trusted is still nothing. A spec the disk fails to read is an error: it may name the image the machine's tree holds, and a tag resolved again may name another root generation, which clears the machine's kept root.
pub fn read_applied_spec(state_dir: &Path, id: &str) -> std::io::Result<Option<MachineSpec>> {
    let Some(dir) = machine_dir(state_dir, id) else {
        return Ok(None);
    };
    let body = match fs::read(dir.join(SPEC_FILE)) {
        Ok(body) => body,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    let Ok(StoredSpec { schema, spec }) = serde_json::from_slice(&body) else {
        return Ok(None);
    };
    if schema != SPEC_SCHEMA {
        return Ok(None);
    }
    if !spec.image.is_empty() && !is_image_ref(&spec.image) {
        return Ok(None);
    }
    if spec.image.contains("..") {
        return Ok(None);
    }
    Ok(Some(spec))
}

// UNIT_BOUNDARY_DESCRIPTION: whether a reference is one a cache entry can be named after. Hand-written to the pattern `^[a-zA-Z0-9][a-zA-Z0-9._/:@-]{0,254}$`. The `..` a caller might hide in a reference is refused separately, by the reader, because this pattern admits the dots a tag legitimately carries.
// UNIT_BOUNDARY_DESCRIPTION: a reference whose staged name would begin `sha256_` in any case is refused too. That is the name of a node cache entry, so the staged lookup would boot another owner's tree without the cache's access check; and no registry serves a repository named `sha256`.
pub fn is_image_ref(image: &str) -> bool {
    let mut chars = image.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    if !first.is_ascii_alphanumeric() || image.chars().count() > 255 {
        return false;
    }
    chars.all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | ':' | '@' | '-'))
        && !image.get(..7).is_some_and(|head| {
            head.replace(['/', ':', '@'], "_")
                .eq_ignore_ascii_case("sha256_")
        })
}

// UNIT_BOUNDARY_DESCRIPTION: records what a machine was created with. The running flag is cleared first, deliberately: this file says what shape the machine has, never whether it should be up, and a runner that restarted and believed a stale flag would start machines an owner had stopped. The registry credential is cleared too: it is sent only so that the image can be fetched, and a stored copy would keep a credential on the state volume for as long as the machine exists.
// UNIT_BOUNDARY_DESCRIPTION: written 0600, the one restrictive mode any machine state is written with, and the reason is inside the file: a spec's env carries the values of the Agent's secretRef Secret, copied in whole by the controller, so this is the only piece of machine state holding secret material in plaintext. An ordinary write takes the process umask and lands 0644 — what every other file here is, and a leak in this one.
pub fn write_spec(state_dir: &Path, id: &str, spec: &MachineSpec) -> anyhow::Result<()> {
    let dir = require_machine_dir(state_dir, id)?;
    let mut stored = spec.clone();
    stored.running = false;
    stored.pull_auths.clear();
    files::write(
        &dir.join(SPEC_FILE),
        &serde_json::to_vec(&StoredSpec {
            schema: SPEC_SCHEMA,
            spec: stored,
        })?,
        SPEC_MODE,
    )?;
    Ok(())
}

// UNIT_BOUNDARY_DESCRIPTION: the port a machine is published on, or zero when this cannot name it. Zero for a file that cannot be read as well, and what that costs is not recovered: a running machine can lose its port file after it was written, and then a status reports its port as zero, a reshape leaves the listener it already has alone, and a runner restart can publish none, since it reads the same file. The allocator is the one caller that must not take that answer and asks `assigned_port` instead.
pub fn port(state_dir: &Path, id: &str) -> u16 {
    assigned_port(state_dir, id).unwrap_or(0)
}

// UNIT_BOUNDARY_DESCRIPTION: the same answer with a machine that has no port kept apart from one whose port this cannot name: a port file that cannot be read, or that names no usable port, is an error, and the allocator must not take it for a free port, since that machine is published on one. A missing file is answered as no port at all, which allocation takes for a machine that has none — the state a create is in before it allocates, and the state of a machine that lost the file it was given.
// UNIT_BOUNDARY_DESCRIPTION: a port is usable when it is not zero and the guest's port fits above it: the machine is published at its port plus the loopback offset, which a corrupt value can push past the last port there is.
pub fn assigned_port(state_dir: &Path, id: &str) -> anyhow::Result<u16> {
    let dir = require_machine_dir(state_dir, id)?;
    let text = match fs::read_to_string(dir.join(PORT_FILE)) {
        Ok(text) => text,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(0),
        Err(e) => {
            let what = format!("reading machine {id}'s port");
            return Err(anyhow::Error::new(e).context(what));
        }
    };
    text.trim()
        .parse()
        .ok()
        .filter(|port: &u16| {
            *port != 0 && port.checked_add(crate::forward::LOOPBACK_OFFSET).is_some()
        })
        .ok_or_else(|| anyhow::anyhow!("machine {id}'s port file names no usable port"))
}

// UNIT_BOUNDARY_DESCRIPTION: the ports the machines in the state directory are published on, read for the allocator. It is strict where `machine_ids` is not: an entry it cannot read, or cannot tell is a directory, fails the whole answer, because every machine missing from it is a port the caller would hand out a second time. A machine whose port file is missing contributes zero, which allocation takes for unassigned.
fn ports_in_use(state_dir: &Path) -> anyhow::Result<BTreeSet<u16>> {
    let entries = match fs::read_dir(state_dir) {
        Ok(entries) => entries,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(BTreeSet::new()),
        Err(e) => return Err(e).with_context(|| "listing the machines' ports"),
    };
    let mut taken = BTreeSet::new();
    for entry in entries {
        let entry = entry.with_context(|| "listing the machines' ports")?;
        if !entry.file_type()?.is_dir() {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str().filter(|name| is_machine_id(name)) else {
            continue;
        };
        taken.insert(assigned_port(state_dir, name)?);
    }
    Ok(taken)
}

// UNIT_BOUNDARY_DESCRIPTION: gives a machine a port from the runner's range and writes it down, or returns the one it already has. Which ports are taken is read from the other machines' files rather than from memory, for the same reason as everything else here: the runner is restarted and they are not, and one that allocated from an empty memory would publish two machines on one port. That read fails rather than answering with the machines it happened to see — through `ports_in_use`, which is strict where `machine_ids` is not — because a machine left out of it is a port given out twice; the same goes for a machine whose port file cannot be read or names no usable port, which is a port it cannot rule out.
// UNIT_BOUNDARY_DESCRIPTION: the caller must hold a lock across this, and this function cannot check that it does. Reading which ports are taken and writing the chosen one are two steps, so two allocations that interleave choose the same free port and both write it — two machines published on one port, and the second one unreachable. The server holds its ports lock around the whole call, and nothing else calls it.
// UNIT_BOUNDARY_DESCRIPTION: the machine's directory has to exist already — `ensure` writes the share first, and that is what creates it. Creating it here instead would let a caller that never set the machine up leave a directory behind that `machine_ids` reads as a machine and the allocator counts, holding a port for something that does not exist.
pub fn allocate_port(
    state_dir: &Path,
    id: &str,
    range: std::ops::RangeInclusive<u16>,
) -> anyhow::Result<u16> {
    if let existing @ 1.. = assigned_port(state_dir, id)? {
        return Ok(existing);
    }
    let dir = require_machine_dir(state_dir, id)?;
    let taken = ports_in_use(state_dir)?;
    let free = range
        .into_iter()
        .find(|candidate| !taken.contains(candidate))
        .ok_or_else(|| crate::fetch::out_of_ports("no free machine port"))?;
    files::write(&dir.join(PORT_FILE), free.to_string().as_bytes(), PORT_MODE)?;
    Ok(free)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testdir::TempDir;
    use std::os::unix::fs::PermissionsExt;

    // TEST_SCENARIO: the modes this module writes with, checked on the files themselves rather than trusted to the constants. Both go through the shared writer, which states the mode instead of taking the umask — so an install with a tighter umask writes the same state directory as one with the usual umask.
    #[test]
    fn a_machines_state_is_written_with_the_modes_it_states() {
        let dir = TempDir::new("state");
        fs::create_dir_all(dir.path().join("agent-a")).unwrap();

        write_spec(dir.path(), "agent-a", &MachineSpec::default()).unwrap();
        allocate_port(dir.path(), "agent-a", 31000..=31000).unwrap();

        let mode_of = |name: &str| {
            fs::metadata(dir.path().join("agent-a").join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777
        };
        assert_eq!(mode_of(SPEC_FILE), SPEC_MODE);
        assert_eq!(mode_of(PORT_FILE), PORT_MODE);
    }

    // TEST_SCENARIO: a machine directory is the state directory joined to a name the caller chose, so the name is the only thing between a request and the rest of the filesystem. Every shape that could leave the directory is refused, and the ordinary ones are not.
    #[test]
    fn a_name_that_could_leave_the_state_directory_is_refused() {
        assert!(is_machine_id("agent-a"));
        assert!(is_machine_id("a"));
        assert!(is_machine_id("0"));
        assert!(is_machine_id(&"a".repeat(63)));

        assert!(!is_machine_id(""));
        assert!(!is_machine_id(&"a".repeat(64)), "the pattern caps at 63");
        assert!(!is_machine_id(".."), "the one that matters most");
        assert!(!is_machine_id("../escape"));
        assert!(!is_machine_id("has/slash"));
        assert!(!is_machine_id("Agent"), "upper case is not in the pattern");
        assert!(!is_machine_id("-leading"));
        assert!(!is_machine_id("has_underscore"));

        assert_eq!(machine_dir(Path::new("/state"), ".."), None);
        assert_eq!(
            machine_dir(Path::new("/state"), "agent-a"),
            Some(PathBuf::from("/state/agent-a"))
        );
    }

    // TEST_SCENARIO: a spec is written with its shape's version and read back by it. A spec from before the version was written is in the one shape there has been and still reads. A spec of another version reads as none, because a newer runner's fields would be dropped on the way in and the rest taken for the whole machine; the runner then reshapes the machine from what the controller sends.
    #[test]
    fn a_spec_reads_back_only_in_the_shape_it_was_written_in() {
        let dir = TempDir::new("state");
        let state = dir.path();
        fs::create_dir_all(state.join("agent-a")).unwrap();
        let spec = MachineSpec {
            image: "quay.io/x/vm:1".into(),
            ..Default::default()
        };
        let path = state.join("agent-a").join(SPEC_FILE);

        write_spec(state, "agent-a", &spec).unwrap();
        let written: serde_json::Value = serde_json::from_slice(&fs::read(&path).unwrap()).unwrap();
        assert_eq!(written["schema"], SPEC_SCHEMA);
        assert_eq!(read_spec(state, "agent-a").unwrap().image, spec.image);

        let mut other = written.clone();
        other["schema"] = serde_json::json!(SPEC_SCHEMA + 1);
        fs::write(&path, serde_json::to_vec(&other).unwrap()).unwrap();
        assert!(read_spec(state, "agent-a").is_none());

        let mut before = written;
        before.as_object_mut().unwrap().remove("schema");
        fs::write(&path, serde_json::to_vec(&before).unwrap()).unwrap();
        assert_eq!(read_spec(state, "agent-a").unwrap().image, spec.image);
    }

    // TEST_SCENARIO: a spec is read back by a later process, so it is checked on the way out and not only on the way in. A reference that could name something outside the cache is refused however it came to be on disk — the file is as untrusted as the request that made it.
    #[test]
    fn a_spec_naming_an_image_that_could_escape_the_cache_does_not_read_back() {
        let dir = TempDir::new("state");
        let state = dir.path();
        fs::create_dir_all(state.join("agent-a")).unwrap();

        let write = |image: &str| {
            let spec = MachineSpec {
                image: image.to_string(),
                ..Default::default()
            };
            fs::write(
                state.join("agent-a").join(SPEC_FILE),
                serde_json::to_vec(&spec).unwrap(),
            )
            .unwrap();
        };

        write("quay.io/x/vm:1");
        assert_eq!(read_spec(state, "agent-a").unwrap().image, "quay.io/x/vm:1");

        write("../../etc/passwd");
        assert!(
            read_spec(state, "agent-a").is_none(),
            "a traversal in the reference"
        );

        write("quay.io/x/../../../vm:1");
        assert!(
            read_spec(state, "agent-a").is_none(),
            "and one buried inside a plausible one"
        );

        write("has space");
        assert!(read_spec(state, "agent-a").is_none());

        fs::write(state.join("agent-a").join(SPEC_FILE), b"not json").unwrap();
        assert!(read_spec(state, "agent-a").is_none());
    }

    // TEST_SCENARIO: a spec's env carries the values of the Agent's secretRef Secret, which the controller copies in whole, so this file holds secret material in plaintext — and it is the only piece of machine state that does. An ordinary write takes the process umask and lands world-readable, which is what every other file here is and what this one must not be. It is written 0600 and nothing else here is; the mode is asserted rather than assumed, because nothing downstream would notice it drifting.
    #[test]
    fn the_spec_is_not_readable_by_anyone_but_the_runner() {
        let dir = TempDir::new("state");
        fs::create_dir_all(dir.path().join("agent-a")).unwrap();

        write_spec(
            dir.path(),
            "agent-a",
            &MachineSpec {
                image: "quay.io/x/vm:1".into(),
                env: [("ANTHROPIC_API_KEY".to_string(), "sk-secret".to_string())]
                    .into_iter()
                    .collect(),
                ..Default::default()
            },
        )
        .unwrap();

        let mode = fs::metadata(dir.path().join("agent-a").join(SPEC_FILE))
            .unwrap()
            .permissions()
            .mode()
            & 0o777;
        assert_eq!(
            mode, 0o600,
            "the machine's secrets are readable by every uid on the node"
        );
    }

    // TEST_SCENARIO: the stored spec says what shape a machine has, never whether it should be up. A runner restarting reads these files to learn what it is running, and one that believed a stale running flag would start machines their owner had stopped.
    #[test]
    fn a_stored_spec_never_says_the_machine_should_be_running() {
        let dir = TempDir::new("state");
        fs::create_dir_all(dir.path().join("agent-a")).unwrap();

        write_spec(
            dir.path(),
            "agent-a",
            &MachineSpec {
                image: "quay.io/x/vm:1".into(),
                memory_mib: 2048,
                running: true,
                ..Default::default()
            },
        )
        .unwrap();

        let read = read_spec(dir.path(), "agent-a").unwrap();
        assert!(
            !read.running,
            "the running flag was stored and would outlive the intent that set it"
        );
        assert_eq!(
            read.memory_mib, 2048,
            "while the shape is what the file is for"
        );
    }

    // TEST_SCENARIO: the controller sends the machine's registry credential on every spec, so that the runner can fetch a private image. The credential is for the fetch only. A stored spec that kept it would put a registry credential on the state volume for as long as the machine exists.
    #[test]
    fn a_stored_spec_never_keeps_the_registry_credential() {
        let dir = TempDir::new("state");
        fs::create_dir_all(dir.path().join("agent-a")).unwrap();

        write_spec(
            dir.path(),
            "agent-a",
            &MachineSpec {
                image: "quay.io/x/vm:1".into(),
                pull_auths: vec!["{\"auths\":{\"quay.io\":{\"auth\":\"c2VjcmV0\"}}}".into()],
                ..Default::default()
            },
        )
        .unwrap();

        let body = fs::read_to_string(dir.path().join("agent-a").join(SPEC_FILE)).unwrap();
        assert!(
            !body.contains("c2VjcmV0") && !body.contains("pullAuth"),
            "the registry credential was stored with the spec: {body}"
        );
    }

    // TEST_SCENARIO: ports are allocated from what the other machines' files say, not from memory, because the runner is restarted and the machines are not. A machine that already has one keeps it — a restart that reassigned ports would publish a machine somewhere its controller is not looking.
    #[test]
    fn a_port_is_allocated_around_the_ones_on_disk_and_never_reassigned() {
        let dir = TempDir::new("state");
        let state = dir.path();
        for id in ["agent-a", "agent-b"] {
            fs::create_dir_all(state.join(id)).unwrap();
        }

        let first = allocate_port(state, "agent-a", 31000..=31001).unwrap();
        let second = allocate_port(state, "agent-b", 31000..=31001).unwrap();
        assert_eq!(
            (first, second),
            (31000, 31001),
            "each machine gets one of the range"
        );

        assert_eq!(
            allocate_port(state, "agent-a", 31000..=31001).unwrap(),
            31000,
            "a machine that has a port keeps it rather than being moved"
        );

        fs::create_dir_all(state.join("agent-c")).unwrap();
        assert!(
            allocate_port(state, "agent-c", 31000..=31001).is_err(),
            "a full range is refused rather than doubling up on a published port"
        );
    }

    // TEST_SCENARIO: a port belongs to a machine that exists. The server writes the share before it ever allocates, so the directory is always there by then; a port file written into a directory this function had created itself would leave something `machine_ids` reads as a machine — holding a port, counted by the allocator, with no spec and no share behind it.
    #[test]
    fn a_machine_that_was_never_set_up_gets_no_port_and_no_directory() {
        let dir = TempDir::new("state");

        assert!(
            allocate_port(dir.path(), "agent-a", 31000..=31001).is_err(),
            "a port was allocated for a machine that does not exist"
        );
        assert!(
            !dir.path().join("agent-a").exists(),
            "and the allocation invented the machine's directory"
        );
        assert!(machine_ids(dir.path()).unwrap().is_empty());
    }

    // TEST_SCENARIO: a directory counts as a machine when its state is there, and a lookup that failed is not evidence that it is not: only NotFound says so. Read the other way, a share this cannot inspect would hide a machine from adoption, from admission and from every machine the runner stops, so it is answered as present.
    #[test]
    fn a_machine_whose_state_cannot_be_inspected_is_still_a_machine() {
        let dir = TempDir::new("state");
        let state = dir.path();
        let exits = state.join(EXIT_RECORDS);
        fs::create_dir_all(&exits).unwrap();
        fs::write(exits.join("4242"), "1\n9").unwrap();
        // TEST_SCENARIO: a lookup no metadata call can resolve: the share points at itself
        std::os::unix::fs::symlink(crate::share::SHARE_DIR, exits.join(crate::share::SHARE_DIR))
            .unwrap();

        assert!(
            machine_ids(state).unwrap().contains(EXIT_RECORDS),
            "a machine whose state could not be inspected was left out of the inventory"
        );
    }

    // TEST_SCENARIO: a runner reads its machines off the disk, so whatever else is in the state directory must not read as one. That includes the names it would itself refuse, which is what stops a stray directory becoming a machine nothing can address.
    #[test]
    fn only_directories_named_like_machines_read_as_machines() {
        let dir = TempDir::new("state");
        let state = dir.path();
        fs::create_dir_all(state.join("agent-a")).unwrap();
        fs::create_dir_all(state.join("Not-A-Machine")).unwrap();
        fs::write(state.join("agent-b"), "a file, not a machine").unwrap();

        assert_eq!(
            machine_ids(state).unwrap(),
            ["agent-a".to_string()].into_iter().collect::<BTreeSet<_>>()
        );

        assert!(
            machine_ids(&state.join("never-created"))
                .unwrap()
                .is_empty(),
            "a runner that has made no machine yet has none, rather than failing to say"
        );
    }
}
