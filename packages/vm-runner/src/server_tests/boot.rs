use std::os::unix::fs::OpenOptionsExt;

use super::support::*;
use super::*;

// TEST_SCENARIO: an absent machine the controller wants running is fetched, created, published and started, in that order, and its spec, port and share are left on disk for a restarted runner to find. It boots from the unpacked tree, with the launch the image named.
#[tokio::test(flavor = "multi_thread")]
async fn an_absent_machine_is_created_and_started() {
    let h = Harness::new("create");
    let status = h.server.put("m1", spec(true)).unwrap();
    assert_eq!(status.state, STATE_CREATING);
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING);
    assert_eq!(status.port, i32::from(h.base));
    assert_eq!(h.fake.calls(), vec!["create m1", "start m1"]);

    let (image, launch) = locked(&h.fake.created).get("m1").cloned().unwrap();
    assert_eq!(PathBuf::from(image), h.entry("m1").join(ROOTFS_DIR));
    assert_eq!(launch.entrypoint, vec!["/entry"]);
    assert_eq!(launch.working_dir, "/app");

    let state = h.dir.join("machines/m1");
    assert!(state.join("spec.json").exists());
    assert_eq!(
        fs::read_to_string(state.join("port")).unwrap(),
        h.base.to_string()
    );
    assert_eq!(
        fs::read_to_string(state.join("share/ca/ca.crt")).unwrap(),
        "PEM"
    );
    assert!(state.join("share/init").exists());
    assert!(
        !read_spec(&h.dir.join("machines"), "m1").unwrap().running,
        "the stored spec must never say the machine should be running"
    );
}

// TEST_SCENARIO: a stop and a later start are the same machine: same port, same disk, no second create.
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_machine_starts_again_on_the_same_port() {
    let h = Harness::new("restart");
    h.server.put("m1", spec(true)).unwrap();
    let first = h.settle("m1").await;
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    h.server.put("m1", spec(true)).unwrap();
    let again = h.settle("m1").await;
    assert_eq!(again.state, STATE_RUNNING);
    assert_eq!(again.port, first.port);
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
}

// TEST_SCENARIO: a guest's boot costs time for every GiB of RAM it boots with, so a machine boots with the runner's boot estimate and is grown to its spec's size as soon as its start returns, on every boot: the first, and one after a stop, whose record the update set back to the spec. The grow is part of the start, so the action ends only once the machine has its size. Every start is also told that size, so a runtime that knows the boot cannot grow (a disk conversion) boots at it.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_boots_small_and_is_grown_to_its_size_on_every_boot() {
    let h = Harness::with("boot-small", |c| c.boot_mib = 1024);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    h.server.put("m1", spec(true)).unwrap();
    let again = h.settle("m1").await;
    assert_eq!(again.state, STATE_RUNNING);
    assert!(again.reason.is_empty(), "{again:?}");
    assert_eq!(
        h.fake.calls(),
        vec![
            "create m1",
            "start m1",
            "grow m1 2048",
            "stop m1",
            "update m1",
            "start m1",
            "grow m1 2048"
        ]
    );
    assert_eq!(*locked(&h.fake.booted_mib), vec![1024, 1024]);
    assert_eq!(*locked(&h.fake.start_sizes), vec![2048, 2048]);
}

// TEST_SCENARIO: a machine no larger than the boot estimate boots whole and is never grown, and so is every machine of a runner given no estimate.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_within_the_boot_estimate_boots_whole() {
    for (name, boot_mib) in [("boot-whole-larger", 4096), ("boot-whole-none", 0)] {
        let h = Harness::with(name, |c| c.boot_mib = boot_mib);
        h.server.put("m1", spec(true)).unwrap();
        assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
        assert_eq!(h.fake.calls(), vec!["create m1", "start m1"], "{name}");
        assert_eq!(*locked(&h.fake.booted_mib), vec![2048], "{name}");
    }
}

// TEST_SCENARIO: a guest that cannot grow would run with a fraction of the memory its spec and its agent count on. So a machine whose guest has not answered yet is stopped and booted again whole, in the same start, and reads running with no failure: the grow is an optimisation, never a reason for the agent not to run. The runner remembers that the machine cannot grow, so its next start boots it whole and does not pay for a small boot and a failed grow again.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_that_cannot_grow_is_booted_again_whole() {
    let h = Harness::with("grow-failed", |c| c.boot_mib = 1024);
    *locked(&h.fake.fail_grow_once) = Some("the VMM did not add the RAM".into());
    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING);
    assert!(status.reason.is_empty(), "{status:?}");
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.calls(),
        vec![
            "create m1",
            "start m1",
            "grow m1 2048",
            "stop m1",
            "start m1",
            "stop m1",
            "update m1",
            "start m1"
        ]
    );
    assert_eq!(*locked(&h.fake.booted_mib), vec![1024, 2048, 2048]);
}

// TEST_SCENARIO: the RAM a grow asks for is what most often kills the machine asking, and one kill says nothing about whether the machine can grow. So a start whose grow ended with a killed VMM fails with that death named and the OOM count it made spent, and the machine is neither booted again at its full size right after the kill nor recorded as one that cannot grow. The next ensure retries it, which boots it small and grows it again.
#[tokio::test(flavor = "multi_thread")]
async fn a_grow_whose_vmm_was_killed_is_not_booted_again_whole() {
    let cgroup = std::env::temp_dir().join(format!("vmr-grow-killed-{}", std::process::id()));
    let _ = fs::remove_dir_all(&cgroup);
    fs::create_dir_all(&cgroup).unwrap();
    counted(&cgroup, 0);
    let h = Harness::with("grow-killed", |config| {
        config.boot_mib = 1024;
        config.cgroup_dir = Some(cgroup.clone());
    });
    // TEST_SCENARIO: the kernel counts the grow's victim, and this runner last read a count of zero, so the failed start has the one kill to name its death with.
    counted(&cgroup, 1);
    *locked(&h.fake.grow_killed) = Some(libc::SIGKILL);
    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_STOPPED, "{status:?}");
    assert_eq!(status.reason, REASON_OOM_KILLED, "{status:?}");
    assert!(
        status.message.contains("free memory"),
        "the message names the memory: {status:?}"
    );
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "grow m1 2048"],
        "the machine was booted again whole after its grow was killed"
    );
    assert!(
        !h.dir.join("machines/m1").join(BOOT_WHOLE_FILE).exists(),
        "a kill was recorded as a machine that cannot grow"
    );
    // TEST_SCENARIO: the count the death owned is spent and nothing waits on another, so a later kill of another machine is not blamed on this one.
    {
        let oom = locked(&h.server.oom);
        assert!(
            oom.credits.is_empty(),
            "the count the failed start read was left unmatched"
        );
        assert!(
            !oom.holds.contains_key("m1"),
            "a hold was left for the machine"
        );
    }

    // TEST_SCENARIO: the next ensure asks for the same running machine, which starts it at the boot estimate again rather than paying for a full boot.
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(*locked(&h.fake.booted_mib), vec![1024, 1024]);
    assert_eq!(*locked(&h.fake.start_sizes), vec![2048, 2048]);
    assert_eq!(
        h.fake.calls(),
        vec![
            "create m1",
            "start m1",
            "grow m1 2048",
            "update m1",
            "start m1",
            "grow m1 2048"
        ]
    );
}

// TEST_SCENARIO: readiness does not wait for the grow, so a guest can answer, and the agent read ready, before its grow fails. A reboot then would make the agent flap and lose a prompt sent to it. So the guest is left running at its boot size, and its next start boots it whole.
#[tokio::test(flavor = "multi_thread")]
async fn a_guest_that_answered_is_not_rebooted_when_it_cannot_grow() {
    let h = Harness::with("grow-failed-answered", |c| c.boot_mib = 1024);
    *locked(&h.fake.fail_grow_once) = Some("the VMM did not add the RAM".into());
    let _guest = guest(h.base);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "grow m1 2048"]
    );
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(*locked(&h.fake.booted_mib), vec![1024, 2048]);
}

// TEST_SCENARIO: booting small changes nothing admission counts. A machine on its way up is counted at the boot estimate, as it was when it booted whole, and its spec's size stays its cap: two machines whose estimates fit are admitted while the first still boots, and a third is refused.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_booting_small_is_admitted_as_before() {
    let h = Harness::with("boot-small-capacity", |c| {
        c.memory_mib = 2500;
        c.boot_mib = 1024;
    });
    *locked(&h.fake.start_delay) = Duration::from_millis(300);
    h.server.put("m1", spec(true)).unwrap();
    h.wait_for_call("start m1").await;
    assert_eq!(
        h.server.put("m2", spec(true)).unwrap().state,
        STATE_CREATING
    );
    let refused = h.server.put("m3", spec(true)).unwrap();
    assert_eq!(refused.reason, REASON_OUT_OF_CAPACITY, "{refused:?}");
    h.settle("m1").await;
    h.settle("m2").await;
}

// TEST_SCENARIO: a machine's record names the cache tree it boots by path, read at every start. A tree gone from under a stopped machine — the image directory moved or relaid between runner releases — is resolved again when the machine next starts, its record moved to the new tree and its digest recorded again; without that the machine fails every start until its image changes, which for a hibernated agent is never. The stored spec has not changed, so nothing else may trigger it.
#[tokio::test(flavor = "multi_thread")]
async fn a_stopped_machine_whose_tree_is_gone_resolves_its_image_again() {
    let h = Harness::new("stale-tree");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let tree = h.entry("m1");
    let fetches = h.crane_calls();
    fs::remove_dir_all(&tree).unwrap();
    fs::remove_file(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING, "{status:?}");
    assert_eq!(
        h.fake.calls(),
        ["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
    assert!(h.crane_calls() > fetches, "the image was not fetched again");
    assert!(
        tree.join(ROOTFS_DIR).is_dir(),
        "the tree was not unpacked again"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR)),
        "the record was not moved to the new tree"
    );
}

// TEST_SCENARIO: only a tree that is not there makes a wake resolve the image again. A tree the runner cannot look up for another reason stops the wake before the tag is resolved and before the machine is updated or started: the tag may have moved to an image of another root generation, and booting that one would clear the machine's kept root although its own tree was never evicted. Once the tree can be looked up again, the wake boots it without resolving the tag.
#[tokio::test(flavor = "multi_thread")]
async fn a_tree_that_cannot_be_looked_up_stops_the_wake_before_the_tag_is_resolved() {
    let h = Harness::new("unreadable-tree");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let tree = h.entry("m1");
    let aside = tree.with_extension("aside");
    fs::rename(&tree, &aside).unwrap();
    fs::write(&tree, b"").unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_ne!(status.state, STATE_RUNNING, "{status:?}");
    assert!(
        status.message.contains("looking up the image tree"),
        "the wake did not stop on the failed lookup: {status:?}"
    );
    assert_eq!(h.fake.calls(), ["create m1", "start m1", "stop m1"]);

    fs::remove_file(&tree).unwrap();
    fs::rename(&aside, &tree).unwrap();
    wakes_on_its_own_tree(&h).await;
}

// TEST_SCENARIO: a machine's applied spec decides whether a wake boots the tree the machine holds or resolves the tag again, which it does when no spec is there or the spec cannot be parsed. A spec the disk fails to read is neither: the wake stops before the tag is resolved and before the machine is updated or started, since the tag may have moved to an image of another root generation. Once the spec reads again, the wake boots the machine's own tree.
#[tokio::test(flavor = "multi_thread")]
async fn a_spec_that_cannot_be_read_stops_the_wake_before_the_tag_is_resolved() {
    let h = Harness::new("spec-read-error");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let applied = h.dir.join("machines/m1/spec.json");
    let body = fs::read(&applied).unwrap();
    fs::remove_file(&applied).unwrap();
    fs::create_dir(&applied).unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_ne!(status.state, STATE_RUNNING, "{status:?}");
    assert!(
        status
            .message
            .contains("reading the machine's applied spec"),
        "the wake did not stop on the unreadable spec: {status:?}"
    );
    assert_eq!(h.fake.calls(), ["create m1", "start m1", "stop m1"]);

    fs::remove_dir(&applied).unwrap();
    fs::write(&applied, &body).unwrap();
    wakes_on_its_own_tree(&h).await;

    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::write(&applied, b"{not json").unwrap();
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR)),
        "a spec that cannot be parsed no longer resolves the image again"
    );
}

async fn wakes_on_its_own_tree(h: &Harness) {
    h.server.put("m1", spec(true)).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING, "{status:?}");
    assert_eq!(h.fake.calls().last().map(String::as_str), Some("start m1"));
    assert_eq!(
        h.fake.last_update().image,
        None,
        "the wake resolved the tag and moved the machine off its tree"
    );
}

// TEST_SCENARIO: a machine records the digest it is about to boot before it writes the spec it was asked for, so an update stopped between the two leaves a spec pinned to one digest while the record boots another tree. A wake must not reuse that tree for the pin: it is not the pinned image, and booting it can clear the pin's kept root if the two declare different generations. The wake resolves the pin again and moves the machine onto that digest's tree — for a tree of another digest, and for a staged tree that names no digest at all.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_of_a_pin_never_reuses_another_digests_tree() {
    let h = Harness::new("pin-other-tree");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let digest = format!("sha256:{}", "c".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm:1@{digest}");
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(
        h.server.put("m1", asked.clone()).unwrap().state,
        STATE_STARTING
    );
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR)),
        "the wake reused the tree another digest's record boots"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the machine was moved off the digest it pinned"
    );

    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let staged = h.dir.join("images/quay.io_x_vm_1/rootfs");
    fs::create_dir_all(&staged).unwrap();
    locked(&h.fake.images).insert("m1".to_string(), staged.to_string_lossy().into_owned());
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR)),
        "a tree that names no digest was taken for the pin"
    );
}

// TEST_SCENARIO: an entry the record names without its launch record is not booted and not asked of the cache: the wake stops with the entry it found incomplete, the machine keeps the tree it had, and its tag is never resolved, since the tag may have moved to another image while the machine slept.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_fails_clearly_when_its_entry_lost_its_record() {
    let h = Harness::new("entry-lost-record");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let entry = digest_path(&h.dir.join("images"), &digest);
    fs::write(h.dir.join("crane.log"), "").unwrap();
    fs::remove_file(entry.join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("moved"), "moved").unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("launch record"),
        "the wake did not name the record its entry lost: {woken:?}"
    );
    assert!(
        woken.message.contains("pinned to a different digest"),
        "the wake did not say what to do about the entry it cannot boot: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake asked the cache for an image instead of stopping"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the wake moved the machine off the digest it recorded"
    );
}

// TEST_SCENARIO: an image update resolves the image it asks for, whatever the record's old tree is. An entry the image it leaves lost is not read for the one it asks for, or the machine would boot the old image and record the new one as applied; and a record of that entry the disk cannot read holds no update back, since the new image is asked for by its own reference.
#[tokio::test(flavor = "multi_thread")]
async fn an_image_update_resolves_its_own_image_whatever_the_old_entry_is() {
    let h = Harness::new("update-past-old-entry");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let left = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    fs::remove_file(h.entry("m1").join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("crane.log"), "").unwrap();

    let mut next = spec(true);
    next.image = "quay.io/x/vm:2".into();
    h.server.put("m1", next.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_ne!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        left,
        "the update read the entry of the image it was leaving"
    );
    assert!(
        fs::read_to_string(h.dir.join("crane.log"))
            .unwrap()
            .lines()
            .any(|l| l.starts_with("digest quay.io/x/vm:2")),
        "the update never resolved the image it was asked for"
    );
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:2"
    );

    let mut down = next;
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let launch = h.entry("m1").join(LAUNCH_FILE);
    fs::remove_file(&launch).unwrap();
    fs::create_dir(&launch).unwrap();
    let mut third = spec(true);
    third.image = "quay.io/x/vm:3".into();
    h.server.put("m1", third).unwrap();
    assert_eq!(
        h.settle("m1").await.state,
        STATE_RUNNING,
        "a record of the old entry the disk cannot read held the update back"
    );
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:3"
    );
}

// TEST_SCENARIO: a pin whose own entry under the configured cache root was removed while the machine slept is fetched again, never refused: the entry matches the recorded pin, `image_tree` reports it gone, and the wake resolves the pin back into place.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_resolves_its_pin_when_its_old_tree_is_gone() {
    let h = Harness::new("pin-tree-gone");
    let digest = format!("sha256:{}", "b".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let entry = digest_path(&h.dir.join("images"), &digest);
    fs::remove_dir_all(&entry).unwrap();
    fs::write(h.dir.join("crane.log"), "").unwrap();

    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    assert_eq!(
        h.settle("m1").await.state,
        STATE_RUNNING,
        "a removed entry of the matching pin stopped the pin from being fetched"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(entry.join(ROOTFS_DIR))
    );
    assert_eq!(
        h.crane_log("export"),
        1,
        "the wake did not fetch the removed pin again"
    );
}

// TEST_SCENARIO: a pin whose own entry lost its launch record fails the wake with that entry named, before any staged archive of the same name is consulted: nothing is fetched, and the machine is not booted on another image.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_fails_clearly_when_its_entry_lost_its_record() {
    let h = Harness::new("pin-lost-record");
    let digest = format!("sha256:{}", "c".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let entry = digest_path(&h.dir.join("images"), &digest);
    fs::write(
        archive_path(&h.dir.join("images"), &asked.image),
        b"a docker save archive",
    )
    .unwrap();
    fs::remove_file(entry.join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("crane.log"), "").unwrap();

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("launch record"),
        "the wake did not name the record its entry lost: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake asked the cache for an image instead of stopping"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest
    );
}

// TEST_SCENARIO: a pin whose `rootfs` survives under the configured cache root but fails the cache's own completeness check — missing launch record, malformed `origin.json`, or a non-NotFound stat error — is refused before fetching even when an interrupted update left another digest in `image-digest`: the stale digest is never accepted as proof, and the cache never replaces the surviving tree under a live machine.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_with_a_stale_digest_refuses_an_incomplete_pinned_entry() {
    use std::os::unix::fs::MetadataExt;
    let h = Harness::new("pin-stale-incomplete");
    let digest = format!("sha256:{}", "a".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let entry = digest_path(&h.dir.join("images"), &digest);
    let launch_backup = fs::read(entry.join(LAUNCH_FILE)).unwrap();
    let ino_before = fs::metadata(entry.join(ROOTFS_DIR)).unwrap().ino();
    fs::remove_file(entry.join(LAUNCH_FILE)).unwrap();
    let stale = format!("sha256:{}", "b".repeat(64));
    fs::write(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE), &stale).unwrap();
    fs::write(h.dir.join("crane.log"), "").unwrap();

    h.server.put("m1", asked.clone()).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("incomplete"),
        "the wake did not refuse the incomplete pinned entry: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake asked the cache to replace a surviving pinned rootfs"
    );
    assert_eq!(
        fs::metadata(entry.join(ROOTFS_DIR)).unwrap().ino(),
        ino_before,
        "the surviving pinned rootfs was replaced"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        stale,
        "the stale digest was overwritten"
    );

    fs::write(entry.join(LAUNCH_FILE), &launch_backup).unwrap();
    fs::write(entry.join(crate::imagecache::ORIGIN_FILE), b"{not json").unwrap();
    h.server.put("m1", asked.clone()).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("incomplete"),
        "a malformed origin.json was not refused before fetching: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake asked the cache to replace an entry with malformed origin.json"
    );
    assert_eq!(
        fs::metadata(entry.join(ROOTFS_DIR)).unwrap().ino(),
        ino_before,
        "the surviving pinned rootfs was replaced on malformed origin.json"
    );

    let aside = entry.with_extension("aside");
    fs::rename(&entry, &aside).unwrap();
    fs::write(&entry, b"not a directory").unwrap();
    h.server.put("m1", asked.clone()).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("checking the pinned image tree"),
        "a non-NotFound stat error on the pinned rootfs was not propagated: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake fetched past a non-NotFound stat error"
    );

    fs::remove_file(&entry).unwrap();
    fs::rename(&aside, &entry).unwrap();
    let origin = entry.join(crate::imagecache::ORIGIN_FILE);
    let _ = fs::remove_file(&origin);
    assert!(
        std::process::Command::new("mkfifo")
            .arg(&origin)
            .status()
            .unwrap()
            .success(),
        "the tests need mkfifo"
    );
    let server = h.server.clone();
    let asked_fifo = asked.clone();
    let put = tokio::task::spawn_blocking(move || server.put("m1", asked_fifo));
    let settled = tokio::time::timeout(Duration::from_secs(5), async {
        put.await.unwrap().unwrap();
        h.settle("m1").await
    })
    .await;
    if settled.is_err() {
        for _ in 0..40 {
            if let Ok(mut writer) = std::fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(&origin)
            {
                let _ = writer.write_all(b"{not json");
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    let woken = settled.expect("a fifo origin.json blocked the pinned wake");
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("not a regular file"),
        "a fifo origin.json was not rejected as non-regular: {woken:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the wake fetched past a fifo origin.json"
    );
    assert_eq!(
        fs::metadata(entry.join(ROOTFS_DIR)).unwrap().ino(),
        ino_before,
        "the surviving pinned rootfs was replaced on a fifo origin.json"
    );
}

// TEST_SCENARIO: when pin resolution confirms digest A after an interrupted update left a stale digest B, a machine whose existing path already identifies A's cache entry by device and inode (such as through an alias mount) keeps its path rather than rewriting it, and only updates `image-digest` to A.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_keeps_the_machines_path_when_pin_resolution_confirms_the_same_entry() {
    let h = Harness::new("pin-keep-alias-path");
    let digest = format!("sha256:{}", "a".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let alias_root = h.dir.join("alias");
    std::os::unix::fs::symlink(h.dir.join("images"), &alias_root).unwrap();
    let alias_tree = digest_path(&alias_root, &digest).join(ROOTFS_DIR);
    locked(&h.fake.images).insert("m1".to_string(), alias_tree.to_string_lossy().into_owned());
    let stale = format!("sha256:{}", "b".repeat(64));
    fs::write(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE), &stale).unwrap();

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    assert_eq!(
        h.fake.last_update().image,
        None,
        "the wake rewrote the machine path instead of keeping the alias path"
    );
    assert_eq!(
        locked(&h.fake.images).get("m1").map(PathBuf::from),
        Some(alias_tree),
        "the machine did not keep its existing alias path"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the wake did not update image-digest to the confirmed pin"
    );
}

// TEST_SCENARIO: a reference that names a digest this runner cannot key an entry by is never reused from the tree it happened to boot: the machine's record may boot another image after an interrupted update, and the name alone says nothing. With the cache unreachable and a conflicting digest recorded, it is refused as unreachable and never started.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_never_reuses_a_tree_for_a_digest_it_cannot_key_by() {
    let h = Harness::with("pin-unsupported", on_node_cache);
    let (_service, stop) = node_service(&h, HOLD_LEASE, |_| {}).await;
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    stop.cancel();
    while tokio::net::UnixStream::connect(h.dir.join("images/.cache.sock"))
        .await
        .is_ok()
    {
        tokio::time::sleep(Duration::from_millis(5)).await;
    }

    let calls_before = h.fake.calls().len();
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@sha512:{}", "d".repeat(128));
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    let refused = h.settle("m1").await;
    assert_eq!(refused.reason, REASON_CACHE_UNREACHABLE, "{refused:?}");
    assert_eq!(
        h.fake.calls().len(),
        calls_before,
        "the wake started a machine for a digest it cannot key by: {:?}",
        h.fake.calls()
    );
}

// TEST_SCENARIO: the cache root decides a pin whose path and recorded digest both match it: the record names the pinned digest, the machine recorded that pin, and the old root whose ancestor became a file is the only thing left to rule the tree out. Membership cannot be established, so the pin is fetched, not refused.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_is_not_blocked_by_an_unresolvable_old_root() {
    let h = Harness::new("pin-root-broken");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let digest = format!("sha256:{}", "e".repeat(64));
    let broken = h.dir.join("broken");
    let tree = broken
        .join("old")
        .join(digest.replace(':', "_"))
        .join(ROOTFS_DIR);
    fs::create_dir_all(&tree).unwrap();
    locked(&h.fake.images).insert("m1".to_string(), tree.to_string_lossy().into_owned());
    fs::write(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE), &digest).unwrap();
    fs::remove_dir_all(&broken).unwrap();
    fs::write(&broken, b"not a directory").unwrap();

    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    let woken = h.settle("m1").await;
    assert_eq!(
        woken.state, STATE_RUNNING,
        "an old cache root that cannot be resolved stopped the pin from being fetched: {woken:?}"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR))
    );
}

// TEST_SCENARIO: an update from cached A to another image records the digest it is about to boot before it changes the machine, so an update stopped between the two leaves `image-digest` naming B while smolvm still names A. The wake reuses A's tree and reconciles the state with it, so the start verifies the digest of the tree it boots — never B — and the runner holds the tree the machine really reads.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_verifies_the_digest_of_the_tree_it_reuses() {
    let h = Harness::new("digest-drift");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let booted = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let unapplied = format!("sha256:{}", "9".repeat(64));
    fs::write(
        h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE),
        &unapplied,
    )
    .unwrap();

    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        Some(booted.clone()),
        "the start verified a digest an interrupted update wrote, not the tree's own"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        booted,
        "the state kept naming an image the machine does not boot"
    );
}

// TEST_SCENARIO: a staged tree's `rootfs` may link to a tree shaped like a cache entry under the cache root, and its machine records no digest — smolvm records the canonical target the link names. Such a tree owes no launch record beside that target and is not asked of a cache: a runner with no cache service boots it as it is, instead of refusing every wake.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_tree_shaped_like_an_entry_is_not_repaired() {
    let h = Harness::with("staged-in-cache", on_node_cache);
    let reference = "quay.io/x/default:1";
    let digest = format!("sha256:{}", "7".repeat(64));
    let target = h
        .dir
        .join("images")
        .join(digest.replace(':', "_"))
        .join(ROOTFS_DIR);
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(&target).unwrap();
    fs::create_dir_all(&staged).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&target, staged.join(ROOTFS_DIR)).unwrap();

    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    let first = h.settle("m1").await;
    assert_eq!(first.state, STATE_RUNNING, "{first:?}");
    locked(&h.fake.images).insert("m1".to_string(), target.to_string_lossy().into_owned());
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(
        woken.state, STATE_RUNNING,
        "a staged tree shaped like a cache entry was sent to a cache that is not there: {woken:?}"
    );
    assert!(woken.message.is_empty(), "{woken:?}");
}

// TEST_SCENARIO: a pin the machine did not record is settled by the recorded digest before the old root is looked at: this machine kept another image's digest, so the tree — wherever it is, broken root and all — is not the pin, and the pin is fetched. A configured cache root that cannot be resolved stays an error, since nothing can be told of any tree then, and it is not reached here at all.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_resolves_a_pin_whose_old_root_cannot_be_checked() {
    let h = Harness::new("pin-root-uncheckable");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let digest = format!("sha256:{}", "6".repeat(64));
    let broken = h.dir.join("broken");
    let tree = broken
        .join("old")
        .join(digest.replace(':', "_"))
        .join(ROOTFS_DIR);
    fs::create_dir_all(&tree).unwrap();
    locked(&h.fake.images).insert("m1".to_string(), tree.to_string_lossy().into_owned());
    fs::remove_dir_all(&broken).unwrap();
    fs::write(&broken, b"not a directory").unwrap();

    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    let woken = h.settle("m1").await;
    assert_eq!(
        woken.state, STATE_RUNNING,
        "a candidate root this cannot check stopped the pin from being fetched: {woken:?}"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR))
    );
}

// TEST_SCENARIO: an update from cached A to a staged image removes the digest record before it changes smolvm, so an update stopped between the two leaves no digest beside a machine that still boots A's entry. The wake finds that entry's `rootfs` without its launch record and must not read it as a staged tree: the tree is not the one staged for the spec, so the wake stops naming the entry, and the machine is not booted by its path.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_does_not_read_an_entry_without_a_digest_as_staged() {
    let h = Harness::new("digest-cleared");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    fs::remove_file(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let entry = digest_path(&h.dir.join("images"), &digest);
    fs::remove_file(entry.join(LAUNCH_FILE)).unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("launch record"),
        "the wake took an entry it could not prove staged for a staged tree: {woken:?}"
    );
}

// TEST_SCENARIO: a digest record that cannot be read, or holds no digest, is refused rather than taken for a machine of a staged image: a record that is not there is no evidence of staging either way, and the absence of one is answered as none while the tree decides. The wake stops on the damaged record — whether malformed text or an unreadable directory — names the file, never echoes what it read, and refuses before starting the machine.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_stops_on_a_digest_record_it_cannot_read() {
    let h = Harness::new("digest-unreadable");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest_file = h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE);
    fs::write(&digest_file, b"not a digest").unwrap();

    h.server.put("m1", spec(true)).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains(IMAGE_DIGEST_FILE),
        "the wake did not name the record it refused: {woken:?}"
    );
    assert!(
        !woken.message.contains("not a digest"),
        "the wake echoed what the record held: {woken:?}"
    );

    fs::remove_file(&digest_file).unwrap();
    fs::create_dir(&digest_file).unwrap();
    let calls_before = h.fake.calls().len();
    h.server.put("m1", spec(true)).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains(IMAGE_DIGEST_FILE),
        "an I/O error reading the digest record did not name the file: {woken:?}"
    );
    assert_eq!(
        h.fake.calls().len(),
        calls_before,
        "the wake started the machine past an unreadable digest record: {:?}",
        h.fake.calls()
    );

    fs::remove_dir(&digest_file).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(&digest_file)
            .status()
            .unwrap()
            .success(),
        "the tests need mkfifo"
    );
    let server = h.server.clone();
    let put = tokio::task::spawn_blocking(move || server.put("m1", spec(true)));
    let settled = tokio::time::timeout(Duration::from_secs(5), async {
        put.await.unwrap().unwrap();
        h.settle("m1").await
    })
    .await;
    if settled.is_err() {
        for _ in 0..40 {
            if let Ok(mut writer) = std::fs::OpenOptions::new()
                .write(true)
                .custom_flags(libc::O_NONBLOCK)
                .open(&digest_file)
            {
                let _ = writer.write_all(b"");
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
    }
    let woken = settled.expect("a fifo image-digest blocked the wake");
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains(IMAGE_DIGEST_FILE) && woken.message.contains("not a regular file"),
        "a fifo image-digest was not rejected as non-regular: {woken:?}"
    );
    assert_eq!(
        h.fake.calls().len(),
        calls_before,
        "the wake started the machine past a fifo digest record: {:?}",
        h.fake.calls()
    );
}

// TEST_SCENARIO: a pin is reused only from a machine that recorded a digest, so a tree shaped like the pin's entry that a staged `rootfs` links to is no proof of it: a staged machine boots that tree through the staged lookup instead, and its state never claims a cache entry it does not hold.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_tree_shaped_like_the_pin_is_not_the_pin() {
    let h = Harness::new("pin-staged-shape");
    let pin = format!("quay.io/x/default@sha256:{}", "5".repeat(64));
    let target = h
        .dir
        .join("images")
        .join(format!("sha256_{}", "5".repeat(64)))
        .join(ROOTFS_DIR);
    let staged = staged_path(&h.dir.join("images"), &pin);
    fs::create_dir_all(&target).unwrap();
    fs::create_dir_all(&staged).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&target, staged.join(ROOTFS_DIR)).unwrap();

    let mut asked = spec(true);
    asked.image = pin;
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    locked(&h.fake.images).insert("m1".to_string(), target.to_string_lossy().into_owned());
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(staged.join(ROOTFS_DIR)),
        "the pin was decided from a staged tree's target without proven cache provenance"
    );
    assert!(
        !h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE).exists(),
        "a staged tree's target was recorded as the machine's cache entry"
    );
}

// TEST_SCENARIO: an update from cached A to a staged image clears `image-digest` before it changes smolvm, so an update stopped between the two leaves no digest beside a machine still booting A's entry. The wake proves which tree it boots from the tree staged for its spec, not from the shape of a path: A's entry is the tree the record names but not the staged one, so its digest is recorded again, held, and passed to the start, never passed as none.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_proves_the_digest_of_the_entry_it_reuses() {
    let h = Harness::new("entry-proof");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    fs::remove_file(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();

    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        Some(digest.clone()),
        "the start was given no digest for a tree that is this cache's entry"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the digest of the entry the machine boots was not recorded again"
    );
}

// TEST_SCENARIO: a staged tree's `rootfs` may link to a tree shaped like a cache entry, and an update that recorded another image's digest before it stopped leaves that digest beside the staged machine. The staged link is what proves which tree the machine boots, so the stale digest is cleared and the start is given none: the staged tree is never refused for a launch record the cache never published beside its target.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_clears_a_stale_digest_beside_a_staged_tree() {
    let h = Harness::new("staged-stale-digest");
    let reference = "quay.io/x/default:1";
    let target = h
        .dir
        .join("build")
        .join(format!("sha256_{}", "4".repeat(64)))
        .join(ROOTFS_DIR);
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(&target).unwrap();
    fs::create_dir_all(&staged).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&target, staged.join(ROOTFS_DIR)).unwrap();

    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    locked(&h.fake.images).insert("m1".to_string(), target.to_string_lossy().into_owned());
    let stale = format!("sha256:{}", "3".repeat(64));
    fs::write(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE), &stale).unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        None,
        "the start was given a digest for a staged tree"
    );
    assert!(
        !h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE).exists(),
        "a stale digest beside a staged tree was kept"
    );
}

// TEST_SCENARIO: a pin is reused only from the digest the machine recorded for it, so a stale digest of another image cannot make an old, entry-shaped target stand for the pin: the record still boots that target and the state keeps another image's digest, and the pin is resolved again to its staged tree, which has since been staged afresh.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_ignores_a_stale_digest_beside_the_pin() {
    let h = Harness::new("pin-stale-digest");
    let digest = format!("sha256:{}", "2".repeat(64));
    let pin = format!("quay.io/x/default@{digest}");
    let old = h
        .dir
        .join("images")
        .join(digest.replace(':', "_"))
        .join(ROOTFS_DIR);
    let staged = staged_path(&h.dir.join("images"), &pin);
    let healthy = h
        .dir
        .join("images")
        .join(format!("sha256_{}", "1".repeat(64)))
        .join(ROOTFS_DIR);
    fs::create_dir_all(&old).unwrap();
    fs::create_dir_all(&healthy).unwrap();
    fs::create_dir_all(&staged).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    std::os::unix::fs::symlink(&healthy, staged.join(ROOTFS_DIR)).unwrap();

    let mut asked = spec(true);
    asked.image = pin;
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    locked(&h.fake.images).insert("m1".to_string(), old.to_string_lossy().into_owned());
    fs::write(
        h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE),
        format!("sha256:{}", "0".repeat(64)),
    )
    .unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(
        woken.state, STATE_RUNNING,
        "a stale digest made the pin's old target stand for it: {woken:?}"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(staged.join(ROOTFS_DIR)),
        "the pin was not resolved to its staged tree"
    );
}

// TEST_SCENARIO: a digest record of the image an update leaves that cannot be parsed neither decides nor prevents the replacement: the image it moves to is resolved and booted, and both the runtime path and `image-digest` name the replacement's independently known digest.
#[tokio::test(flavor = "multi_thread")]
async fn a_malformed_old_digest_does_not_decide_the_replacement() {
    let h = Harness::new("update-past-digest");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let old_digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::write(
        h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE),
        b"not a digest",
    )
    .unwrap();

    let replacement = format!("sha256:{}", "2".repeat(64));
    assert_ne!(old_digest, replacement);
    let mut next = spec(true);
    next.image = format!("quay.io/x/vm@{replacement}");
    h.server.put("m1", next).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        format!("quay.io/x/vm@{replacement}")
    );
    assert_eq!(
        locked(&h.fake.images).get("m1").map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &replacement).join(ROOTFS_DIR)),
        "the runtime did not move to the replacement's tree"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        replacement,
        "the machine did not record the digest of the image it moved to"
    );
}

// TEST_SCENARIO: a filesystem error other than NotFound when checking a staged image tree during an update is propagated with the staged path rather than treated as absent, leaving the running machine untouched and fetching nothing from the registry.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_lookup_error_leaves_the_running_machine_alone() {
    let h = Harness::new("staged-stat-err");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    fs::write(h.dir.join("crane.log"), "").unwrap();

    let staged = staged_path(&h.dir.join("images"), "quay.io/x/vm:2");
    fs::write(&staged, b"not a directory").unwrap();

    let mut next = spec(true);
    next.image = "quay.io/x/vm:2".into();
    h.server.put("m1", next).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING, "{status:?}");
    assert_eq!(status.reason, REASON_BOOT_FAILED, "{status:?}");
    assert!(
        status.message.contains("checking the staged image tree")
            && status.message.contains(ROOTFS_DIR),
        "the update did not propagate the staged lookup error with its path: {status:?}"
    );
    assert_eq!(
        h.crane_log("digest") + h.crane_log("export"),
        0,
        "the update fell back to the registry after a staged stat error"
    );
    assert!(
        !h.fake.calls().contains(&"stop m1".to_string()),
        "the running machine was stopped after a staged stat error: {:?}",
        h.fake.calls()
    );
    assert_eq!(h.fake.state("m1").unwrap(), State::Running);
}

// TEST_SCENARIO: a restart that keeps its image and revokes a network setting stops the old VM even when the image cannot be validated: the machine is down until the next attempt, rather than running on an allowlist its owner gave up. A restart that replaces the image still fetches first, so a pull that fails leaves it running.
#[tokio::test(flavor = "multi_thread")]
async fn a_restart_that_keeps_its_image_stops_the_old_vm_first() {
    let h = Harness::new("restart-revokes");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let entry = h.entry("m1");
    fs::write(entry.join(LAUNCH_FILE), b"{not json").unwrap();
    let mut revoked = spec(true);
    revoked.allow_cidrs = vec!["10.9.0.1/32".into()];

    h.server.put("m1", revoked).unwrap();
    let status = h.settle("m1").await;
    assert_ne!(status.state, STATE_RUNNING, "{status:?}");
    assert!(
        h.fake.calls().contains(&"stop m1".to_string()),
        "the old VM was left running on an allowlist its owner gave up: {:?}",
        h.fake.calls()
    );
}

// TEST_SCENARIO: a bare `rootfs` link in a staged directory is no staged tree: it carries no launch record, so even with `image-digest` cleared to force the staged lookup, the wake refuses the bare link as proof, restores the cache entry's digest, and refreshes its hold after the previous lease has lapsed.
#[tokio::test(flavor = "multi_thread")]
async fn a_bare_staged_link_does_not_clear_the_entry_the_machine_recorded() {
    let h = Harness::with("staged-bare-link", on_node_cache);
    let (service, _stop) = node_service(&h, HOLD_LEASE, |_| {}).await;
    let reference = "quay.io/x/default:1";
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    let entry = h.entry("m1");
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(&staged).unwrap();
    std::os::unix::fs::symlink(entry.join(ROOTFS_DIR), staged.join(ROOTFS_DIR)).unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_file(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();

    h.server.put("m1", asked).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        Some(digest.clone()),
        "the start was not given the restored entry's digest"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "a bare staged link stopped the wake from restoring the entry's digest"
    );
    service.age_holds(HOLD_LEASE);
    let server = h.server.clone();
    tokio::task::spawn_blocking(move || server.hold_images())
        .await
        .unwrap();
    service.evict(None);
    assert!(
        entry.exists(),
        "the entry the machine boots was not held after the old lease lapsed"
    );
}

// TEST_SCENARIO: a staged tree whose `rootfs` was replaced by a regular file is no staged tree, even while its launch record is still there: `staged_image` requires `rootfs` to be a directory, so the wake skips the broken staged entry and resolves the image from the cache.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_tree_that_became_a_file_is_resolved_again() {
    let h = Harness::new("staged-became-file");
    let reference = "quay.io/x/default:1";
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(staged.join(ROOTFS_DIR)).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_dir_all(staged.join(ROOTFS_DIR)).unwrap();
    fs::write(staged.join(ROOTFS_DIR), b"not a tree").unwrap();

    h.server.put("m1", asked).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR)),
        "a staged tree whose rootfs became a file was selected instead of resolved from the cache"
    );
}

// TEST_SCENARIO: a staged tree for the same reference, with its own record, whose `rootfs` links at the entry the machine recorded cancels nothing: that entry is what it boots and what the runner holds, so its digest is kept and the next hold still names it, even when refreshed after the previous lease has lapsed. A digest cleared by the alias would let eviction take the tree a sleeping machine boots.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_alias_keeps_the_entry_the_machine_recorded_held() {
    let h = Harness::with("staged-alias-hold", on_node_cache);
    let (service, _stop) = node_service(&h, Duration::from_millis(300), |_| {}).await;
    let reference = "quay.io/x/default:1";
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let entry = h.entry("m1");
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(&staged).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    std::os::unix::fs::symlink(entry.join(ROOTFS_DIR), staged.join(ROOTFS_DIR)).unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        Some(digest.clone()),
        "the start was not given the recorded entry's digest"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "a staged alias cleared the digest of the entry the machine boots"
    );
    tokio::time::sleep(Duration::from_millis(400)).await;
    let server = h.server.clone();
    tokio::task::spawn_blocking(move || server.hold_images())
        .await
        .unwrap();
    service.evict(None);
    assert!(
        entry.exists(),
        "the entry the machine boots was not held after a staged alias appeared"
    );
}

// TEST_SCENARIO: a broken staged alias whose `rootfs` links to the cache entry the machine recorded never blocks a cached wake: the recorded cache match is checked first and the alias's launch record is never opened, so malformed JSON there leaves the wake booting the entry with its recorded digest.
#[tokio::test(flavor = "multi_thread")]
async fn a_broken_staged_alias_does_not_block_a_cached_wake() {
    let h = Harness::new("staged-alias-broken");
    let reference = "quay.io/x/default:1";
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let entry = h.entry("m1");
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(&staged).unwrap();
    fs::write(staged.join(LAUNCH_FILE), b"{not json").unwrap();
    std::os::unix::fs::symlink(entry.join(ROOTFS_DIR), staged.join(ROOTFS_DIR)).unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(
        woken.state, STATE_RUNNING,
        "a broken staged alias blocked a healthy cached wake: {woken:?}"
    );
    assert_eq!(
        locked(&h.fake.started_digest).last().cloned().flatten(),
        Some(digest),
        "the start was not given the recorded entry's digest"
    );
}

// TEST_SCENARIO: a staged directory is opened only when its `rootfs` resolves to the tree the machine's record names: with `image-digest` cleared to force the staged lookup, one that points elsewhere is never read, so a fifo launch record there holds the wake back not at all and the wake restores the cache entry's digest.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_directory_for_another_tree_is_never_opened() {
    let h = Harness::new("staged-elsewhere");
    let reference = "quay.io/x/default:1";
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_file(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();

    let staged = staged_path(&h.dir.join("images"), reference);
    let elsewhere = h.dir.join("elsewhere").join(ROOTFS_DIR);
    fs::create_dir_all(&staged).unwrap();
    fs::create_dir_all(&elsewhere).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(staged.join(LAUNCH_FILE))
            .status()
            .unwrap()
            .success(),
        "the tests need mkfifo"
    );
    std::os::unix::fs::symlink(&elsewhere, staged.join(ROOTFS_DIR)).unwrap();

    h.server.put("m1", asked).unwrap();
    let settled = tokio::time::timeout(Duration::from_secs(10), h.settle("m1")).await;
    for _ in 0..40 {
        let opened = std::fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(staged.join(LAUNCH_FILE));
        match opened {
            Ok(mut writer) => {
                let _ = writer.write_all(b"{}");
                break;
            }
            Err(_) => tokio::time::sleep(Duration::from_millis(50)).await,
        }
    }
    assert!(
        settled.is_ok(),
        "the wake read a staged launch record of a tree it does not boot"
    );
    assert_eq!(settled.unwrap().state, STATE_RUNNING);
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the wake did not restore the cache entry's digest"
    );
}

// TEST_SCENARIO: a matching staged launch record that is a fifo with no writer is rejected without blocking: the wake opens it non-blocking, sees it is not a regular file, and fails promptly naming the launch record.
#[tokio::test(flavor = "multi_thread")]
async fn a_matching_staged_fifo_record_fails_without_blocking() {
    let h = Harness::new("staged-fifo");
    let reference = "quay.io/x/default:1";
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(staged.join(ROOTFS_DIR)).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_file(staged.join(LAUNCH_FILE)).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(staged.join(LAUNCH_FILE))
            .status()
            .unwrap()
            .success(),
        "the tests need mkfifo"
    );

    h.server.put("m1", asked).unwrap();
    let settled = tokio::time::timeout(Duration::from_secs(5), h.settle("m1")).await;
    if settled.is_err() {
        let _ = std::fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(staged.join(LAUNCH_FILE));
    }
    let woken = settled.expect("a fifo launch record blocked the wake");
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("not a regular file"),
        "the wake did not reject the non-regular launch record: {woken:?}"
    );
}

// TEST_SCENARIO: a pinned staged machine re-enters `staged_image` on wake; if the launch record beside the staged link becomes a fifo with no writer, `staged_image` opens it non-blocking and rejects it as non-regular instead of blocking indefinitely.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_staged_fifo_record_fails_without_blocking() {
    let h = Harness::new("pin-staged-fifo");
    let pin = format!("quay.io/x/default@sha256:{}", "8".repeat(64));
    let staged = staged_path(&h.dir.join("images"), &pin);
    fs::create_dir_all(staged.join(ROOTFS_DIR)).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    let mut asked = spec(true);
    asked.image = pin;
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_file(staged.join(LAUNCH_FILE)).unwrap();
    assert!(
        std::process::Command::new("mkfifo")
            .arg(staged.join(LAUNCH_FILE))
            .status()
            .unwrap()
            .success(),
        "the tests need mkfifo"
    );

    h.server.put("m1", asked).unwrap();
    let settled = tokio::time::timeout(Duration::from_secs(5), h.settle("m1")).await;
    if settled.is_err() {
        let _ = std::fs::OpenOptions::new()
            .write(true)
            .custom_flags(libc::O_NONBLOCK)
            .open(staged.join(LAUNCH_FILE));
    }
    let woken = settled.expect("a fifo launch record in staged_image blocked the pinned wake");
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("not a regular file"),
        "staged_image did not reject the fifo launch record: {woken:?}"
    );
}

// TEST_SCENARIO: a staged launch record beside the tree the machine boots that cannot be parsed is that tree's failure: the wake reports the record it could not read, rather than counting the tree as not staged and refusing it for its provenance.
#[tokio::test(flavor = "multi_thread")]
async fn a_staged_record_that_cannot_be_parsed_is_reported() {
    let h = Harness::new("staged-unparsable");
    let reference = "quay.io/x/default:1";
    let staged = staged_path(&h.dir.join("images"), reference);
    fs::create_dir_all(staged.join(ROOTFS_DIR)).unwrap();
    fs::write(
        staged.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    let mut asked = spec(true);
    asked.image = reference.to_string();
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::write(staged.join(LAUNCH_FILE), b"{not json").unwrap();

    h.server.put("m1", asked).unwrap();
    let woken = h.settle("m1").await;
    assert_ne!(woken.state, STATE_RUNNING, "{woken:?}");
    assert!(
        woken.message.contains("launch record"),
        "the wake did not report the record it could not read: {woken:?}"
    );
    assert!(
        !woken.message.contains("neither the one staged"),
        "the wake counted a matching staged tree as not staged: {woken:?}"
    );
}

// TEST_SCENARIO: a new revision restarts the running machine in place — stop, update, start — keeping its disk. A spec that has not changed does nothing at all.
#[tokio::test(flavor = "multi_thread")]
async fn a_changed_shape_restarts_the_machine_in_place() {
    let h = Harness::new("reshape");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let _guest = guest(h.base);
    h.until("m1", "ready", |s| s.ready).await;
    assert!(h.server.put("m1", spec(true)).unwrap().ready);
    let mut changed = spec(true);
    changed.revision = "r2".into();
    assert_eq!(h.server.put("m1", changed).unwrap().state, STATE_RESTARTING);
    h.settle("m1").await;
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
}

// TEST_SCENARIO: a new size reaches a running machine only when it next starts. Until then the status reports the size the guest runs at and admission counts that one, so a second machine that fits beside it is let in; the start that applies the new size is admitted against it, and refused when it no longer fits. A restart asked for anything else applies it too.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_size_is_applied_at_the_next_start_and_not_before() {
    let h = Harness::with("resize-on-start", |c| c.memory_mib = 5000);
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let resized = MachineSpec {
        cpus: 4,
        memory_mib: 4096,
        ..spec(true)
    };
    let live = h.server.put("m1", resized.clone()).unwrap();
    assert_eq!(live.state, STATE_RUNNING);
    assert_eq!((live.cpus, live.memory_mib), (2, 2048));
    assert_eq!(h.fake.calls(), vec!["create m1", "start m1"]);

    h.server.put("m2", spec(true)).unwrap();
    assert_eq!(h.settle("m2").await.state, STATE_RUNNING);

    h.server
        .put(
            "m1",
            MachineSpec {
                running: false,
                ..resized.clone()
            },
        )
        .unwrap();
    h.settle("m1").await;
    let refused = h.server.put("m1", resized.clone()).unwrap();
    assert_eq!(refused.reason, REASON_OUT_OF_CAPACITY, "{refused:?}");

    h.server.delete("m2").unwrap();
    h.server.put("m1", resized.clone()).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING);
    assert_eq!((woken.cpus, woken.memory_mib), (4, 4096));

    let rolled = MachineSpec {
        cpus: 1,
        memory_mib: 1024,
        revision: "r2".into(),
        ..resized
    };
    assert_eq!(h.server.put("m1", rolled).unwrap().state, STATE_RESTARTING);
    let restarted = h.settle("m1").await;
    assert_eq!((restarted.cpus, restarted.memory_mib), (1, 1024));
}

// TEST_SCENARIO: the status says a machine nests only when its spec asks for it and its runner grants it, so the controller can tell the owner who asked whether they got it. A machine on the same runner that does not ask never reads as nested.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_reads_as_nested_only_when_it_asks_and_its_runner_nests() {
    let h = Harness::new("nested");
    h.server
        .put(
            "m1",
            MachineSpec {
                nested_virtualization: true,
                ..spec(true)
            },
        )
        .unwrap();
    h.server.put("m2", spec(true)).unwrap();
    assert!(!h.settle("m1").await.nested);
    assert!(!h.settle("m2").await.nested);

    h.fake.nests.store(true, Ordering::SeqCst);
    assert!(h.server.status("m1").nested);
    assert!(!h.server.status("m2").nested);
}

// TEST_SCENARIO: the controller is level-triggered, so only its latest spec matters. Specs sent while a boot runs replace each other, and once the boot returns the machine goes straight to the last one — the stop sent in between is never carried out on its own.
#[tokio::test(flavor = "multi_thread")]
async fn the_latest_spec_wins() {
    let h = Harness::new("latest");
    *locked(&h.fake.start_delay) = Duration::from_millis(300);
    h.server.put("m1", spec(true)).unwrap();
    h.wait_for_call("start m1").await;
    h.server.put("m1", spec(false)).unwrap();
    let mut last = spec(true);
    last.revision = "r3".into();
    last.cpus = 4;
    h.server.put("m1", last).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
    let stored = read_spec(&h.dir.join("machines"), "m1").unwrap();
    assert_eq!((stored.revision.as_str(), stored.cpus), ("r3", 4));
}

// TEST_SCENARIO: a template upgrade gives a running agent a new image. The machine is stopped, its record moved to the new image's own tree, and started again: the same machine, so the same disk and the port its Service already maps to. The stored spec names the new image once it has booted.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_image_is_applied_to_the_same_machine() {
    let h = Harness::new("new-image");
    h.server.put("m1", spec(true)).unwrap();
    let first = h.settle("m1").await;
    let mut upgraded = spec(true);
    upgraded.image = "quay.io/x/vm:2".into();
    assert_eq!(
        h.server.put("m1", upgraded).unwrap().state,
        STATE_RESTARTING
    );
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING, "{status:?}");
    assert_eq!(status.message, "");
    assert_eq!(status.port, first.port);
    assert_eq!(
        h.fake.calls(),
        ["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR))
    );
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:2"
    );
    assert!(h.server.forwarder.is_published("m1"));
}

// TEST_SCENARIO: the new image is fetched before the old machine is touched, so an image that cannot be read is reported as an image problem while the agent keeps running on what it has.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_image_that_cannot_be_fetched_leaves_the_machine_running() {
    let h = Harness::new("new-image-fails");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    crate::testdir::exec_script(
        &h.dir.join("crane"),
        "#!/bin/sh\necho 'MANIFEST_UNKNOWN' >&2\nexit 1\n",
    );
    let mut upgraded = spec(true);
    upgraded.image = "quay.io/x/vm:2".into();
    h.server.put("m1", upgraded).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.reason, REASON_IMAGE_UNAVAILABLE, "{status:?}");
    assert_eq!(h.fake.calls(), ["create m1", "start m1"]);
    assert_eq!(h.fake.state("m1").unwrap(), State::Running);
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:1"
    );
}

// TEST_SCENARIO: an image the node's cache has no room for is the node's shortage, not the owner's memory: the new image is refused before the old machine is touched, so the machine keeps running on the tree it has, and the refusal carries the cache's own reason so the controller hibernates no agent for it.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_image_the_cache_has_no_room_for_leaves_the_machine_running() {
    let h = Harness::with("cache-full", |c| {
        let dir = c
            .state_dir
            .parent()
            .expect("the harness directory")
            .to_path_buf();
        let cache = node_cache_in(&dir, c.image_budget);
        c.images = Some(Arc::new(NoRoomFor {
            cache,
            reference: "quay.io/x/vm:2",
        }));
    });
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let mut upgraded = spec(true);
    upgraded.image = "quay.io/x/vm:2".into();
    h.server.put("m1", upgraded).unwrap();
    let status = h.settle("m1").await;
    assert_eq!(status.reason, REASON_CACHE_FULL, "{status:?}");
    assert_eq!(h.fake.calls(), ["create m1", "start m1"]);
    assert_eq!(h.fake.state("m1").unwrap(), State::Running);
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:1"
    );
}

// UNIT_BOUNDARY_DESCRIPTION: the node cache with no room for one reference, as a cache whose every held tree fills it past its ceiling answers the next image. Every other reference is served by the cache in this process, so only the image the test names is refused.
struct NoRoomFor {
    cache: Arc<dyn Images>,
    reference: &'static str,
}

impl Images for NoRoomFor {
    fn resolve(&self, reference: &str, auths: &[String]) -> crate::imagecache::Lookup {
        if reference == self.reference {
            return crate::imagecache::Lookup::failed(crate::fetch::cache_full(
                "the node's image cache has no room for it",
            ));
        }
        self.cache.resolve(reference, auths)
    }

    fn hold(&self, digests: &std::collections::BTreeSet<String>) -> anyhow::Result<()> {
        self.cache.hold(digests)
    }
}

// TEST_SCENARIO: a delete that arrives while a boot is running waits for it, then removes the machine; the spec stored behind the boot is dropped rather than carried out on a machine that is gone.
#[tokio::test(flavor = "multi_thread")]
async fn a_delete_waits_for_the_action_in_flight_and_drops_the_spec_behind_it() {
    let h = Harness::new("delete-mid-boot");
    *locked(&h.fake.start_delay) = Duration::from_millis(300);
    h.server.put("m1", spec(true)).unwrap();
    h.wait_for_call("start m1").await;
    let mut next = spec(true);
    next.revision = "r2".into();
    h.server.put("m1", next).unwrap();
    let asked = Instant::now();
    let server = h.server.clone();
    tokio::task::spawn_blocking(move || server.delete("m1").unwrap())
        .await
        .unwrap();
    assert!(asked.elapsed() > Duration::from_millis(150));
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert_eq!(h.fake.calls(), ["create m1", "start m1", "delete m1"]);
    assert_eq!(h.server.status("m1").state, STATE_ABSENT);
    assert!(!h.dir.join("machines/m1").exists());
}

// TEST_SCENARIO: the allowlist is the gateway's ClusterIP, and Kubernetes reuses those, so a machine must never keep running on an old one. A running machine is restarted onto the new allowlist; a stopped one is started onto it rather than left stopped.
#[tokio::test(flavor = "multi_thread")]
async fn a_new_allowlist_is_applied_by_restarting_the_machine() {
    let h = Harness::new("egress");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let mut moved = spec(true);
    moved.allow_cidrs = vec!["10.0.0.9/32".into()];
    assert_eq!(
        h.server.put("m1", moved.clone()).unwrap().state,
        STATE_RESTARTING
    );
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.calls(),
        vec!["create m1", "start m1", "stop m1", "update m1", "start m1"]
    );
    assert_eq!(h.fake.last_update().allow_cidrs, ["10.0.0.9/32"]);

    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let mut again = spec(true);
    again.allow_cidrs = vec!["10.0.0.10/32".into()];
    assert_eq!(h.server.put("m1", again).unwrap().state, STATE_STARTING);
    let status = h.settle("m1").await;
    assert_eq!(status.state, STATE_RUNNING, "{status:?}");
    assert!(status.reason.is_empty(), "{status:?}");
    assert_eq!(h.fake.last_update().allow_cidrs, ["10.0.0.10/32"]);
}

// TEST_SCENARIO: a disk grows and cannot shrink, so a smaller storage request is already met and does nothing. A larger one leaves the running machine alone, as a new size does, and its next start asks the runtime to grow the disk, so a larger storage pool reboots no agent.
#[tokio::test(flavor = "multi_thread")]
async fn storage_is_grown_at_the_next_start_and_never_shrunk() {
    let h = Harness::new("storage");
    h.server.put("m1", spec(true)).unwrap();
    h.settle("m1").await;
    let mut smaller = spec(true);
    smaller.storage_gib = 1;
    assert_eq!(h.server.put("m1", smaller).unwrap().state, STATE_RUNNING);
    assert_eq!(h.fake.calls(), ["create m1", "start m1"]);

    let mut larger = spec(true);
    larger.storage_gib = 50;
    let live = h.server.put("m1", larger.clone()).unwrap();
    assert_eq!(live.state, STATE_RUNNING);
    assert_eq!(live.disk_gib, 5, "{live:?}");
    assert_eq!(h.fake.calls(), ["create m1", "start m1"]);

    h.server
        .put(
            "m1",
            MachineSpec {
                running: false,
                ..larger.clone()
            },
        )
        .unwrap();
    h.settle("m1").await;
    h.server.put("m1", larger).unwrap();
    let woken = h.settle("m1").await;
    assert_eq!(woken.state, STATE_RUNNING, "{woken:?}");
    assert_eq!(h.fake.last_update().storage_gib, 50);
    assert_eq!(woken.disk_gib, 50, "{woken:?}");
}

// TEST_SCENARIO: a boot that fails is reported under the reason the controller shows the person, and a later attempt that succeeds clears it.
#[tokio::test(flavor = "multi_thread")]
async fn a_failed_boot_is_reported_until_one_succeeds() {
    let h = Harness::new("boot-failed");
    *locked(&h.fake.fail_start_once) = Some("start machine: guest agent never became ready".into());
    h.server.put("m1", spec(true)).unwrap();
    let failed = h.settle("m1").await;
    assert_eq!(failed.reason, REASON_BOOT_FAILED);
    assert!(failed.message.contains("never became ready"));
    h.server.put("m1", spec(true)).unwrap();
    let recovered = h.settle("m1").await;
    assert_eq!(recovered.state, STATE_RUNNING);
    assert!(
        recovered.reason.is_empty() && recovered.message.is_empty(),
        "{recovered:?}"
    );
}

// TEST_SCENARIO: a machine whose first boot failed still has a record the create wrote. The next spec must be compared against that record, or a new image sent after the failure would never reach the machine: the start would boot the old image, and the spec written after it would claim the new one.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_whose_first_boot_failed_takes_the_next_spec_whole() {
    let h = Harness::new("first-boot-failed");
    *locked(&h.fake.fail_start_once) = Some("start machine: guest agent never became ready".into());
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.reason, REASON_BOOT_FAILED);
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:1",
        "the create records the shape it wrote before it boots"
    );

    let mut upgraded = spec(true);
    upgraded.image = "quay.io/x/vm:2".into();
    h.server.put("m1", upgraded).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR)),
        "the new image is resolved and written to the record"
    );
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:2"
    );
}

// TEST_SCENARIO: a stored spec that cannot be read says nothing about which image the machine's record names. The next start must write the image it is asked for rather than assume the record already holds it, or the machine boots its old image and reads as converged.
#[tokio::test(flavor = "multi_thread")]
async fn a_machine_whose_stored_spec_is_unreadable_takes_the_image_it_is_asked_for() {
    let h = Harness::new("unreadable-spec");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    std::fs::write(
        h.dir.join("machines").join("m1").join("spec.json"),
        "not json",
    )
    .unwrap();

    let mut upgraded = spec(true);
    upgraded.image = "quay.io/x/vm:2".into();
    h.server.put("m1", upgraded).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(h.entry("m1").join(ROOTFS_DIR)),
        "the image is resolved and written to the record"
    );
    assert_eq!(
        read_spec(&h.dir.join("machines"), "m1").unwrap().image,
        "quay.io/x/vm:2"
    );
}

// TEST_SCENARIO: a spec sent after close starts no worker and holds no memory, so nothing counts a machine that never started. It is answered 503, not 200: it was not stored, and the controller must not read it as taken.
#[tokio::test(flavor = "multi_thread")]
async fn no_action_starts_after_close() {
    let h = Harness::new("after-close");
    h.server.close().await;
    let refused = h.server.put("m1", spec(true)).unwrap_err();
    assert_eq!(
        refused.status, 503,
        "a spec that was not stored was answered as taken"
    );
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(h.fake.calls().is_empty());
    assert!(h.server.committing().is_empty());
}
