use std::fs;
use std::io;
use std::path::Path;

use crate::api::MachineSpec;
use crate::files;
use crate::state::machine_dir;

// UNIT_BOUNDARY_DESCRIPTION: the one thing a machine gets from its runner other than its disks. It holds platform-init, which is the machine's entrypoint, the CA the guest must trust, and platform-runc, the runtime wrapper that gives the containers the guest starts that same CA. It is a live host directory, and the command line naming it is fixed when the machine is created, so rewriting the share is how a CA the controller has rotated becomes the CA the next boot trusts — there is no other way to reach inside a machine that already exists. platform-init is copied rather than linked because the guest reads this directory through the VMM, which has no host filesystem to follow a link into.

// UNIT_BOUNDARY_DESCRIPTION: the share's name inside a machine's state directory. The guest sees it mounted at guest::SHARE_PATH, so this name is private to the host side, while everything below it is the contract platform-init reads.
pub const SHARE_DIR: &str = "share";

pub const CA_DIR: &str = "ca";

pub const CA_FILE: &str = "ca.crt";
pub const INIT_FILE: &str = "init";
pub const RUNC_FILE: &str = "runc";

// UNIT_BOUNDARY_DESCRIPTION: the share's record that this machine's disk has held the agent's home, which platform-init reads at guest::SEEDED_PATH. The runner writes it the first time the machine's guest answers, which it does only after platform-init has put the home on the disk, and nothing removes it but the machine's delete: its whole point is to outlive a home that smolvm formatted away.
pub const SEEDED_FILE: &str = "seeded";

// UNIT_BOUNDARY_DESCRIPTION: what a runner from before the seed endpoint retired left in a share: the expectation its guest would still honour on a rollback, and the upload a killed runner staged beside the seed. Cleared on every write of the share, which can go once no share carries them; the seed itself is left, since only the runner that uploaded it removes it.
const RETIRED_SHARE_FILES: [&str; 2] = ["seed-expected", "seed.tar.new"];

// UNIT_BOUNDARY_DESCRIPTION: the share's record of the image the boot about to run boots, which platform-init reads at guest::IMAGE_PATH to decide whether the machine keeps its root. A start writes it, not write_share, because every boot passes a start and the image a start boots is the one in smolvm's record at that moment.
pub const IMAGE_FILE: &str = "image";

// UNIT_BOUNDARY_DESCRIPTION: the stager's record of an unprivileged unpack, copied into the share for a boot whose tree carries one, and removed for a tree that does not. platform-init reads it at guest::UNPACKED_AS_PATH: one line, the uid and gid the stager gave every file of the tree. A start copies it rather than trusting the tree's own metadata, because a privileged unpack can leave a foreign-owned top directory over files it kept root's, and only a stager's own record says the whole tree belongs to one owner.
pub const UNPACKED_AS_FILE: &str = "unpacked-as";

// UNIT_BOUNDARY_DESCRIPTION: the share's mark that the owner's claim is short of room, which platform-init reads at guest::STORAGE_SHORT_PATH: one line, the id of the runner's request to give back scratch and the bytes asked of this machine. write_share leaves it alone: the runner's storage check owns it, and sets, replaces or clears it in every machine's share at each look.
pub const STORAGE_SHORT_FILE: &str = "storage-short";

// UNIT_BOUNDARY_DESCRIPTION: the share's grant of the bytes this machine's guest may still add to the owner's claim, which platform-init reads at guest::STORAGE_ROOM_PATH: one line, an id new at every look and the bytes. The runner's storage check owns it and gives a machine that is up a new grant at each look, a grant of nothing included, since platform-init counts the guest's writes from it; it leaves a stopped machine's grant of nothing as it is, and removes it when the claim cannot be measured, so a guest is never held to a grant nobody renews.
pub const STORAGE_ROOM_FILE: &str = "storage-room";

// UNIT_BOUNDARY_DESCRIPTION: the bytes a machine's share grants its guest now, as platform-init reads them, or nothing while the share holds no grant: a look asks this before it writes a grant it has already written.
pub fn granted_room(share: &Path) -> Option<u64> {
    fs::read_to_string(share.join(STORAGE_ROOM_FILE))
        .ok()?
        .split_whitespace()
        .nth(1)?
        .parse()
        .ok()
}

pub fn grant_storage_room(share: &Path, grant: Option<&str>) -> io::Result<()> {
    let file = share.join(STORAGE_ROOM_FILE);
    match grant {
        None => remove_if_present(&file),
        Some(grant) => files::write(&file, grant.as_bytes(), CA_MODE),
    }
}

// UNIT_BOUNDARY_DESCRIPTION: the modes the share's CA is written with, stated rather than left to the umask: an install with a tighter umask would otherwise give the guest a CA directory it cannot traverse, and two installs would write one machine's share differently.
pub const CA_DIR_MODE: u32 = 0o755;
pub const CA_MODE: u32 = 0o644;

// UNIT_BOUNDARY_DESCRIPTION: platform-init is exec'd by the guest, so the executable bit is not cosmetic: a machine handed a share whose init cannot run boots with its disk unmounted and no agent in it. The mode is set on the staged file after the copy as well as at create, because a create does not change the mode of a file that already exists — and a scratch file left behind by a killed runner is exactly the one that already exists.
pub const INIT_MODE: u32 = 0o755;

pub fn write_share(
    state_dir: &Path,
    id: &str,
    spec: &MachineSpec,
    init: Option<&Path>,
    runc: Option<&Path>,
) -> anyhow::Result<()> {
    let base =
        machine_dir(state_dir, id).ok_or_else(|| anyhow::anyhow!("invalid machine id {id:?}"))?;
    let share = base.join(SHARE_DIR);
    let ca = share.join(CA_DIR);
    files::create_dir(&ca, CA_DIR_MODE)?;
    for retired in RETIRED_SHARE_FILES {
        remove_if_present(&share.join(retired))?;
    }
    files::write(&ca.join(CA_FILE), spec.ca_cert.as_bytes(), CA_MODE)?;
    copy_init(init, &share.join(INIT_FILE))?;
    match runc {
        Some(runc) => copy_executable(runc, &share.join(RUNC_FILE), "platform-runc"),
        None => Ok(()),
    }
}

pub fn mark_storage_short(share: &Path, request: Option<&str>) -> io::Result<()> {
    let mark = share.join(STORAGE_SHORT_FILE);
    let Some(request) = request else {
        return remove_if_present(&mark);
    };
    if fs::read_to_string(&mark).is_ok_and(|text| text == request) {
        return Ok(());
    }
    files::write(&mark, request.as_bytes(), CA_MODE)
}

pub fn seeded(share: &Path) -> bool {
    share.join(SEEDED_FILE).exists()
}

// UNIT_BOUNDARY_DESCRIPTION: writes the seeded record. platform-init reads only that it is there, whatever it holds, so a disk that held a home is refused a fresh one by any boot.
pub fn record_seeded(share: &Path) -> anyhow::Result<()> {
    files::write(&share.join(SEEDED_FILE), b"", CA_MODE)?;
    tracing::info!(share = %share.display(), "the storage disk holds a home; a boot that finds it gone is refused from now on");
    Ok(())
}

pub fn copy_init(init: Option<&Path>, to: &Path) -> anyhow::Result<()> {
    let init = init.ok_or_else(|| {
        anyhow::anyhow!(
            "no platform-init binary configured, so a machine would boot with its disk unmounted"
        )
    })?;
    copy_executable(init, to, "platform-init")
}

fn copy_executable(from: &Path, to: &Path, what: &str) -> anyhow::Result<()> {
    let mut source = fs::File::open(from).map_err(|e| anyhow::anyhow!("reading {what}: {e}"))?;
    files::write_with(to, INIT_MODE, |destination| {
        io::copy(&mut source, destination).map(|_| ())
    })?;
    Ok(())
}

fn remove_if_present(path: &Path) -> io::Result<()> {
    match fs::remove_file(path) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::guest;
    use crate::testdir::TempDir;
    use std::os::unix::fs::PermissionsExt;

    // TEST_SCENARIO: the share is the one place the host and the inside of a machine meet on a path. The host writes this layout and platform-init reads it at the paths in guest.rs, so the two are one contract written in two places: a share whose CA sits somewhere else is a guest that trusts nothing the platform signed, and an init at another name is a machine that boots with no agent in it.
    #[test]
    fn the_share_holds_what_the_guest_goes_looking_for() {
        assert_eq!(
            guest::INIT_PATH,
            format!("{}/{INIT_FILE}", guest::SHARE_PATH),
            "platform-init is fetched from a path this module does not write"
        );
        assert_eq!(
            guest::SHARE_CA_DIR,
            format!("{}/{CA_DIR}", guest::SHARE_PATH),
            "the guest binds a CA directory this module does not write"
        );
        assert_eq!(
            guest::RUNC_PATH,
            format!("{}/{RUNC_FILE}", guest::SHARE_PATH),
            "the image points its container runtimes at a wrapper this module does not write"
        );
        assert_eq!(
            guest::SEEDED_PATH,
            format!("{}/{SEEDED_FILE}", guest::SHARE_PATH),
            "the guest looks for the seeded record where this module does not write it"
        );
        assert_eq!(
            guest::IMAGE_PATH,
            format!("{}/{IMAGE_FILE}", guest::SHARE_PATH),
            "the guest looks for the image record where a start does not write it"
        );
        assert_eq!(
            guest::STORAGE_SHORT_PATH,
            format!("{}/{STORAGE_SHORT_FILE}", guest::SHARE_PATH),
            "the guest looks for the storage mark where the runner does not set it"
        );
        assert_eq!(
            guest::STORAGE_ROOM_PATH,
            format!("{}/{STORAGE_ROOM_FILE}", guest::SHARE_PATH),
            "the guest looks for its storage grant where the runner does not write it"
        );
    }

    // TEST_SCENARIO: a share written by a runner from before the seed endpoint retired still holds the seed expectation its old guest would honour and the upload a killed runner staged beside the seed. A rollback would honour a stale expectation, and the staged upload would hold the claim for ever, so every write of the share clears both. The seed itself stays: only the runner that uploaded it removes it.
    #[test]
    fn a_share_rewrite_clears_what_pre_retirement_runners_left() {
        let dir = TempDir::new("retired-share-files");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"init").unwrap();
        let spec = MachineSpec {
            ca_cert: "ca".into(),
            ..Default::default()
        };
        write_share(dir.path(), "agent-a", &spec, Some(&init), None).unwrap();
        let share = dir.path().join("agent-a").join(SHARE_DIR);
        for retired in RETIRED_SHARE_FILES {
            fs::write(share.join(retired), b"left by an older runner").unwrap();
        }
        fs::write(share.join("seed.tar"), b"a home").unwrap();

        write_share(dir.path(), "agent-a", &spec, Some(&init), None).unwrap();

        for retired in RETIRED_SHARE_FILES {
            assert!(
                !share.join(retired).exists(),
                "{retired} outlived the rewrite of the share"
            );
        }
        assert_eq!(
            fs::read(share.join("seed.tar")).unwrap(),
            b"a home",
            "the rewrite removed the seed a runner from before the retirement uploaded"
        );
    }

    // TEST_SCENARIO: the seeded record is what lets platform-init refuse a disk smolvm has reformatted, so it must survive everything the share goes through while the machine exists: every ensure rewrites the share, and a rewrite that dropped the record would let the next boot seed a fresh home over the lost one without a word.
    #[test]
    fn the_seeded_record_outlives_every_rewrite_of_the_share() {
        let dir = TempDir::new("seeded");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"init").unwrap();
        let spec = MachineSpec {
            ca_cert: "ca".into(),
            ..Default::default()
        };
        write_share(dir.path(), "agent-a", &spec, Some(&init), None).unwrap();
        let share = dir.path().join("agent-a").join(SHARE_DIR);
        assert!(!seeded(&share));

        record_seeded(&share).unwrap();
        write_share(dir.path(), "agent-a", &spec, Some(&init), None).unwrap();
        assert!(seeded(&share));
        assert_eq!(
            mode_of(&share.join(SEEDED_FILE)),
            CA_MODE,
            "the guest reads it"
        );
    }

    // TEST_SCENARIO: the share's CA file is not named only between this module and platform-init. The controller puts the guest's CA file in the agent's own environment as NODE_EXTRA_CA_CERTS, and platform-init binds the share's ca directory to exactly that guest path. So the file name is an end-to-end contract: rename it on this side and the agent's runtime is pointed at a file that is not there, which fails as every outbound TLS call refusing the platform's own certificate. The controller's tests hold its environment to the same fixture.
    #[test]
    fn the_ca_is_named_what_the_agents_environment_points_at() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/contract/guest.json");
        let fixture: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {path}: {e}")),
        )
        .expect("the guest fixture is JSON");
        assert_eq!(
            fixture["caFile"],
            format!("{}/{CA_FILE}", guest::GUEST_CA_DIR),
            "the agent's environment names a CA file the share does not write"
        );
    }

    // TEST_SCENARIO: a runner outside the cluster has the guest reach its gateway at the guest's own gateway address, which smolvm relays to the host's loopback. The controller writes that address into the agent's proxy settings and cannot read smolvm's default, so both are held to the fixture: a proxy on any other address is one the guest can never reach.
    #[test]
    fn the_gateway_address_is_the_one_smolvm_gives_its_guests() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/contract/guest.json");
        let fixture: serde_json::Value = serde_json::from_str(
            &fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {path}: {e}")),
        )
        .expect("the guest fixture is JSON");
        assert_eq!(
            fixture["gatewayAddress"],
            smolvm_network::GuestNetworkConfig::default()
                .gateway_ip
                .to_string()
        );
    }

    // TEST_SCENARIO: the modes the share is written with, stated rather than taken from whatever umask the runner happens to run under. A tighter umask would otherwise give the guest a CA directory it cannot traverse.
    #[test]
    fn the_share_is_written_with_stated_modes_rather_than_the_umask() {
        let dir = TempDir::new("modes");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"init").unwrap();
        write_share(
            dir.path(),
            "agent-a",
            &MachineSpec {
                ca_cert: "ca".into(),
                ..Default::default()
            },
            Some(&init),
            None,
        )
        .unwrap();

        let share = dir.path().join("agent-a").join(SHARE_DIR);
        assert_eq!(mode_of(&share.join(CA_DIR)), 0o755);
        assert_eq!(mode_of(&share.join(CA_DIR).join(CA_FILE)), 0o644);
    }

    // TEST_SCENARIO: what a machine is given. The CA is what the controller sent, and init is a copy of the configured binary that the guest can actually exec — the mode is asserted because nothing on this side would notice it missing, and the machine that does notice comes up with its disk unmounted.
    #[test]
    fn a_share_carries_the_ca_and_an_init_that_can_run() {
        let dir = TempDir::new("carries");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"#!/bin/true\n").unwrap();

        write_share(
            dir.path(),
            "agent-a",
            &MachineSpec {
                ca_cert: "-----BEGIN CERTIFICATE-----\nfirst\n".into(),
                ..Default::default()
            },
            Some(&init),
            None,
        )
        .unwrap();

        let share = dir.path().join("agent-a").join(SHARE_DIR);
        assert_eq!(
            fs::read_to_string(share.join(CA_DIR).join(CA_FILE)).unwrap(),
            "-----BEGIN CERTIFICATE-----\nfirst\n"
        );
        assert_eq!(fs::read(share.join(INIT_FILE)).unwrap(), b"#!/bin/true\n");
        assert_eq!(
            mode_of(&share.join(INIT_FILE)),
            INIT_MODE,
            "the guest execs this file"
        );
    }

    // TEST_SCENARIO: the share is rewritten on every ensure, and that is the only way a rotated CA reaches a machine that already exists — the command line naming the share was fixed when the machine was created. A rewrite that kept the first CA would leave long-lived machines trusting a certificate the platform has retired, which shows up as every egress failing at once, long after the rotation.
    #[test]
    fn rewriting_a_share_replaces_the_ca_a_running_machine_reads() {
        let dir = TempDir::new("rotate");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"first init").unwrap();

        let share_with = |cert: &str| {
            write_share(
                dir.path(),
                "agent-a",
                &MachineSpec {
                    ca_cert: cert.into(),
                    ..Default::default()
                },
                Some(&init),
                None,
            )
            .unwrap();
        };

        share_with("old ca");
        fs::write(&init, b"second init").unwrap();
        share_with("rotated ca");

        let share = dir.path().join("agent-a").join(SHARE_DIR);
        assert_eq!(
            fs::read_to_string(share.join(CA_DIR).join(CA_FILE)).unwrap(),
            "rotated ca"
        );
        assert_eq!(
            fs::read(share.join(INIT_FILE)).unwrap(),
            b"second init",
            "and a runner that was upgraded ships its own init to the machines it inherited"
        );
    }

    // TEST_SCENARIO: a machine with no init is a machine that boots with its disk unmounted and does its work where nothing survives a stop. Both ways of not having one — none configured, and one configured that is not there — are refusals, before any machine is created.
    #[test]
    fn a_machine_that_would_have_no_entrypoint_is_refused() {
        let dir = TempDir::new("no-init");
        let to = dir.path().join("init");

        let unconfigured = copy_init(None, &to).unwrap_err().to_string();
        assert!(
            unconfigured.contains("platform-init"),
            "the refusal does not say what is missing: {unconfigured}"
        );

        let missing = copy_init(Some(&dir.path().join("absent")), &to)
            .unwrap_err()
            .to_string();
        assert!(
            missing.contains("platform-init"),
            "the refusal does not say what is missing: {missing}"
        );
        assert!(!to.exists(), "a machine was given something to exec anyway");
    }

    // TEST_SCENARIO: the share's path is the state directory joined to a name the caller chose, exactly like the machine directory it sits in, so it is refused on the same terms. A share written for `..` would put an executable and a trusted CA one level up, where the next machine created would read them.
    #[test]
    fn a_name_that_could_leave_the_state_directory_gets_no_share() {
        let dir = TempDir::new("escape");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"init").unwrap();

        assert!(
            write_share(dir.path(), "..", &MachineSpec::default(), Some(&init), None).is_err(),
            "a share was written outside the machine directory"
        );
        assert!(write_share(
            dir.path(),
            "Agent",
            &MachineSpec::default(),
            Some(&init),
            None
        )
        .is_err());
        assert!(!dir.path().join(SHARE_DIR).exists());
    }

    // TEST_SCENARIO: platform-runc is what every container runtime in the guest execs to start a container, so it arrives executable and is replaced with the runner that ships it, like init. A share without it still boots the machine: its containers only miss the CA.
    #[test]
    fn a_share_carries_a_runc_that_can_run_when_one_is_configured() {
        let dir = TempDir::new("runc");
        let init = dir.path().join("platform-init");
        fs::write(&init, b"init").unwrap();
        let runc = dir.path().join("platform-runc");
        fs::write(&runc, b"first runc").unwrap();
        let spec = MachineSpec::default();

        write_share(dir.path(), "agent-a", &spec, Some(&init), None).unwrap();
        let share = dir.path().join("agent-a").join(SHARE_DIR);
        assert!(!share.join(RUNC_FILE).exists());

        write_share(dir.path(), "agent-a", &spec, Some(&init), Some(&runc)).unwrap();
        fs::write(&runc, b"second runc").unwrap();
        write_share(dir.path(), "agent-a", &spec, Some(&init), Some(&runc)).unwrap();
        assert_eq!(fs::read(share.join(RUNC_FILE)).unwrap(), b"second runc");
        assert_eq!(
            mode_of(&share.join(RUNC_FILE)),
            INIT_MODE,
            "the guest execs this file"
        );
    }

    fn mode_of(path: &Path) -> u32 {
        fs::metadata(path).unwrap().permissions().mode() & 0o777
    }
}
