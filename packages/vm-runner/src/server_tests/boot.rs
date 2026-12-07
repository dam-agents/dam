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

// TEST_SCENARIO: an entry the record names without its launch record is the cache's to repair, and it is repaired under the digest the machine recorded, never under the tag: the tag may have moved to another image while the machine slept, and booting that one can clear the kept root. The machine stays on the digest it recorded and the cache is asked for exactly that image.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_repairs_the_digest_its_entry_lost_rather_than_its_tag() {
    let h = Harness::new("repair-digest");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let h = h.hand_off(|_| {}).await;
    fs::write(h.dir.join("crane.log"), "").unwrap();
    fs::remove_file(digest_path(&h.dir.join("images"), &digest).join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("moved"), "moved").unwrap();

    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.crane_log("digest"),
        0,
        "the wake resolved the tag instead of the digest its entry recorded"
    );
    let fetched = fs::read_to_string(h.dir.join("crane.log")).unwrap();
    assert!(
        fetched
            .lines()
            .any(|l| l.starts_with(&format!("export quay.io/x/vm@{digest} - "))),
        "the cache was not asked for the digest the machine recorded: {fetched}"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the wake moved the machine off the digest it recorded"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR))
    );
}

// TEST_SCENARIO: an image update resolves the image it asks for, whatever the record's old tree is. An entry the image it leaves lost is not repaired for the one it asks for, or the machine would boot the old image and record the new one as applied; and a record of that entry the disk cannot read holds no update back, since the new image is asked for by its own reference.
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
        "the update repaired the entry of the image it was leaving"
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

// TEST_SCENARIO: a staged pin is reused when it is the pin's own tree, whatever the paths look like: the record names the path a start resolved, so a cache directory this runner reaches through a symlink is the same tree as the one under it. A tree staged for the pin is not resolved again.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_reuses_the_staged_tree_its_pin_names() {
    let h = Harness::with("pin-staged-linked", |c| {
        let link = c.image_dir.with_extension("link");
        std::os::unix::fs::symlink(&c.image_dir, &link).unwrap();
        c.image_dir = link;
    });
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);

    let pin = format!("quay.io/x/default@sha256:{}", "e".repeat(64));
    let tree = staged_path(&h.dir.join("images"), &pin);
    fs::create_dir_all(tree.join(ROOTFS_DIR)).unwrap();
    fs::write(
        tree.join(LAUNCH_FILE),
        r#"{"entrypoint":["/staged"],"cmd":[],"env":[],"workingDir":"/"}"#,
    )
    .unwrap();
    locked(&h.fake.images).insert(
        "m1".to_string(),
        tree.join(ROOTFS_DIR).to_string_lossy().into_owned(),
    );
    let mut asked = spec(true);
    asked.image = pin;
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image,
        None,
        "the staged tree the pin names was resolved again"
    );
}

// TEST_SCENARIO: a repository at the reference limit boots, so its entry must be repairable too. The repair names the repository its spec asks and the digest the entry was to the cache, rather than a reference that appends the digest to that repository and passes the length a reference may carry. The machine stays on its digest and its tag is never resolved.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_repairs_a_repository_at_the_reference_limit() {
    let h = Harness::new("repair-long");
    let mut asked = spec(true);
    asked.image = format!("quay.io/{}:v1", "l".repeat(176));
    h.server.put("m1", asked.clone()).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    let mut down = asked.clone();
    down.running = false;
    h.server.put("m1", down).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let h = h.hand_off(|_| {}).await;
    fs::write(h.dir.join("crane.log"), "").unwrap();
    fs::remove_file(digest_path(&h.dir.join("images"), &digest).join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("moved"), "moved").unwrap();

    h.server.put("m1", asked).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest,
        "the repair was refused, so the wake moved the machine off its digest"
    );
    assert_eq!(
        h.crane_log("digest"),
        0,
        "the wake resolved the tag instead of the digest its entry recorded"
    );
    assert!(
        digest_path(&h.dir.join("images"), &digest)
            .join(LAUNCH_FILE)
            .exists(),
        "the wake reused the entry it found incomplete instead of repairing it"
    );
}

// TEST_SCENARIO: an update stopped between its record and its spec leaves a spec pinned to A while the record boots B, and B's launch record may be the very file a disk fails on. A pin is matched against the path the record names, so the wake asks for A and never reads B's record: the failure stays with the tree the wake actually reuses.
#[tokio::test(flavor = "multi_thread")]
async fn a_pinned_wake_resolves_its_pin_past_an_unreadable_old_entry() {
    let h = Harness::new("pin-past-unreadable");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let launch = h.entry("m1").join(LAUNCH_FILE);
    fs::remove_file(&launch).unwrap();
    fs::create_dir(&launch).unwrap();

    let digest = format!("sha256:{}", "f".repeat(64));
    let mut asked = spec(true);
    asked.image = format!("quay.io/x/vm@{digest}");
    write_spec(&h.dir.join("machines"), "m1", &asked).unwrap();
    assert_eq!(h.server.put("m1", asked).unwrap().state, STATE_STARTING);
    assert_eq!(
        h.settle("m1").await.state,
        STATE_RUNNING,
        "the record of the image the spec does not name held the wake back"
    );
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR))
    );
}

// TEST_SCENARIO: the cache's directory can be moved under a sleeping machine, and the record then names a tree under the old root. When that entry lost its launch record, a boot would name it by its path and so clear the machine's kept root, so the image is fetched again into the current cache under the digest the machine recorded. An entry that still carries its record boots as it was.
#[tokio::test(flavor = "multi_thread")]
async fn a_wake_fetches_its_recorded_digest_when_the_cache_moved() {
    let h = Harness::new("cache-moved");
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    let digest = fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap();
    let old = h.dir.join("images-old");
    fs::create_dir_all(&old).unwrap();
    let moved = old.join(digest.replace(':', "_"));
    fs::rename(digest_path(&h.dir.join("images"), &digest), &moved).unwrap();
    locked(&h.fake.images).insert(
        "m1".to_string(),
        moved.join(ROOTFS_DIR).to_string_lossy().into_owned(),
    );
    fs::remove_file(moved.join(LAUNCH_FILE)).unwrap();
    fs::write(h.dir.join("crane.log"), "").unwrap();

    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image.map(PathBuf::from),
        Some(digest_path(&h.dir.join("images"), &digest).join(ROOTFS_DIR)),
        "the wake booted the tree under the old cache instead of fetching its digest"
    );
    assert_eq!(
        fs::read_to_string(h.dir.join("machines/m1").join(IMAGE_DIGEST_FILE)).unwrap(),
        digest
    );

    h.server.put("m1", spec(false)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_STOPPED);
    fs::remove_dir_all(&moved).unwrap();
    fs::rename(digest_path(&h.dir.join("images"), &digest), &moved).unwrap();
    locked(&h.fake.images).insert(
        "m1".to_string(),
        moved.join(ROOTFS_DIR).to_string_lossy().into_owned(),
    );
    h.server.put("m1", spec(true)).unwrap();
    assert_eq!(h.settle("m1").await.state, STATE_RUNNING);
    assert_eq!(
        h.fake.last_update().image,
        None,
        "a tree under the old cache that still carries its record was fetched again"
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
