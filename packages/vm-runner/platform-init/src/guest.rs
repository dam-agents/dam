// UNIT_BOUNDARY_DESCRIPTION: the whole contract between the runner and the inside of its machines. The runner writes the share at these paths, and platform-init, which is the machine's entrypoint, reads it and lays out the disk by them. Both link this one file, so the contract exists once. Nothing here is configurable: nothing about a machine's storage varies per agent, so there is no plan to write and none to parse. Nothing in the agent's home is ever read as instructions, and nothing there is ever run.
use std::path::{Path, PathBuf};

pub const SHARE_PATH: &str = "/platform";
pub const INIT_PATH: &str = "/platform/init";
pub const SHARE_CA_DIR: &str = "/platform/ca";

// UNIT_BOUNDARY_DESCRIPTION: platform-runc, the OCI runtime wrapper that gives every container started inside a machine the platform CA. The image's entrypoint points docker and k3s at this path, so it is part of the contract the runner writes the share by.
pub const RUNC_PATH: &str = "/platform/runc";

// UNIT_BOUNDARY_DESCRIPTION: the runner writes this file into the share once this machine has booted with its home on the disk, and never removes it. smolvm formats a storage disk it cannot mount, and a formatted disk looks exactly like a disk that was never seeded. Without this file platform-init would seed a fresh home on it and boot as if nothing was lost. With it, platform-init knows the home must already be there, and refuses to boot when it is not.
pub const SEEDED_PATH: &str = "/platform/seeded";

// UNIT_BOUNDARY_DESCRIPTION: the runner writes this file into the share before every boot: one line that names the image the boot runs. For an image tree on the runner's host it also holds the tree's inode and mtime, because a tree staged again under the same name is a new image. platform-init keeps the machine's root only while this line is the one it recorded for that root. A share without it, from a runner older than this file, names no image, and the root is then fresh.
pub const IMAGE_PATH: &str = "/platform/image";

// UNIT_BOUNDARY_DESCRIPTION: the runner writes this file into the share before a boot whose tree was unpacked without privilege: one line, the uid and gid the stager gave every file because it could not give the image's own. platform-init reads it to map that owner to the guest's root, and a share without it, which is every tree unpacked as root, keeps the owners the image names. It is a positive record and never a guess: a tree's top directory owner says nothing about who unpacked the files below it.
pub const UNPACKED_AS_PATH: &str = "/platform/unpacked-as";

// UNIT_BOUNDARY_DESCRIPTION: the runner keeps this file in the share while the owner's claim, which holds every machine disk of the owner, is short of room. A guest sees its own disk as free while the claim under it fills, so this is how it learns to give back what it keeps only as scratch; the runner removes it once the claim has room again.
pub const STORAGE_SHORT_PATH: &str = "/platform/storage-short";

// UNIT_BOUNDARY_DESCRIPTION: the runner keeps this file in the share with the bytes this machine's guest may still add to the owner's claim: one line, an id that changes with every look at the claim, and the bytes. A guest's disk is sized at the whole claim and sparse, so without it the guest sees its disk free while the claim under it fills, and once the claim has no block left its writes fail as a broken disk would, under every other agent of the owner too. A share without it, from an older runner, holds the guest to nothing.
pub const STORAGE_ROOM_PATH: &str = "/platform/storage-room";

// UNIT_BOUNDARY_DESCRIPTION: where the storage guard says, in words, what it holds back and why: the guard is unnamed files PID 1 keeps open, so an agent that compares `df` with `du`, or lists the deleted files PID 1 holds, otherwise finds tens of GiB it cannot account for and takes them for a leak. The guard's directory on the disk (STORAGE_GUARD_DIR) carries the same name, so the path the deleted files show leads here. /run is the guest's tmpfs, so the note costs the disk nothing and goes with the boot.
pub const STORAGE_GUARD_NOTE: &str = "/run/storage-guard.txt";
pub const STORAGE_GUARD_DIR: &str = "storage-guard";

// UNIT_BOUNDARY_DESCRIPTION: the words platform-init adds to its console line for an entrypoint that exited with the agent's home nearly full, and to a boot it stops because the disk had no space or inode left, which is how the runner, reading the console from the host, tells a full home from any other crash. Nearly full is less than HOME_FULL_BYTES free, the agent runtime's own threshold for exiting on a full home, or fewer than HOME_FULL_INODES inodes. GUEST_FULL, GUEST_NEARLY_FULL and GUEST_ROOM mark what the storage guard leaves the agent while it goes on running, which the exit and the refusal cannot: its writes fail with no space left, it may write a little more before they do, and its storage has given it room again. Every one of the three carries its word, since the runner tells from the last word in the console whether an agent's writes are failing now, and it has to hear the ones that say they are not. The words are distinct from HOME_FULL's so a line about a running agent is never read as a boot that failed.
pub const HOME_FULL: &str = "the agent's home is full";
pub const GUEST_FULL: &str = "the agent's home is full while the agent runs";
pub const GUEST_NEARLY_FULL: &str = "the agent's home is nearly full while the agent runs";
pub const GUEST_ROOM: &str = "the agent's home has room to write again";
pub const HOME_FULL_BYTES: u64 = 64 << 20;
pub const HOME_FULL_INODES: u64 = 4096;

// UNIT_BOUNDARY_DESCRIPTION: where the image expects the platform's MITM CA. The share carries it and platform-init binds it here, so an image's own trust setup is the same sequence on both backends.
pub const GUEST_CA_DIR: &str = "/etc/platform/ca";
pub const GUEST_CA_FILE: &str = "/etc/platform/ca/ca.crt";

// UNIT_BOUNDARY_DESCRIPTION: DISK_PATH is where platform-init puts the platform's part of the storage disk in the image's root while it boots, a name that is not "workspace" — which in this platform means the directory inside an agent's HOME. DISK_ROOT_DIR is the directory smolvm's guest agent gave containers, the platform's root on a disk from before the subvolume layout; a disk that holds it at its top is refused. The rest of the disk never reaches the image: the image reaches the disk only here and through HOME.
pub const DISK_PATH: &str = "/mnt/platform";
pub const DISK_ROOT_DIR: &str = "workspace";

// UNIT_BOUNDARY_DESCRIPTION: where /sbin/init in the agent rootfs, platform-init in its first stage, mounts the share before it executes the share's init, which is the platform-init of the runner release. The agent rootfs is read-only and /mnt is its empty directory, so the release's platform-init starts with the share already there.
pub const STAGE0_SHARE: &str = "/mnt";

// UNIT_BOUNDARY_DESCRIPTION: what the guest runs: the image's command, its env with the platform's on top, and its working directory. The runner writes it into the share before every boot, from the machine's record, and platform-init reads it as the guest's init: no smolvm guest agent stands between them to hand them over.
pub const LAUNCH_FILE: &str = "launch.json";

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub struct Launch {
    pub command: Vec<String>,
    pub env: Vec<(String, String)>,
    pub workdir: Option<String>,
}

// UNIT_BOUNDARY_DESCRIPTION: the guest vsock ports of the link, the same on every machine. smolvm maps a machine's published sockets to ports from 6100 up, in their order, and the runner publishes the dial socket first and the accept socket second, so a guest dials the host on 6100 and the init accepts on 6101; each VMM has a vsock device of its own, so two machines never meet but through the runner. The init serves each accepted connection itself, so the link needs nothing from the image.
pub const LINK_VSOCK_PORT: u32 = 6100;
pub const LINK_ACCEPT_VSOCK_PORT: u32 = 6101;
// UNIT_BOUNDARY_DESCRIPTION: the launch env that makes a machine an Environment: the id of the agent that owns it, which the controller sets. An Environment never dials.
pub const ENVIRONMENT_OF_ENV: &str = "PLATFORM_ENVIRONMENT_OF";
// UNIT_BOUNDARY_DESCRIPTION: the launch env naming the one agent that may open the link into this machine, which the controller sets: an Environment's owning agent, or a sub-agent's driver. The runner admits a link into the machine only from that agent, and the init accepts the link only when it is set, or when the machine is an Environment of an older controller, which named no one but its owner.
pub const LINK_FROM_ENV: &str = "PLATFORM_LINK_FROM";
// UNIT_BOUNDARY_DESCRIPTION: the one guest path a machine keeps. It is fixed rather than configured — the image bakes this home into its user and the controller sets it as HOME on both backends — which is what lets the whole storage model be a constant instead of a plan the runner has to write and the guest has to parse.
pub const AGENT_HOME: &str = "/home/agent";

// UNIT_BOUNDARY_DESCRIPTION: the disk's two namespaces. The agent's home is mirrored under AGENT_DIR and the platform's own per-machine state lives under SYSTEM_DIR, so an image whose home happens to contain a `log` directory cannot overwrite the boot log — which a flat layout could not prevent, because the disk root would hold both.
pub const AGENT_DIR: &str = "agent";
pub const SYSTEM_DIR: &str = "system";

// UNIT_BOUNDARY_DESCRIPTION: the system store that holds the upper and work layers of the root the image boots on. platform-init keeps the upper layer while the machine boots the same image, and empties it when the image changes or is unknown, so what the image writes outside HOME lasts as long as that image, and an old image's changes never lie over a new one. The work layer is overlayfs scratch and is emptied on every boot.
pub const ROOTFS_DIR: &str = "rootfs";

// UNIT_BOUNDARY_DESCRIPTION: the system store file that says which layout the disk is in: one decimal version on one line. Every disk carries one from its first boot, so a boot reads which layout a disk is in, instead of guessing from what the disk happens to hold. A disk from before the file existed that the storage mount boots is in LAYOUT_VERSION, and is marked as such on its next boot.
pub const LAYOUT_FILE: &str = "layout";
// UNIT_BOUNDARY_DESCRIPTION: the one layout platform-init boots, version 2: the root is the whole btrfs filesystem, and AGENT_DIR and SYSTEM_DIR are subvolumes. The root's layers under ROOTFS_DIR stay plain directories of SYSTEM_DIR: overlayfs renames from its work layer into its upper one, which btrfs refuses across subvolumes. Version 1, the platform's root as DISK_ROOT_DIR with plain directories, is refused.
pub const LAYOUT_VERSION: u32 = 2;

pub fn agent_store(root: &Path) -> PathBuf {
    root.join(AGENT_DIR)
}

pub fn system_store(root: &Path, name: &str) -> PathBuf {
    root.join(SYSTEM_DIR).join(name)
}

#[cfg(test)]
mod tests {
    use super::*;

    // TEST_SCENARIO: the agent home is the one guest path the controller also names: it sets HOME to it in the agent's environment, and platform-init bind-mounts the disk there. The two are in different languages, so neither can import the other's constant. Both sides instead read the same fixture, and a rename on either side fails its own test rather than a machine that mounts a home nobody uses.
    #[test]
    fn the_agent_home_is_the_one_the_controller_sets() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../contract/guest.json");
        let fixture: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {path}: {e}")),
        )
        .expect("the guest fixture is JSON");
        assert_eq!(fixture["agentHome"], AGENT_HOME);
    }

    // TEST_SCENARIO: platform-runc reads the CA from the same guest path the controller puts in the agent's environment. A CA file named differently on this side is a wrapper that finds nothing and starts every container without the CA, silently.
    #[test]
    fn the_ca_file_is_the_one_the_controller_names() {
        let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../contract/guest.json");
        let fixture: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(path).unwrap_or_else(|e| panic!("reading {path}: {e}")),
        )
        .expect("the guest fixture is JSON");
        assert_eq!(fixture["caFile"], GUEST_CA_FILE);
        assert_eq!(
            Path::new(GUEST_CA_FILE).parent(),
            Some(Path::new(GUEST_CA_DIR))
        );
    }

    // TEST_SCENARIO: the share is mounted at SHARE_PATH, and the runner writes the init, the CA directory, the image record and platform-runc directly below it. A path that left the share would be one the runner never writes, and the guest would boot with no init, no CA, the image's home where the agent's own was meant to be, a root it cannot tell it may keep, or containers that never get the CA.
    #[test]
    fn the_share_paths_are_inside_the_share() {
        for path in [
            INIT_PATH,
            SHARE_CA_DIR,
            SEEDED_PATH,
            IMAGE_PATH,
            UNPACKED_AS_PATH,
            RUNC_PATH,
        ] {
            let parent = Path::new(path).parent().expect("a share path has a parent");
            assert_eq!(
                parent,
                Path::new(SHARE_PATH),
                "{path} is not directly in the share"
            );
        }
    }

    #[test]
    fn the_disk_keeps_the_agent_and_the_platform_apart() {
        let root = Path::new(DISK_PATH);
        assert_eq!(agent_store(root), Path::new("/mnt/platform/agent"));
        assert_eq!(
            system_store(root, "log"),
            Path::new("/mnt/platform/system/log")
        );
        assert_eq!(
            system_store(root, ROOTFS_DIR),
            Path::new("/mnt/platform/system/rootfs")
        );
        assert_eq!(
            system_store(root, LAYOUT_FILE),
            Path::new("/mnt/platform/system/layout")
        );
    }
}
